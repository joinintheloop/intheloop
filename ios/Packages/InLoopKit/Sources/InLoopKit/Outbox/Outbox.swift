import Foundation

/// Something the person wrote for the Mac, and where it is on its way there.
public struct OutboxItem: Codable, Sendable, Hashable, Identifiable {
    public enum State: String, Codable, Sendable, Hashable {
        /// Written while the Mac was away; goes when it's back.
        case queued
        /// On its way; the Mac hasn't answered yet.
        case waiting
        /// The Mac answered and applied it.
        case sent
        /// The Mac answered and said no (`message` says why). Not retried.
        case rejected
    }

    /// The envelope, kept whole: every retry sends this same id, so the Mac applies it once.
    public var envelope: PhoneEnvelope
    public var state: State
    public var createdAt: Date
    public var attempts: Int
    public var lastAttempt: Date?
    public var answeredAt: Date?
    public var message: String?
    public var result: JSONValue?
    /// In Connect's relay: delivered, and the Mac answers when it wakes. Asking again (same id)
    /// only looks for its answer, and later items don't wait behind it (the Mac drains its
    /// mailbox in order).
    public var relayed: Bool?
    /// A saved picture's bytes, in a file beside the outbox (not in its JSON, which is
    /// rewritten on every change); put into the call only as it goes (ADR-057).
    public var attachment: String?
    /// Too big for Connect (a picture): waits for the Mac's Wi-Fi, and later items go ahead of it.
    public var held: Bool?
    /// Its picture was made small enough for Connect, after waiting a day for the Wi-Fi.
    public var shrunk: Bool?

    public var id: String { envelope.id }
    /// A moodboard save, read back out of its call.
    public var save: MoodboardSave? { MoodboardSave.from(envelope) }
    public var method: String { envelope.call?.method ?? "" }
    /// The loop it's for (every queueable call's first argument).
    public var project: String { envelope.call?.args.first?.string ?? "" }
    /// What the person wrote: the note (its second argument; a third is where it points), or
    /// the answer (its last).
    public var text: String {
        guard let args = envelope.call?.args else { return "" }
        if method == PhoneMethod.workNote, args.count >= 2 { return args[1].string ?? "" }
        return args.last?.string ?? ""
    }
    /// A note left from the work viewer says where it points.
    public var pointed: Bool { method == PhoneMethod.workNote && (envelope.call?.args.count ?? 0) >= 3 }
    /// For an early answer, the question it answers.
    public var questionId: String? {
        guard method == PhoneMethod.answerQuestion, let args = envelope.call?.args, args.count >= 3 else { return nil }
        return args[1].string
    }
}

