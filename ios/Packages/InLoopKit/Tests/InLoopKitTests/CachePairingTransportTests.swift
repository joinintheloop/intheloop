import Foundation
import Testing
@testable import InLoopKit

@Suite("Cache")
struct CacheTests {
    @Test func roundTripsEachKind() throws {
        let store = scratchStore()
        defer { store.removeAll() }
        let cache = SnapshotCache(store: store)
        let home = try fixture("snapshot-home.json")
        let loop = try fixture("snapshot-loop.json")
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        try cache.save(home, receivedAt: at)
        try cache.save(loop, receivedAt: at)
        // Not a snapshot: nothing written.
        try cache.save(try fixture("hello.json"))
        #expect(cache.load(.home)?.envelope == home)
        #expect(cache.load(.home)?.receivedAt == at)
        #expect(cache.load(.loop("crumb"))?.envelope == loop)
        #expect(cache.load(.loop("party")) == nil)
        #expect(cache.loadAll().count == 2)
        // Kept out of backups.
        let values = try store.url("home").resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(values.isExcludedFromBackup == true)
        cache.clear()
        #expect(cache.load(.home) == nil)
    }

    @Test func aCorruptFileReadsAsNothing() throws {
        let store = scratchStore()
        defer { store.removeAll() }
        try store.write(["not": "an entry"], to: "home")
        #expect(SnapshotCache(store: store).load(.home) == nil)
    }
}

@Suite("Pairing links")
struct PairingTests {
    let secret = "q3Xb2m0fTt5rLwV7pZ9k1sYc4dHn8aJe6uGiRoQyBvE"

    @Test func readsTheMacsLink() throws {
        let link = try #require(Pairing.parse("inloop://pair?mac=Jack%27s%20Mac%20mini&hosts=192.168.1.20%2C10.0.0.4&port=47930&id=a1b2c3d4&secret=\(secret)"))
        #expect(link.pairing.mac == "Jack's Mac mini")
        #expect(link.pairing.hosts == ["192.168.1.20", "10.0.0.4"])
        #expect(link.pairing.port == 47930)
        #expect(link.pairing.id == "a1b2c3d4")
        #expect(link.secret == secret)
    }

    @Test func toleratesPastedText() throws {
        let link = try #require(Pairing.parse("  Here's the link: inloop://pair?id=x1&secret=\(secret)&space=s9&invite=i7 \n"))
        #expect(link.pairing.mac == "your Mac")
        #expect(link.pairing.port == Pairing.defaultPort)
        #expect(link.pairing.extra == ["space": "s9", "invite": "i7"])
    }

    @Test func refusesWhatIsntAPairingLink() {
        #expect(Pairing.parse("https://example.com/pair?id=1&secret=\(secret)") == nil)
        #expect(Pairing.parse("inloop://project/crumb") == nil)
        #expect(Pairing.parse("inloop://pair?id=1") == nil)
        #expect(Pairing.parse("inloop://pair?id=1&secret=short") == nil)
        #expect(Pairing.parse("inloop://pair?secret=\(secret)") == nil)
        #expect(Pairing.parse("") == nil)
        #expect(Pairing.parse("inloop://pair?id=1&secret=\(secret)&port=99999")?.pairing.port == Pairing.defaultPort)
    }

    @Test func sseDataLines() {
        #expect(SSE.data("data: {\"a\":1}") == "{\"a\":1}")
        #expect(SSE.data("data:{}") == "{}")
        #expect(SSE.data(": beat") == nil)
        #expect(SSE.data("event: x") == nil)
    }
}

@Suite("Fixture transport")
struct FixtureTransportTests {
    @Test func servesTheGeneratedFixtures() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .fixtureOnly, demo: false))
        #expect(try await mac.hello().mac == "Jack's Mac mini")
        let home = try await mac.snapshot(.home)
        guard case let .home(h)? = home.snapshot?.content else { Issue.record("home"); return }
        #expect(h.loops.count == 2)
        var got: [PhoneEnvelope] = []
        for try await env in mac.events() {
            got.append(env)
            break
        }
        #expect(got.first?.events?.seq == 7)
    }

    @Test func appliesACallOnceAndShowsFeedbackInTheInbox() async throws {
        let mac = FixtureTransport(directory: fixtures)
        let note = PhoneEnvelope.call(PhoneMethod.workNote, ["crumb", "Bigger logo"])
        let first = try await mac.call(note)
        let again = try await mac.call(note)
        #expect(first.ok && first.repeat == nil)
        #expect(again.repeat == true && again.result == first.result)
        guard case let .home(h)? = try await mac.snapshot(.home).snapshot?.content else { Issue.record("home"); return }
        #expect(h.inbox.first?.text == "Bigger logo" && h.inbox.first?.state == "queued")
        _ = try await mac.call(.call(PhoneMethod.answerQuestion, ["crumb", "q_logo", "The drawn one"]))
        guard case let .loop(l)? = try await mac.snapshot(.loop("crumb")).snapshot?.content else { Issue.record("loop"); return }
        #expect(!l.questions.contains { $0.id == "q_logo" })
    }

    @Test func theDemoMeetingPausesAtTheDecision() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .onStart, speed: 1000))
        var state = AppState()
        let stream = mac.events()
        let reader = Task {
            var s = AppState()
            reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: .now))
            for try await env in stream {
                reduce(&s, .received(env, at: .now))
                if s.meeting?.ask != nil || s.meeting?.ended == true { break }
            }
            return s
        }
        try await Task.sleep(for: .milliseconds(50))
        _ = try await mac.call(.call(PhoneMethod.meetingStart, ["crumb", .null, ["channel": "phone"]]))
        state = try await reader.value
        let m = try #require(state.meeting)
        #expect(m.ask?.id == "ask_logo")
        // The person's lines come from the phone, not the script.
        #expect(m.transcript.contains { $0.who == .claude })
        #expect(!m.transcript.contains { $0.who == .you })
        #expect(m.position?.title == "Your logo")
    }

    @Test func offlineMeansUnreachable() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(offline: true))
        await #expect(throws: TransportError.self) { try await mac.hello() }
        await #expect(throws: TransportError.self) { try await mac.call(.call(PhoneMethod.workNote, ["a", "b"])) }
    }
}

@Suite("Fixture jumps")
struct FixtureJumpTests {
    @Test func jumpingToAStepPublishesEverythingBeforeIt() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .jump(to: "hours")))
        _ = try await mac.hello()
        let stream = mac.events()
        let reader = Task { () async throws -> AppState in
            var s = AppState()
            reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: .now))
            for try await env in stream {
                reduce(&s, .received(env, at: .now))
                if s.meeting?.position?.title == "Hours on phones" { break }
            }
            return s
        }
        let s = try await reader.value
        #expect(s.meeting?.stage?.headline == "Your hours, on a phone")
        #expect((s.meeting?.transcript.count ?? 0) >= 2)
    }
}
