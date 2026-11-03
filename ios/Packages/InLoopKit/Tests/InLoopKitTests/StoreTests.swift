import Foundation
import Testing
@testable import InLoopKit

@Suite("The reducer")
struct StoreTests {
    let t0 = Date(timeIntervalSince1970: 1_793_379_600)

    func online() throws -> AppState {
        var s = AppState()
        reduce(&s, .connecting)
        let effects = reduce(&s, .connected(try #require(try fixture("hello.json").hello), at: t0))
        #expect(effects == [.refreshHome])
        return s
    }

    @Test func liveMeetingFromTheEventsFixture() throws {
        var s = try online()
        reduce(&s, .received(try fixture("snapshot-home.json"), at: t0))
        // The home snapshot says a meeting is on: the phone follows it.
        #expect(s.meeting?.project == "crumb")
        #expect(s.meeting?.fromPhone == false)

        let env = try fixture("events.json")
        let batch = try #require(env.events)
        // Up to the ask: stage, caption, transcript, the open decision.
        var partial = s
        reduce(&partial, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: batch.seq, boot: batch.boot, events: Array(batch.events.prefix(6))))), at: t0))
        let m = try #require(partial.meeting)
        #expect(m.stage?.headline == "The new header")
        #expect(m.segment == "change-a")
        #expect(m.presence == .speaking)
        #expect(m.caption == "The bakery name is now the first thing you see.")
        #expect(m.transcript.map(\.who) == [.claude, .you])
        #expect(m.transcript.last?.text == "Yes, much better.")
        #expect(m.ask?.id == "ask_1")
        #expect(m.ask?.words == "Use your Instagram logo, or keep the drawn emblem?")

        // The whole batch: the ask is answered and becomes a decision; the unknown event is ignored.
        reduce(&s, .received(env, at: t0))
        let done = try #require(s.meeting)
        #expect(done.ask == nil)
        #expect(done.decided == [.init(question: "Use your Instagram logo, or keep the drawn emblem?", answer: "Keep the drawn emblem")])
        #expect(s.stream == .init(boot: "boot-a1", seq: 7))
    }

    @Test func theMacsDecidedLineBecomesTheOptionsLabel() {
        let options = [AskOption(id: "A", label: "Use my Instagram logo"), AskOption(id: "B", label: "Keep the drawn emblem")]
        // The Mac app, its demo, and older builds each say it differently; the After card shows words.
        #expect(chosenLabel("Decided: B, Keep the drawn emblem", options) == "Keep the drawn emblem")
        #expect(chosenLabel("Decided: B", options) == "Keep the drawn emblem")
        #expect(chosenLabel("Keep the drawn emblem", options) == "Keep the drawn emblem")
        #expect(chosenLabel("A", options) == "Use my Instagram logo")
        #expect(chosenLabel("Decided: C, Something else entirely", options) == "Something else entirely")
    }

    @Test func aReplayedBatchIsIgnoredAndAGapRefreshes() throws {
        var s = try online()
        let env = try fixture("events.json")
        reduce(&s, .received(env, at: t0))
        let count = s.meeting?.transcript.count
        #expect(reduce(&s, .received(env, at: t0)) == [])
        #expect(s.meeting?.transcript.count == count)
        let later = PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 10, boot: "boot-a1", events: [PhoneEvent(["type": "spoken", "text": "Hi"])])))
        #expect(reduce(&s, .received(later, at: t0)) == [.refreshHome])
        let restarted = PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "boot-b2", events: [])))
        #expect(reduce(&s, .received(restarted, at: t0)) == [.refreshHome])
        #expect(s.stream == .init(boot: "boot-b2", seq: 1))
    }

    @Test func typedLinesAreNotDoubledByTheMacsEcho() throws {
        var s = try online()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: t0))
        reduce(&s, .said("Can the button be green?"))
        let echo = PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: [
            PhoneEvent(["type": "you", "text": "Can the button be green?"]),
            PhoneEvent(["type": "host", "text": "Green it is."]),
            PhoneEvent(["type": "you", "text": "Can the button be green?"]),
        ])))
        reduce(&s, .received(echo, at: t0))
        // The first echo folds into the typed line; a second identical line was really said twice.
        #expect(s.meeting?.transcript.map(\.who) == [.you, .claude, .you])
        #expect(s.meeting?.fromPhone == true)
    }

    @Test func wrapUpAndAfterCard() throws {
        var s = try online()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: t0))
        let events: [JSONValue] = [
            ["type": "plan", "segments": [["id": "a", "title": "Header", "kind": "site"], ["id": "b", "title": "Logo", "kind": "decision"]]],
            ["type": "stage", "item": ["kind": "site", "caption": "Header"], "segment": "a"],
            ["type": "stage", "item": ["kind": "decision", "question": "Logo?", "options": [["id": "A", "label": "x"], ["id": "B", "label": "y"]]], "segment": "b"],
            ["type": "booked", "meetingId": "mtg_next", "when": "2026-11-05T17:00:00.000Z"],
            ["type": "ask", "ask": ["id": "r1", "kind": "rate"]],
        ]
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: events.map(PhoneEvent.init)))), at: t0))
        var m = try #require(s.meeting)
        // A decision on stage doesn't replace the work behind it; the position follows the plan.
        #expect(m.stage?.headline == "Header")
        #expect(m.position?.index == 2 && m.position?.count == 2)
        #expect(m.isWrappingUp && !m.ended)
        #expect(m.booked?.date != nil)
        reduce(&s, .rated(5))
        let end: [JSONValue] = [
            ["type": "meeting-ended", "meetingId": "mtg_1", "endedIn": "done"],
            ["type": "build", "status": "started", "text": "Making the button green", "project": "crumb"],
            ["type": "build", "status": "progress", "text": "Pricing page", "project": "crumb"],
            ["type": "build", "status": "progress", "text": "Not ours", "project": "party"],
        ]
        let effects = reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 2, boot: "b", events: end.map(PhoneEvent.init)))), at: t0))
        m = try #require(s.meeting)
        #expect(effects.contains(.refreshHome) && effects.contains(.refreshLoop("crumb")))
        #expect(m.ended && m.rated == 5)
        #expect(m.builds == ["Making the button green", "Pricing page"])
        #expect(reduce(&s, .closeMeeting) == [.refreshHome])
        #expect(s.meeting == nil)
    }

    /// The owner, 2026-11-01: the After card's rating couldn't be changed after the first tap.
    /// The answered ask is kept, so a second score goes to the same ask (the Mac replaces it).
    @Test func aRatingCanBeChangedAfterItIsGiven() throws {
        var s = try online()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb and Co", at: t0))
        #expect(s.meeting?.rateAskId == nil)
        let ask: [JSONValue] = [["type": "ask", "ask": ["id": "r1", "kind": "rate"]]]
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: ask.map(PhoneEvent.init)))), at: t0))
        #expect(s.meeting?.rateAskId == "r1")
        reduce(&s, .rated(2))
        #expect(s.meeting?.ask == nil && s.meeting?.rated == 2)
        #expect(s.meeting?.rateAskId == "r1")
        reduce(&s, .rated(4))
        #expect(s.meeting?.rated == 4 && s.meeting?.rateAskId == "r1")
        // A Mac that says the rating was answered (the fixtures do): still changeable.
        var t = try online()
        reduce(&t, .startingMeeting(project: "crumb", title: "Crumb and Co", at: t0))
        let answered: [JSONValue] = [["type": "ask", "ask": ["id": "r2", "kind": "rate"]], ["type": "answered", "id": "r2", "text": ""]]
        reduce(&t, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: answered.map(PhoneEvent.init)))), at: t0))
        #expect(t.meeting?.ask == nil && t.meeting?.rateAskId == "r2")
    }

    @Test func offlineKeepsWhatWasSeenAndSaysSince() throws {
        var s = try online()
        reduce(&s, .received(try fixture("snapshot-home.json"), at: t0))
        let later = t0.addingTimeInterval(600)
        reduce(&s, .disconnected(.unreachable("gone"), at: later))
        // Offline since the last time the Mac answered, not since the phone noticed.
        #expect(s.connection == .offline(since: t0, reason: .unreachable))
        #expect(s.home?.value.loops.count == 2)
        #expect(s.home?.receivedAt == t0)
        reduce(&s, .disconnected(.unreachable("still gone"), at: later.addingTimeInterval(60)))
        #expect(s.connection == .offline(since: t0, reason: .unreachable))
        reduce(&s, .disconnected(.unpaired, at: later))
        #expect(s.connection == .offline(since: t0, reason: .unpaired))
    }

    @Test func aCachedSnapshotNeverReplacesANewerOne() throws {
        var s = AppState()
        let env = try fixture("snapshot-home.json")
        reduce(&s, .received(env, at: t0))
        reduce(&s, .restored(.init(envelope: env, receivedAt: t0.addingTimeInterval(-3600))))
        #expect(s.home?.receivedAt == t0)
        var cold = AppState()
        reduce(&cold, .restored(.init(envelope: env, receivedAt: t0)))
        #expect(cold.home != nil && cold.macName == "Jack's Mac mini")
        // A cached "live" meeting is old news: no banner from the cache.
        #expect(cold.meeting == nil)
    }

    @Test func loopsSortSoonestFirst() throws {
        var s = AppState()
        reduce(&s, .received(try Wire.decoder.decode(PhoneEnvelope.self, from: Data(contentsOf: fixtures.appending(path: "demo/home.json"))), at: t0))
        #expect(s.loopsByNext.map(\.name) == ["crumb", "party", "running", "investors", "party-invites"])
        #expect(s.loop("party")?.state == .building)
    }
}
