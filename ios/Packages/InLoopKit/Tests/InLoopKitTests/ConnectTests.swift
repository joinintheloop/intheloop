import Foundation
import Testing
@testable import InLoopKit

/// Connect's pieces that need no network: the link's invite, Firestore's value format, the
/// device-name header, relayed notes in the outbox, the relay states, and the Wi-Fi-first race.
@Suite("Connect")
struct ConnectTests {
    let secret = "q3Xb2m0fTt5rLwV7pZ9k1sYc4dHn8aJe6uGiRoQyBvE"
    // 32 bytes, base64url without padding, as the Mac writes `ck`.
    let key = "pLtb0g1Y3m2kQe9VXv8H4n7rS5u6wA_Zc-JdKfTqRio"

    /// The link the Mac app's QR carries with Connect on (phone-in-app's `link()`): the LAN
    /// pairing, then `cu cm ci ck cx`.
    func link(_ extra: String) -> String {
        "inloop://pair?mac=Jack%27s+Mac+mini&hosts=192.168.1.20&port=47930&id=a1b2c3d4&secret=\(secret)&\(extra)"
    }

    @Test func readsConnectsInviteFromTheLink() throws {
        let invite = "cu=Uowner123&cm=388d75eedb1dedd1092b456f&ci=RGGeNQ0123456789abcdefghijklmnopqrstuvwxyzAB&ck=\(key)&cx=1793412345678"
        let l = try #require(Pairing.parse(link(invite)))
        #expect(l.pairing.mac == "Jack's Mac mini")
        let i = try #require(l.invite)
        #expect(i.owner == "Uowner123" && i.mac == "388d75eedb1dedd1092b456f")
        #expect(i.invite.count == 44)
        #expect(i.key?.bitCount == 256)
        #expect(Int64((i.expiresAt.timeIntervalSince1970 * 1000).rounded()) == 1_793_412_345_678)
        // The pairing key never goes into the pairing file.
        #expect(l.pairing.extra.isEmpty)
    }

    @Test func aBrokenInviteLeavesAWiFiPairing() throws {
        for bad in ["cu=U&cm=M&ci=I&ck=\(key.dropLast())&cx=1", "cu=U&cm=M&ci=I&ck=\(key)&cx=soon",
                    "cu=U&cm=M&ck=\(key)&cx=1", "cu=U/x&cm=M&ci=I&ck=\(key)&cx=1", "cu=U&cm=M&ci=I&ck=\(key)="] {
            let l = try #require(Pairing.parse(link(bad)), "\(bad)")
            #expect(l.invite == nil, "\(bad)")
            #expect(Pairing.connectFields.isDisjoint(with: l.pairing.extra.keys), "\(bad)")
        }
        #expect(try #require(Pairing.parse(link("x=1"))).invite == nil)
    }

    @Test func base64URLIsStrict() {
        #expect(Base64URL.decode(key)?.count == 32)
        #expect(Base64URL.decode(key + "=") == nil)
        #expect(Base64URL.decode("ab+c") == nil)
        #expect(Base64URL.decode(Base64URL.encode(Data([0xfb, 0xff]))) == Data([0xfb, 0xff]))
    }

    @Test func firestoreTimesAreExactToTheMillisecond() {
        // The rules compare `expiresAt` with the sealed header's `x`: one millisecond off fails.
        for ms in [Int64(0), 1, 999, 1_000, 1_793_412_345_678, 1_793_412_345_001, 1_761_876_160_123] {
            let d = Date(timeIntervalSince1970: Double(ms) / 1000)
            let s = FirestoreValue.rfc3339(d)
            let back = FirestoreValue.parseTime(s)!
            #expect(Int64((back.timeIntervalSince1970 * 1000).rounded()) == ms, "\(ms) → \(s)")
            #expect(s.hasSuffix(String(format: ".%03lldZ", ms % 1000)))
        }
        let nanos = FirestoreValue.parseTime("2026-10-31T02:22:40.123456789Z")!
        #expect(Int64((nanos.timeIntervalSince1970 * 1000).rounded()) % 1000 == 123)
        #expect(FirestoreValue.parseTime("2026-10-31T02:22:40Z") != nil)
    }

