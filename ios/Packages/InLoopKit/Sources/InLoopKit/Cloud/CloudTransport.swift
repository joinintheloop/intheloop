import CryptoKit
import Foundation

/// How Connect is doing on this phone, for the Settings sheet and the connection line.
public struct ConnectStatus: Sendable, Equatable {
    public enum Membership: Sendable, Equatable {
        /// The claim is in; the person at the Mac hasn't said yes yet.
        case waiting(until: Date)
        case approved
        /// The Mac said no, or the code ran out before it said yes.
        case denied
        case expired
        /// The Mac removed this phone from Connect.
        case removed
        /// The Mac turned Connect off: everything it kept in the relay is gone.
        case macOff
    }

    public var membership: Membership
    public var macName: String?
    /// The last time the relay answered this phone.
    public var lastSync: Date?
    /// What the Mac last said about itself.
    public var macAwake: Bool?
    public var macLastSeen: Date?

    public init(membership: Membership, macName: String? = nil, lastSync: Date? = nil, macAwake: Bool? = nil, macLastSeen: Date? = nil) {
        self.membership = membership; self.macName = macName; self.lastSync = lastSync
        self.macAwake = macAwake; self.macLastSeen = macLastSeen
    }
}

/// Connect, the phone side (ADR-041; `src/phone/cloud-phone.ts` is the reference it follows):
/// the Mac through Firestore, end to end encrypted. Its own anonymous Firebase user (a uid
/// separate from the Mac's and every other phone's), a claim sealed with the pairing key from the
/// QR code, the space key the Mac wraps for it once the person says yes, then sealed snapshots,
/// meeting event batches, and a mailbox of sealed commands the Mac answers with sealed receipts.
///
/// Firestore never sees a project name, a note or a word of a meeting; the phone rejects
/// anything that doesn't open, was moved to another document, or has an older revision than one
/// it already accepted.
public actor CloudTransport: MacTransport {
    public let client: FirebaseClient
    private var member: ConnectMembership
    private var progress: ConnectProgress
    private let vaults: ConnectVaults
    private var macAwake: Bool?
    private var macLastSeen: Date?
    private var membershipState: ConnectStatus.Membership
    /// This phone's own anonymous uid (P).
    private var phoneUid: String?
    /// How often the events stream polls, by what's going on.
    public struct Pace: Sendable {
        public var meeting: Duration = .seconds(2)
        public var idle: Duration = .seconds(10)
        public var home: TimeInterval = 30
        public var presence: TimeInterval = 60
        public var receiptPoll: Duration = .milliseconds(700)
        /// How long a call waits for the Mac's receipt before it's "waiting for your Mac".
        public var liveWait: TimeInterval = 10
        public var durableWait: TimeInterval = 6
        public init() {}
    }
    public var pace = Pace()

    private var U: String { member.invite.owner }
    private var M: String { member.invite.mac }

    /// A phone already paired through Connect (from its vaults), or nil.
    public init?(project: FirebaseProject, vaults: ConnectVaults) {
        guard let m = vaults.membership.load() else { return nil }
        self.init(project: project, vaults: vaults, member: m)
    }

    private init(project: FirebaseProject, vaults: ConnectVaults, member: ConnectMembership) {
        let identity = vaults.identity
        client = FirebaseClient(project: project, identity: identity.load(), saved: { identity.save($0) })
        self.member = member
        self.vaults = vaults
        progress = vaults.progress.load() ?? ConnectProgress()
        // A fresh app state has no meeting: replay each live meeting from its first batch
        // (the reducer rebuilds the transcript, stage and any open ask), never from a cursor
        // left by an earlier launch (Codex review).
        progress.cursors = [:]
        phoneUid = identity.load()?.uid
        membershipState = member.approved ? .approved : .waiting(until: member.invite.expiresAt)
    }

    public func setPace(_ p: Pace) { pace = p }

    public var status: ConnectStatus {
        ConnectStatus(membership: membershipState, macName: member.macName, lastSync: progress.lastSync,
                      macAwake: macAwake, macLastSeen: macLastSeen)
    }

    public var isApproved: Bool { member.approved && membershipState == .approved }
    /// A claim made before the app quit, still waiting for the Mac.
    public var isWaiting: Bool { !member.approved }
    public var macName: String? { member.macName }
    public var invite: ConnectInvite { member.invite }

    // MARK: Joining

    /// Claims an invite scanned from the Mac's QR code: signs in anonymously (a new uid for this
    /// phone), checks the invite is still open, and writes a claim sealed with the pairing key
    /// that binds the Mac's account, the Mac, the invite, this phone's uid and a fresh challenge.
    /// The Mac still has to say yes (`waitForApproval`).
    public static func claim(_ invite: ConnectInvite, label: String, project: FirebaseProject,
                             vaults: ConnectVaults, now: Date = .now) async throws -> CloudTransport {
        guard invite.expiresAt > now else { throw ConnectError.expired }
        guard let pair = invite.key else { throw ConnectError.badInvite }
        // A fresh identity per pairing: an old uid may be revoked, and must not carry over.
        vaults.wipe()
        let member = ConnectMembership(invite: invite, challenge: Base64URL.random(16), label: String(label.prefix(40)))
        let t = CloudTransport(project: project, vaults: vaults, member: member)
        do {
            try await t.writeClaim(pair: pair, now: now)
        } catch {
            // No anonymous account left behind for a claim that never happened.
            await t.forget()
            throw error
        }
        return t
    }

    private func writeClaim(pair: SymmetricKey, now: Date) async throws {
        let P = try await client.signIn()
        phoneUid = P
        let inv = member.invite
        do {
            guard let p = try await client.get(ConnectPaths.pairing(inv.invite)), p["state"]?.string == "open" else {
                throw ConnectError.used
            }
        } catch FirebaseError.permissionDenied {
            // Only an open, unexpired invite is readable by a stranger.
            throw ConnectError.used
        }
        let payload = ClaimPayload(uid: P, owner: U, mac: M, invite: inv.invite, challenge: member.challenge,
                                   label: member.label, at: Int64(now.timeIntervalSince1970 * 1000))
        let path = ConnectPaths.claim(inv.invite, P)
        let x = Self.millis(inv.expiresAt)
        let sealed = try EnvelopeCrypto.seal(key: try ConnectKeys.claim(pair, U, M, inv.invite), path: path,
                                             purpose: .claim, expires: x, plaintext: try JSONEncoder().encode(payload))
        do {
            try await client.create(path, fields: [
                "uid": .string(P),
                // The invite's expiry, so the claim expires (TTL) with it if nobody approves it.
                "expiresAt": .timestamp(Self.date(millis: x)),
                "sealed": sealed.firestore,
            ], serverTime: ["createdAt"])
        } catch FirebaseError.permissionDenied {
            throw ConnectError.used
        }
        vaults.membership.save(member)
    }

    /// Waits until the Mac approves this phone (its membership turns active), then unwraps the
    /// space key and checks the wrap answers this phone's own claim. Throws `.denied` or
    /// `.expired` when it won't happen.
    public func waitForApproval(poll: Duration = .seconds(2), now: @Sendable () -> Date = { .now }) async throws {
        var round = 0
        while true {
            try Task.checkCancellation()
            if let d = try? await client.get(ConnectPaths.device(U, M, try uid())), d["active"]?.bool == true {
                try await refreshKeys(first: true)
                member.approved = true
                membershipState = .approved
                vaults.membership.save(member)
                touch()
                return
            }
            round += 1
            if round % 3 == 0 || now() > member.invite.expiresAt {
                switch await inviteState(now: now()) {
                case .open: break
                case .denied: membershipState = .denied; throw ConnectError.denied
                case .expired: membershipState = .expired; throw ConnectError.expired
                }
            }
            try await Task.sleep(for: poll)
        }
    }

    private enum InviteState { case open, denied, expired }

    private func inviteState(now: Date) async -> InviteState {
        do {
            guard let p = try await client.get(ConnectPaths.pairing(member.invite.invite)) else {
                return now > member.invite.expiresAt ? .expired : .denied
            }
            switch p["state"]?.string {
            // Consumed for this phone: the membership write is in the same transaction, so the
            // next look at the device finds it.
            case "consumed": return p["phone"]?.string == phoneUid ? .open : .denied
            case "open": return now > member.invite.expiresAt.addingTimeInterval(30) ? .expired : .open
            default: return now > member.invite.expiresAt ? .expired : .denied
            }
        } catch FirebaseError.permissionDenied {
            // Revoked (Deny) or expired: either way no longer readable by this phone.
            return now > member.invite.expiresAt ? .expired : .denied
        } catch {
            return .open // offline for a moment: keep waiting
        }
    }

    /// Reads the Mac's key epoch and unwraps its space key if this phone doesn't have it yet.
    @discardableResult
    func refreshKeys(first: Bool = false) async throws -> Int {
        guard let macDoc = try await readMember(ConnectPaths.mac(U, M)) else {
            membershipState = .macOff
            throw TransportError.removed
        }
        noteMac(macDoc)
        guard let e = macDoc["epoch"]?.int else { throw TransportError.badResponse("The relay's Mac record is unreadable.") }
        if member.spaceKeys[String(e)] != nil { return e }
        let P = try uid()
        let path = ConnectPaths.wrap(U, M, P, e)
        guard let w = try await readMember(path), let sealed = w.sealed, let pair = member.invite.key else {
            throw TransportError.unreachable("No key for this iPhone yet.")
        }
        let wrap = try EnvelopeCrypto.open(WrapPayload.self, key: try ConnectKeys.wrap(pair, U, M, P), path: path,
                                           sealed: sealed, expect: OpenExpectation(purpose: .wrap, epoch: e))
        guard wrap.epoch == e, Base64URL.decode(wrap.key)?.count == 32 else { throw SealError.malformed }
        // The first wrap must answer this phone's own claim, not a replayed one.
        if first, wrap.challenge != member.challenge { throw ConnectError.wrongClaim }
        member.spaceKeys[String(e)] = wrap.key
        member.macName = String(wrap.mac.prefix(80))
        vaults.membership.save(member)
        return e
    }

    // MARK: MacTransport

    /// Checks this phone is still a member and whether the Mac says it's awake. Throws `.asleep`
    /// when it isn't (the relay can still be read), `.removed` when Connect shut this phone out.
    /// Whether the relay answered the last read at all (ADR-074): false when it was unreachable
    /// (no network, Firebase down), nil before any read since `hello` began.
    public private(set) var relayAnswered: Bool?

    public func hello() async throws -> Hello {
        relayAnswered = nil
        guard member.approved else { throw TransportError.unreachable("Waiting for your Mac to approve this iPhone.") }
        try await refreshKeys()
        touch()
        if !macIsAwake { throw TransportError.asleep(since: macLastSeen) }
        return Hello(mac: member.macName ?? "your Mac", capabilities: ["connect"])
    }

    public var macIsAwake: Bool {
        guard macAwake == true, let seen = macLastSeen else { return false }
        return Date().timeIntervalSince(seen) < ConnectTTL.asleepAfter
    }

    /// Sends a call through the mailbox and waits a little for the Mac's receipt. A durable call
    /// (a note, an early answer) that is in the relay but not answered yet throws `.relayed`:
    /// it's delivered, and the same envelope id sent again only looks for the answer.
    public func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        guard let method = envelope.call?.method else { throw TransportError.badResponse("Not a call.") }
        let durable = PhoneMethod.durable.contains(method)
        let e = try await refreshKeys()
        let P = try uid()
        let C = envelope.id
        guard ConnectInvite.isId(C), C.count <= 80, let pair = member.invite.key else { throw TransportError.badResponse("Bad command id.") }
        let path = ConnectPaths.command(U, M, P, C)
        let x = Self.millis(Date().addingTimeInterval(durable ? ConnectTTL.durable : ConnectTTL.live))
        let plaintext = try Wire.encoder().encode(envelope)
        // The relay takes one sealed command of at most 64 KB (firestore.rules). Anything bigger
        // (a saved picture) isn't sent at all: it waits for the Mac's Wi-Fi (ADR-057).
        guard Self.fitsCommand(plaintext.count) else { throw TransportError.tooLarge }
        let sealed = try EnvelopeCrypto.seal(key: try ConnectKeys.command(pair, U, M, P), path: path, purpose: .command,
                                             epoch: e, expires: x, plaintext: plaintext)
        do {
            try await client.create(path, fields: [
                "from": .string(P),
                "class": .string(durable ? "durable" : "live"),
                "expiresAt": .timestamp(Self.date(millis: x)),
                "sealed": sealed.firestore,
            ], serverTime: ["createdAt"])
        } catch FirebaseError.permissionDenied, FirebaseError.alreadyExists {
            // A retry of a command already queued or answered: commands are immutable, so the
            // rules refuse the rewrite. That's success, not failure.
            async let pending = try? client.get(path)
            async let answered = try? client.get(ConnectPaths.receipt(U, M, P, C))
            let (p, a) = await (pending, answered)
            if (p ?? nil) == nil, (a ?? nil) == nil { throw try await membershipError() }
        } catch let error as FirebaseError {
            throw Self.transportError(error)
        }
        touch()
        let liveWait = PhoneMethod.slow.contains(method) ? PhoneMethod.slowWait : pace.liveWait
        let deadline = Date().addingTimeInterval(durable ? (macIsAwake ? pace.durableWait : 0) : liveWait)
        repeat {
            if let r = try await receipt(C) { return r }
            if Date() >= deadline { break }
            try await Task.sleep(for: pace.receiptPoll)
        } while true
        throw durable ? TransportError.relayed : TransportError.unreachable("Your Mac didn't answer.")
    }

    /// The Mac's answer to a command, once it has one.
    public func receipt(_ C: String) async throws -> CallResult? {
        let P = try uid()
        let path = ConnectPaths.receipt(U, M, P, C)
        guard let d = try await readMember(path), let sealed = d.sealed, let pair = member.invite.key else { return nil }
        let data = try EnvelopeCrypto.open(key: try ConnectKeys.receipt(pair, U, M, P), path: path, sealed: sealed,
                                           expect: OpenExpectation(purpose: .receipt))
        guard let env = Wire.envelope(data), let result = env.result, result.for == C else {
            throw TransportError.badResponse("The Mac's answer didn't read.")
        }
        touch()
        return result
    }

    /// Snapshots the phone is showing besides Today (a board, settings): `events()` reads each
    /// again when the Mac republishes it, as it does Today (ADR-067). The screens set it.
    private var watched: Set<SnapshotRequest> = []

    public func watch(_ requests: Set<SnapshotRequest>) { watched = requests.subtracting([.home]) }

    /// The document a snapshot is published as, when the phone knows it.
    private func documentId(_ request: SnapshotRequest) -> String? {
        switch request {
        case .home: "home"
        case let .loop(name): progress.loopIds[name]
        case .moodboards, .catalog, .settings: request.key
        case let .board(key): progress.boardIds?[key ?? ""]
        }
    }

    /// The Mac's last published Today or loop, decrypted. Works while the Mac sleeps.
    public func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope {
        let id: String
        switch request {
        case .home: id = "home"
        case let .loop(name):
            if progress.loopIds[name] == nil { _ = try await snapshot(.home) }
            guard let cloudId = progress.loopIds[name] else {
                throw TransportError.badResponse("Your Mac hasn't shared that loop.")
            }
            id = cloudId
        case .moodboards, .catalog, .settings:
            id = request.key
        case let .board(key):
            // Boards are found through the moodboards list, as loops are through Today.
            if progress.boardIds?[key ?? ""] == nil { _ = try await snapshot(.moodboards) }
            guard let cloudId = progress.boardIds?[key ?? ""] else {
                throw TransportError.badResponse("Your Mac hasn't shared that moodboard.")
            }
            id = cloudId
        }
        let path = ConnectPaths.snapshot(U, M, id)
        guard let d = try await readMember(path), let sealed = d.sealed else {
            throw TransportError.badResponse("Your Mac hasn't shared \(id == "home" ? "Today" : "that") yet.")
        }
        return try await openSnapshot(path, sealed)
    }

    private func openSnapshot(_ path: String, _ sealed: Sealed) async throws -> PhoneEnvelope {
        let env = try await open(path, sealed, .snapshot)
        if case let .home(home)? = env.snapshot?.content {
            for l in home.loops { if let c = l.cloudId, ConnectInvite.isId(c) { progress.loopIds[l.name] = c } }
            saveProgress()
        }
        if case let .moodboards(m)? = env.snapshot?.content {
            var ids = progress.boardIds ?? [:]
            for b in m.boards { if let c = b.cloudId, ConnectInvite.isId(c) { ids[b.key ?? ""] = c } }
            progress.boardIds = ids
            saveProgress()
        }
        touch()
        return env
    }

    /// Polls the relay: the live meeting's event batches as they come (followed through its last
    /// batch, the one that says it ended), Today when the Mac republishes it, and whether the Mac
    /// is still awake. Ends with `.asleep` when it falls asleep, `.removed` when shut out.
    public nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await self.poll { continuation.yield($0) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func poll(_ yield: @Sendable (PhoneEnvelope) -> Void) async throws {
        var following: [String: Bool] = [:] // meeting id → still live
        var lastHome = Date.distantPast, lastPresence = Date()
        let homePath = ConnectPaths.snapshot(U, M, "home")
        while !Task.isCancelled {
            for env in try await meetingBatches(&following) { yield(env) }
            if Date().timeIntervalSince(lastHome) >= pace.home {
                lastHome = Date()
                // Only the revision first; the whole snapshot only when it moved.
                if let d = try await readMember(homePath, mask: ["sealed.r"]),
                   let r = d["sealed"]?.map?["r"]?.int, r > (progress.seen[homePath] ?? 0),
                   let env = try? await snapshot(.home) {
                    yield(env)
                }
                // The other screens' snapshots, the same way (a revision read each, then the
                // whole document only when it moved).
                for request in watched.sorted(by: { $0.key < $1.key }) {
                    guard let id = documentId(request) else { continue }
                    let path = ConnectPaths.snapshot(U, M, id)
                    if let d = try? await readMember(path, mask: ["sealed.r"]),
                       let r = d["sealed"]?.map?["r"]?.int, r > (progress.seen[path] ?? 0),
                       let env = try? await snapshot(request) {
                        yield(env)
                    }
                }
            }
            if Date().timeIntervalSince(lastPresence) >= pace.presence {
                lastPresence = Date()
                try await refreshKeys()
                // Asleep is asleep, even with a meeting document still marked live (a relay
                // that stopped without closing it must not keep the phone "connected").
                if !macIsAwake { throw TransportError.asleep(since: macLastSeen) }
            }
            touch()
            try await Task.sleep(for: following.isEmpty ? pace.idle : pace.meeting)
        }
    }

    /// New batches of every live meeting, and of meetings this phone was following until their
    /// `meeting-ended` batch has come (the Mac marks the meeting not live right after writing it,
    /// so stopping at `live == false` could miss the end).
    private func meetingBatches(_ following: inout [String: Bool]) async throws -> [PhoneEnvelope] {
        let live = try await query(ConnectPaths.meetings(U, M), where: .equal("live", .bool(true)), limit: 20)
        let liveIds = Set(live.map { $0.path.split(separator: "/").last.map(String.init) ?? "" })
        for id in liveIds { following[id] = true }
        for id in following.keys where !liveIds.contains(id) { following[id] = false }
        var out: [PhoneEnvelope] = []
        for (S, isLive) in following.sorted(by: { $0.key < $1.key }) {
            let (batches, ended) = try await newBatches(S)
            out += batches
            // Done with it once its end came, or it's no longer live and nothing more is coming.
            if ended || (!isLive && batches.isEmpty) { following[S] = nil }
        }
        return out
    }

    private func newBatches(_ S: String) async throws -> ([PhoneEnvelope], ended: Bool) {
        var out: [PhoneEnvelope] = []
        var ended = false
        while true {
            let after = progress.cursors[S] ?? -1
            let docs = try await query(ConnectPaths.events(U, M, S), where: .greater("seq", .int(after)), orderBy: "seq", limit: 200)
            for d in docs {
                guard let seq = d["seq"]?.int, let sealed = d.sealed else { continue }
                var opened: PhoneEnvelope?
                do {
                    opened = try await open(d.path, sealed, .events, now: Date())
                } catch is SealError {
                    opened = nil // tampered, expired or malformed: skip it for good
                } catch {
                    // Offline while fetching a rotated key: try this batch again next time.
                    if !out.isEmpty { saveProgress() }
                    return (out, ended)
                }
                progress.cursors[S] = max(progress.cursors[S] ?? -1, seq)
                guard var env = opened, var batch = env.events else { continue }
                // Each meeting numbers its batches from 0: give it its own "boot", so the phone
                // sees a new meeting rather than a replay of the last one's numbers.
                batch.boot = "\(batch.boot)~\(S)"
                if batch.events.contains(where: { $0.type == "meeting-ended" }) { ended = true }
                env.body = .events(batch)
                out.append(env)
            }
            if docs.count < 200 { break }
        }
        if !out.isEmpty { saveProgress() }
        return (out, ended)
    }

    // MARK: Leaving

    /// Unpairing: deletes this phone's anonymous account (nobody can read the relay as it again)
    /// and wipes its keys, identity and progress. Best effort online; the wipe always happens.
    public func forget() async {
        try? await client.deleteAccount()
        await client.forget()
        vaults.wipe()
        member.spaceKeys = [:]
        member.approved = false
        membershipState = .removed
    }

    /// Looks again at whether this phone is still in (for the Settings sheet).
    public func checkMembership() async -> ConnectStatus {
        guard member.approved else { return status }
        do {
            try await refreshKeys()
            membershipState = .approved
            touch()
        } catch {
            // `membershipError` already recorded removed / Mac off; anything else is just offline.
        }
        return status
    }

    // MARK: Plumbing

    private func uid() throws -> String {
        guard let phoneUid else { throw TransportError.removed }
        return phoneUid
    }

    private func readMember(_ path: String, mask: [String]? = nil) async throws -> FirestoreDocument? {
        do {
            let r = try await client.get(path, mask: mask)
            relayAnswered = true
            return r
        } catch FirebaseError.permissionDenied {
            relayAnswered = true
            throw try await membershipError()
        } catch let e as FirebaseError {
            // ADR-074: no network or Firebase down is "the relay never answered".
            if case .unavailable = e { relayAnswered = false } else { relayAnswered = true }
            throw Self.transportError(e)
        }
    }

    private func query(_ collection: String, where f: FirebaseClient.Filter, orderBy: String? = nil, limit: Int) async throws -> [FirestoreDocument] {
        do {
            let r = try await client.query(collection, where: f, orderBy: orderBy, limit: limit)
            relayAnswered = true
            return r
        } catch FirebaseError.permissionDenied {
            relayAnswered = true
            throw try await membershipError()
        } catch let e as FirebaseError {
            // ADR-074: no network or Firebase down is "the relay never answered".
            if case .unavailable = e { relayAnswered = false } else { relayAnswered = true }
            throw Self.transportError(e)
        }
    }

    /// After a refusal: is this phone still in? Its own membership is always readable to it.
    private func membershipError() async throws -> TransportError {
        guard let P = phoneUid else { return .removed }
        do {
            let d = try await client.get(ConnectPaths.device(U, M, P))
            if d == nil { membershipState = .macOff; return .removed }
            if d?["active"]?.bool != true { membershipState = .removed; return .removed }
            return .unreachable("Connect said no.")
        } catch FirebaseError.signedOut {
            membershipState = .removed
            return .removed
        } catch let e as FirebaseError {
            return Self.transportError(e)
        }
    }

    private func open(_ path: String, _ sealed: Sealed, _ purpose: SealPurpose, now: Date? = nil) async throws -> PhoneEnvelope {
        if member.spaceKeys[String(sealed.e)] == nil { try await refreshKeys() }
        guard let k = member.spaceKeys[String(sealed.e)].flatMap(Base64URL.decode) else {
            throw TransportError.badResponse("No key for that yet.")
        }
        let key = try ConnectKeys.content(purpose, SymmetricKey(data: k), U, M, sealed.e)
        let data = try EnvelopeCrypto.open(key: key, path: path, sealed: sealed, expect: OpenExpectation(
            purpose: purpose, epoch: sealed.e, minRev: progress.seen[path] ?? 0, now: now.map(Self.millis)))
        progress.seen[path] = max(progress.seen[path] ?? 0, sealed.r)
        guard let env = Wire.envelope(data) else { throw TransportError.badResponse("Something from your Mac didn't read.") }
        return env
    }

    private func noteMac(_ d: FirestoreDocument) {
        macAwake = d["awake"]?.bool
        macLastSeen = d["lastSeen"]?.date
    }

    private func touch() {
        progress.lastSync = Date()
        saveProgress()
    }

    private func saveProgress() { vaults.progress.save(progress) }

    static func transportError(_ e: FirebaseError) -> TransportError {
        switch e {
        case .signedOut: .removed
        case let .unavailable(m): .unreachable(m)
        default: .unreachable(e.errorDescription ?? "Connect didn't answer.")
        }
    }

    /// Whether a command of `bytes` plaintext seals to at most `SaveLimits.connectCommand`
    /// characters: AES-GCM adds a 16-byte tag, and base64 turns 3 bytes into 4 characters.
    public static func fitsCommand(_ bytes: Int) -> Bool {
        ((bytes + 16 + 2) / 3) * 4 <= SaveLimits.connectCommand
    }

    static func millis(_ d: Date) -> Int { Int((d.timeIntervalSince1970 * 1000).rounded()) }
    static func date(millis: Int) -> Date { Date(timeIntervalSince1970: Double(millis) / 1000) }
}

public enum ConnectError: Error, Sendable, Equatable, LocalizedError {
    case badInvite, used, expired, denied, wrongClaim

    public var errorDescription: String? {
        switch self {
        case .badInvite: "That code doesn't carry a working invite."
        case .used: "This code was already used. Show a new one on your Mac."
        case .expired: "The code ran out before your Mac said yes. Show a new one on your Mac."
        case .denied: "Your Mac said no."
        case .wrongClaim: "Your Mac answered a different request. Pair again."
        }
    }
}