/// Feedback and early answers written on the phone, kept on disk until the Mac has answered for
/// each one. Delivered strictly in order, retried with backoff, always with the same envelope id.
/// Only `PhoneMethod.queueable` calls come in here (or, for an outbox made with `accepts`, the
/// settings and moodboard edits in `PhoneMethod.parityQueueable`); live meeting calls never do.
public actor Outbox {
    public private(set) var items: [OutboxItem]
    private let store: FileStore?
    private let accepts: Set<String>
    private static let key = "outbox"
    /// Sent and rejected items are kept a while, so the phone can say "Sent" and the inbox can
    /// show it until the Mac's own snapshot has it.
    public static let keepAnswered: TimeInterval = 7 * 24 * 3600
    /// For a picture that waited `holdForWiFi` without the Mac's Wi-Fi: makes it fit `maxBytes`
    /// (ADR-057). Nil: pictures only ever go over the Wi-Fi.
    private var shrink: (@Sendable (Data, Int) -> Data?)?
    private var holdForWiFi: TimeInterval = SaveLimits.holdForWiFi

    /// Lets a picture that waited too long for the Wi-Fi go through Connect, smaller.
    public func relayHeldPictures(after: TimeInterval = SaveLimits.holdForWiFi, shrink: @escaping @Sendable (Data, Int) -> Data?) {
        holdForWiFi = after
        self.shrink = shrink
    }

    public init(store: FileStore? = .appSupport("outbox"), accepts: Set<String> = PhoneMethod.queueable) {
        self.store = store
        self.accepts = accepts.subtracting(PhoneMethod.liveOnly)
        var loaded = store?.read([OutboxItem].self, from: Self.key) ?? []
        // Anything that was mid-flight when the app quit is unknown, so it goes again (same id).
        // One in the relay stays there: asking again only looks for its answer.
        for i in loaded.indices where loaded[i].state == .waiting && loaded[i].relayed != true { loaded[i].state = .queued }
        self.items = loaded
    }

    public enum EnqueueError: Error, Equatable { case notQueueable(String), attachmentNotSaved, notSaved }

    /// Adds a call to the end of the queue. Refuses anything live. `attachment` is a saved
    /// picture for a `moodboard:save`: kept in a file, and added to the call as it goes.
    @discardableResult
    public func enqueue(_ envelope: PhoneEnvelope, attachment: Data? = nil, at now: Date = .now) throws -> OutboxItem {
        guard let method = envelope.call?.method, accepts.contains(method) else {
            throw EnqueueError.notQueueable(envelope.call?.method ?? "?")
        }
        if let existing = items.first(where: { $0.id == envelope.id }) { return existing }
        var item = OutboxItem(envelope: envelope, state: .queued, createdAt: now, attempts: 0)
        if let attachment {
            let name = Self.attachmentName(envelope.id)
            if let store {
                do { try store.writeData(attachment, to: name) } catch { throw EnqueueError.attachmentNotSaved }
            } else {
                memoryFiles[name] = attachment
            }
            item.attachment = name
        }
        items.append(item)
        // Kept on disk, or not taken at all: the caller may be holding the only other copy.
        if let store {
            do {
                try store.write(items, to: Self.key)
            } catch {
                items.removeLast()
                if let name = item.attachment { dropFile(name) }
                throw EnqueueError.notSaved
            }
        }
        return item
    }

    /// Pictures kept in memory, for an outbox without a store (fixture runs, tests).
    private var memoryFiles: [String: Data] = [:]

    static func attachmentName(_ id: String) -> String { "\(SaveDrop.safe(id)).jpg" }

    /// The envelope as it goes: with its picture put back in. Nil when the picture is gone.
    func wire(_ item: OutboxItem) -> PhoneEnvelope? {
        guard let name = item.attachment else { return item.envelope }
        guard let data = store?.readData(name) ?? memoryFiles[name], var call = item.envelope.call,
              case var .object(arg)? = call.args.first else { return nil }
        arg["image"] = .string(data.base64EncodedString())
        call.args[0] = .object(arg)
        var env = item.envelope
        env.body = .call(call)
        return env
    }

    /// The picture saved with an item, if any.
    public func attachment(of id: String) -> Data? {
        guard let name = items.first(where: { $0.id == id })?.attachment else { return nil }
        return store?.readData(name) ?? memoryFiles[name]
    }

    /// How long to wait after `attempts` tries: 2, 4, 8 … up to a minute.
    public static func backoff(_ attempts: Int) -> TimeInterval {
        attempts == 0 ? 0 : min(60, pow(2, Double(attempts)))
    }

    /// The next item due to go, if the one at the front of the line is due. Order is strict:
    /// a later note never overtakes an earlier one, except one already in Connect's relay (the
    /// Mac takes those in order anyway), which is only asked about again after its backoff.
    public func nextDue(at now: Date = .now) -> OutboxItem? {
        next(at: now, ignoreBackoff: false, skipping: [])
    }

    private func next(at now: Date, ignoreBackoff: Bool, skipping: Set<String>) -> OutboxItem? {
        for item in items where item.state == .queued || item.state == .waiting {
            let inRelay = item.relayed == true
            // Waiting for the Wi-Fi: tried again only on a fresh connection, and never in the way.
            let held = item.held == true && item.state == .queued
            if skipping.contains(item.id) { if inRelay || held { continue } else { return nil } }
            // A held picture whose day is up is due like any other (it goes through Connect, smaller).
            if held && !ignoreBackoff && !(relayDue(item, at: now)) { continue }
            // On its way and not in the relay: nothing overtakes it.
            if item.state == .waiting, !inRelay { return nil }
            let since = item.lastAttempt.map { now.timeIntervalSince($0) } ?? .infinity
            if ignoreBackoff && !inRelay || since >= Self.backoff(item.attempts) { return item }
            if !inRelay { return nil }
        }
        return nil
    }

    /// When something is next due (for a timer), if anything is waiting.
    public func nextAttemptDate() -> Date? {
        var dates: [Date] = []
        for item in items where item.state == .queued || item.state == .waiting {
            if item.held == true, item.state == .queued {
                // Goes when the Wi-Fi is back, or through Connect once its day is up.
                if let at = relayDeadline(item) { dates.append(at) }
                continue
            }
            let at = (item.lastAttempt ?? item.createdAt).addingTimeInterval(Self.backoff(item.attempts))
            if item.relayed == true { dates.append(at); continue }
            if item.state == .queued { dates.append(at) }
            break
        }
        return dates.min()
    }

    /// Sends everything due, in order, through `transport`. Stops at the first item that gets
    /// no answer (the Mac went away again) so order holds; an item the relay took (`.relayed`)
    /// is delivered, so the next one may go. Returns how many got an answer.
    @discardableResult
    public func drain(via transport: any MacTransport, at now: @Sendable () -> Date = { .now }, ignoreBackoff: Bool = false) async -> Int {
        var answered = 0
        var tried = Set<String>()
        while let item = next(at: now(), ignoreBackoff: ignoreBackoff, skipping: tried) {
            tried.insert(item.id)
            guard let envelope = wire(item) else {
                // Its picture is gone (storage cleared under it): nothing to send, said once.
                mark(item.id) { $0.state = .rejected; $0.answeredAt = now(); $0.message = "The picture wasn't kept on this iPhone." }
                continue
            }
            mark(item.id) { $0.state = .waiting; $0.attempts += 1; $0.lastAttempt = now() }
            do {
                let result = try await transport.call(envelope)
                apply(result, at: now())
                answered += 1
            } catch TransportError.relayed {
                mark(item.id) { $0.state = .waiting; $0.relayed = true }
            } catch TransportError.tooLarge {
                // Not sent: it waits for the Wi-Fi, without counting as a failed try…
                mark(item.id) { $0.state = .queued; $0.held = true; $0.attempts = max(0, $0.attempts - 1) }
                // …unless it has waited a day: then a smaller copy goes through Connect, now.
                if now().timeIntervalSince(item.createdAt) >= holdForWiFi, shrinkForRelay(item.id) {
                    tried.remove(item.id)
                }
            } catch {
                mark(item.id) { $0.state = $0.relayed == true ? .waiting : .queued }
                break
            }
        }
        prune(at: now())
        return answered
    }

    /// When a held picture may go through Connect instead, if it can.
    private func relayDeadline(_ item: OutboxItem) -> Date? {
        guard shrink != nil, item.shrunk != true else { return nil }
        return item.createdAt.addingTimeInterval(holdForWiFi)
    }

    private func relayDue(_ item: OutboxItem, at now: Date) -> Bool {
        relayDeadline(item).map { now >= $0 } ?? false
    }

    /// Makes a held picture small enough for one Connect command. False if it can't (no
    /// shrinker, already tried, or the picture won't go that small).
    private func shrinkForRelay(_ id: String) -> Bool {
        guard let shrink, let item = items.first(where: { $0.id == id }), item.shrunk != true,
              let name = item.attachment, let data = store?.readData(name) ?? memoryFiles[name],
              let base = try? Wire.encoder().encode(item.envelope).count else { return false }
        let budget = SaveLimits.relayImageBytes(envelopeWithoutImage: base)
        guard budget > 4_000, let small = shrink(data, budget), small.count <= budget else {
            mark(id) { $0.shrunk = true } // won't fit: it waits for the Wi-Fi after all
            return false
        }
        if let store { guard (try? store.writeData(small, to: name)) != nil else { return false } } else { memoryFiles[name] = small }
        mark(id) { $0.held = nil; $0.shrunk = true }
        return true
    }

    /// The Mac's answer to one of ours (from a drain, or a receipt that came another way).
    public func apply(_ result: CallResult, at now: Date = .now) {
        mark(result.for) {
            $0.state = result.ok ? .sent : .rejected
            $0.answeredAt = now
            $0.result = result.result
            $0.message = result.error?.message
            $0.relayed = nil
            $0.held = nil
        }
        // Delivered or refused, the picture's file has done its job.
        if let name = items.first(where: { $0.id == result.for })?.attachment { dropFile(name) }
    }

    /// Takes a rejected or queued item out (the person deleted it).
    public func remove(_ id: String) {
        if let name = items.first(where: { $0.id == id })?.attachment { dropFile(name) }
        items.removeAll { $0.id == id }
        persist()
    }

    /// Takes an item back only if it hasn't left: still queued, not in Connect's relay, not on
    /// its way. Checked and removed in one step, so a drain can't send it in between.
    public func withdraw(_ id: String) -> Bool {
        guard let item = items.first(where: { $0.id == id }), item.state == .queued, item.relayed != true else { return false }
        remove(id)
        return true
    }

    /// Forgets everything (unpairing).
    public func clear() {
        for name in items.compactMap(\.attachment) { dropFile(name) }
        items = []
        store?.remove(Self.key)
    }

    private func dropFile(_ name: String) {
        store?.removeData(name)
        memoryFiles[name] = nil
    }

    public var pending: [OutboxItem] { items.filter { $0.state == .queued || $0.state == .waiting } }

    private func prune(at now: Date) {
        let before = items.count
        let old = items.filter { ($0.state == .sent || $0.state == .rejected) && now.timeIntervalSince($0.answeredAt ?? now) > Self.keepAnswered }
        for name in old.compactMap(\.attachment) { dropFile(name) }
        items.removeAll { ($0.state == .sent || $0.state == .rejected) && now.timeIntervalSince($0.answeredAt ?? now) > Self.keepAnswered }
        if items.count != before { persist() }
    }

    private func mark(_ id: String, _ change: (inout OutboxItem) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[i])
        persist()
    }

    private func persist() {
        try? store?.write(items, to: Self.key)
    }
}

/// Live calls (start, say, answer, next, leave): sent now or not at all. One quick retry with
/// the same id covers a blip; after that, or after any gap in the connection, the phone says it
/// didn't reach the Mac rather than replaying a stale command into a meeting that moved on.
public enum LiveCall {
    public static let retryWindow: TimeInterval = 3

    public enum Outcome: Sendable, Equatable {
        case answered(CallResult)
        case notDelivered(String)
    }

    public static func send(_ envelope: PhoneEnvelope, via transport: any MacTransport,
                            connectionIsCurrent: @Sendable () async -> Bool = { true }) async -> Outcome {
        let started = Date()
        for attempt in 0..<2 {
            do {
                return .answered(try await transport.call(envelope))
            } catch TransportError.unpaired {
                return .notDelivered(TransportError.unpaired.errorDescription ?? "")
            } catch {
                guard attempt == 0, Date().timeIntervalSince(started) < retryWindow, await connectionIsCurrent() else { break }
                try? await Task.sleep(for: .milliseconds(400))
            }
        }
        return .notDelivered("That didn't reach your Mac.")
    }
}