    @Test func firestoreValuesRoundTrip() throws {
        let sealed = Sealed(v: 1, p: "command", e: 2, r: 0, x: 1_793_412_345_678, n: "AAAAAAAAAAAAAAAA", c: String(repeating: "A", count: 24))
        let v: FirestoreValue = .map(["sealed": sealed.firestore, "live": .bool(true), "at": .timestamp(Date(timeIntervalSince1970: 1)),
                                      "n": .null, "list": .array([.int(1), .string("x")])])
        let json = try JSONSerialization.data(withJSONObject: v.json)
        let back = FirestoreValue(json: try JSONSerialization.jsonObject(with: json))
        #expect(back == v)
        let doc = FirestoreDocument(path: "a/b", fields: back!.map!)
        #expect(doc.sealed == sealed)
        // Integers come as strings over REST; a JS number written as a double still reads.
        #expect(FirestoreValue(json: ["integerValue": "42"])?.int == 42)
        #expect(FirestoreValue(json: ["doubleValue": 3.0])?.int == 3)
        #expect(FirestoreValue(json: ["doubleValue": 3.5])?.int == nil)
    }

    @Test func theDeviceNameHeaderIsPercentEncoded() {
        #expect(LANTransport.headerValue("Jack's iPhone") == "Jack%27s%20iPhone")
        #expect(LANTransport.headerValue("Mia\u{2019}s iPhone") == "Mia%E2%80%99s%20iPhone")
        #expect(LANTransport.headerValue("   ") == nil)
        #expect(LANTransport.headerValue(String(repeating: "a", count: 80))?.count == 40)
        #expect(LANTransport.headerValue("a\nb") == "ab")
    }

    // MARK: The outbox and the relay

    /// A relay that takes a note into the mailbox and answers only once its Mac wakes.
    actor Relay: MacTransport {
        var awake = false
        var calls: [String] = []
        func wake() { awake = true }
        func hello() async throws -> Hello { Hello(mac: "Relay") }
        func call(_ e: PhoneEnvelope) async throws -> CallResult {
            calls.append(e.id)
            guard awake else { throw TransportError.relayed }
            return CallResult(for: e.id, ok: true)
        }
        nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
        func snapshot(_ r: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("") }
    }

    @Test func aRelayedNoteDoesntHoldUpTheNextOne() async throws {
        let box = Outbox(store: nil)
        let relay = Relay()
        let t0 = Date()
        let a = try await box.enqueue(.call(PhoneMethod.workNote, ["crumb", "first"]), at: t0)
        let b = try await box.enqueue(.call(PhoneMethod.workNote, ["crumb", "second"]), at: t0)
        #expect(await box.drain(via: relay, at: { t0 }, ignoreBackoff: true) == 0)
        // Both delivered to the relay, in order; neither applied yet.
        #expect(await relay.calls == [a.id, b.id])
        #expect(await box.items.allSatisfy { $0.state == .waiting && $0.relayed == true })
        #expect(await box.pending.count == 2)
        // Asking again right away is pointless: they wait for their backoff.
        _ = await box.drain(via: relay, at: { t0 }, ignoreBackoff: true)
        #expect(await relay.calls.count == 2)
        // The Mac wakes; after the backoff the outbox asks again (same ids) and gets answers.
        await relay.wake()
        let later = t0.addingTimeInterval(5)
        #expect(await box.drain(via: relay, at: { later }) == 2)
        #expect(await relay.calls == [a.id, b.id, a.id, b.id])
        #expect(await box.items.allSatisfy { $0.state == .sent && $0.relayed == nil })
    }

    @Test func aRelayedNoteStaysRelayedAcrossALaunch() async throws {
        let store = scratchStore()
        let first = Outbox(store: store)
        let relay = Relay()
        _ = try await first.enqueue(.call(PhoneMethod.workNote, ["crumb", "kept"]))
        _ = await first.drain(via: relay, ignoreBackoff: true)
        let second = Outbox(store: store)
        #expect(await second.items.first?.state == .waiting)
        #expect(await second.items.first?.relayed == true)
        #expect(await second.nextAttemptDate() != nil)
    }

    // MARK: States

    @Test func theConnectionSaysWhichWayAndWhenTheMacSlept() {
        var s = AppState()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        reduce(&s, .connected(Hello(mac: "M"), at: t0, route: .cloud))
        #expect(s.connection.route == .cloud)
        #expect(s.connection.isOnline && !s.connection.relayOnly)
        let slept = t0.addingTimeInterval(-600)
        reduce(&s, .disconnected(.asleep(since: slept), at: t0.addingTimeInterval(60)))
        #expect(s.connection == .offline(since: slept, reason: .asleep))
        #expect(s.connection.relayOnly && !s.connection.isOnline)
        reduce(&s, .disconnected(.removed, at: t0.addingTimeInterval(120)))
        if case .offline(_, .removed) = s.connection {} else { Issue.record("removed") }
        #expect(!s.connection.relayOnly)
        reduce(&s, .connected(Hello(mac: "M"), at: t0.addingTimeInterval(180)))
        #expect(s.connection.route == .lan)
    }

    // MARK: Wi-Fi first

    actor SlowMac: MacTransport {
        let delay: Duration
        init(_ d: Duration) { delay = d }
        func hello() async throws -> Hello { try await Task.sleep(for: delay); return Hello(mac: "Slow") }
        func call(_ e: PhoneEnvelope) async throws -> CallResult { CallResult(for: e.id, ok: true, result: "lan") }
        nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> { AsyncThrowingStream { $0.finish() } }
        func snapshot(_ r: SnapshotRequest) async throws -> PhoneEnvelope { throw TransportError.unreachable("") }
        func stageImage(key: String, part: String) async throws -> Data { Data("\(key)/\(part)".utf8) }
        func speech(_ sentence: String) async throws -> Data { Data("voice:\(sentence)".utf8) }
    }

    @Test func theWiFiGetsAShortChanceNotAForever() async throws {
        let start = Date()
        await #expect(throws: TransportError.self) {
            try await Session.within(.milliseconds(150)) { try await SlowMac(.seconds(10)).hello() }
        }
        #expect(Date().timeIntervalSince(start) < 2)
        let quick = try await Session.within(.seconds(2)) { try await SlowMac(.milliseconds(10)).hello() }
        #expect(quick.mac == "Slow")
    }

    @Test func onTheWiFiEverythingGoesThere() async throws {
        let s = Session(lan: SlowMac(.milliseconds(1)), cloud: nil)
        #expect(try await s.hello().mac == "Slow")
        #expect(await s.route == .lan)
        #expect(try await s.call(.call(PhoneMethod.workNote, ["a", "b"])).result == "lan")
        // The stage's pictures come through the Session from the Wi-Fi (Codex review of preview v2).
        #expect(try await s.stageImage(key: "k", part: "top") == Data("k/top".utf8))
        // So does Claude's voice from the Mac (ADR-070).
        #expect(try await s.speech("Got it.") == Data("voice:Got it.".utf8))
    }

    @Test func claudesVoiceFromTheMacIsWiFiOnly() async throws {
        let s = Session(lan: nil, cloud: nil)
        await #expect(throws: TransportError.self) { try await s.speech("Got it.") }
        // What came over is checked before it's played.
        var wav = Data("RIFF".utf8) + Data(count: 4) + Data("WAVE".utf8)
        wav += Data(count: 40)
        #expect(SpeechAudio.isWAV(wav))
        #expect(!SpeechAudio.isWAV(Data("{\"error\":{}}".utf8)))
    }

    @Test func withNothingAnsweringTheSessionSaysSo() async throws {
        let s = Session(lan: nil, cloud: nil)
        await #expect(throws: TransportError.self) { try await s.hello() }
        #expect(await s.route == nil)
        await #expect(throws: TransportError.self) { try await s.call(.call(PhoneMethod.workNote, ["a", "b"])) }
        await #expect(throws: TransportError.self) { try await s.snapshot(.home) }
        await #expect(throws: TransportError.self) { try await s.stageImage(key: "k", part: "top") }
    }
}
