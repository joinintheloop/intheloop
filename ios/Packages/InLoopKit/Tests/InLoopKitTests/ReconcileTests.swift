import Foundation
import Testing
@testable import InLoopKit

/// From the Codex review: the phone's meeting must agree with what the Mac says is on.
@Suite("Reconciling with the Mac")
struct ReconcileTests {
    let t0 = Date(timeIntervalSince1970: 1_793_379_600)

    func home(live: Bool, loopStatus: String = "ready") -> PhoneEnvelope {
        let h = HomeSnapshot(mac: .init(name: "Mac", awake: true, at: "2026-10-30T17:00:00.000Z"),
                             loops: [LoopSummary(name: "crumb", title: "Crumb", status: loopStatus)],
                             calendar: [], inbox: [],
                             live: live ? .init(project: "crumb", title: "Crumb", startedAt: "2026-10-30T17:00:00.000Z") : nil)
        return PhoneEnvelope(from: .mac, body: .snapshot(Snapshot(home: h, rev: 1)))
    }

    func events(_ e: [JSONValue], seq: Int = 1) -> PhoneEnvelope {
        PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: seq, boot: "b", events: e.map(PhoneEvent.init))))
    }

    func home(live: HomeSnapshot.Live) -> PhoneEnvelope {
        let h = HomeSnapshot(mac: .init(name: "Mac", awake: true, at: "2026-10-30T17:00:00.000Z"),
                             loops: [LoopSummary(name: "crumb", title: "Crumb", status: "ready"),
                                     LoopSummary(name: "garden", title: "Garden", status: "ready")],
                             calendar: [], inbox: [], live: live)
        return PhoneEnvelope(from: .mac, body: .snapshot(Snapshot(home: h, rev: 2)))
    }

    /// Codex review of preview v2: after Take over on the Mac, Leave on the phone mustn't end it.
    @Test func aMeetingTakenOverOnTheMacIsNoLongerThePhones() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        #expect(s.meeting?.fromPhone == true)
        let started = ISO8601DateFormatter().string(from: t0)
        reduce(&s, .received(home(live: .init(project: "crumb", title: "Crumb", startedAt: started, channel: "phone")), at: t0.addingTimeInterval(5)))
        #expect(s.meeting?.fromPhone == true)
        reduce(&s, .received(home(live: .init(project: "crumb", title: "Crumb", startedAt: started, channel: "mac")), at: t0.addingTimeInterval(60)))
        #expect(s.meeting?.fromPhone == false)
        #expect(s.meeting?.ended == false)
    }

    /// Codex review of preview v2: a meeting that ended while away, then another one, isn't one meeting.
    @Test func anotherMeetingReplacesOneThatEndedWhileAway() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&s, .received(events([["type": "host", "text": "Hello."]]), at: t0))
        let later = ISO8601DateFormatter().string(from: t0.addingTimeInterval(3600))
        reduce(&s, .received(home(live: .init(project: "garden", title: "Garden", startedAt: later, channel: "mac")), at: t0.addingTimeInterval(3700)))
        #expect(s.meeting?.project == "garden")
        #expect(s.meeting?.transcript.isEmpty == true)
        #expect(s.meeting?.fromPhone == false)
        // The same loop an hour later is a new meeting too.
        var t = AppState()
        reduce(&t, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&t, .received(events([["type": "host", "text": "Hello."]]), at: t0))
        reduce(&t, .received(home(live: .init(project: "crumb", title: "Crumb", startedAt: later)), at: t0.addingTimeInterval(3700)))
        #expect(t.meeting?.transcript.isEmpty == true)
    }

    @Test func aMeetingThatEndedWhileAwayEnds() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&s, .received(events([["type": "host", "text": "Hello."]]), at: t0))
        reduce(&s, .disconnected(.unreachable("x"), at: t0.addingTimeInterval(60)))
        reduce(&s, .received(home(live: false), at: t0.addingTimeInterval(600)))
        #expect(s.meeting?.ended == true)
        #expect(s.meeting?.isWrappingUp == true)
    }

    @Test func aStartThatNeverHappenedIsDropped() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        // Within the grace period Today may simply not show it yet.
        reduce(&s, .received(home(live: false), at: t0.addingTimeInterval(5)))
        #expect(s.meeting != nil)
        reduce(&s, .received(home(live: false), at: t0.addingTimeInterval(LiveMeeting.startGrace + 1)))
        #expect(s.meeting == nil)
    }

    @Test func aRefusedStartLeavesNoPhantom() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        #expect(reduce(&s, .startRefused) == [.refreshHome])
        #expect(s.meeting == nil)
    }

    @Test func aMeetingFirstSeenInEventsGetsItsLoopFromToday() {
        var s = AppState()
        reduce(&s, .received(home(live: false), at: t0))
        reduce(&s, .received(events([["type": "stage", "item": ["kind": "site", "caption": "Header"]]]), at: t0))
        #expect(s.meeting != nil && s.meeting?.project == nil)
        reduce(&s, .received(home(live: true), at: t0.addingTimeInterval(1)))
        #expect(s.meeting?.project == "crumb" && s.meeting?.title == "Crumb")
        #expect(s.meeting?.stage?.headline == "Header")
    }

    @Test func withTheVoiceOffTheCaptionIsTheReplysLastSentence() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&s, .received(events([["type": "speaking", "on": false],
                                      ["type": "host", "text": "The header is bigger now. Does that feel right?"]]), at: t0))
        #expect(s.meeting?.caption == "Does that feel right?")
        // With the voice on, `spoken` drives the caption and whole replies don't replace it.
        reduce(&s, .received(events([["type": "spoken", "text": "One sentence."],
                                     ["type": "host", "text": "One sentence. Then another."]], seq: 2), at: t0))
        #expect(s.meeting?.caption == "One sentence.")
    }

    @Test func aCutOffReplyIsMarkedWithWhatWasSaid() {
        var s = AppState()
        reduce(&s, .startingMeeting(project: "crumb", title: "Crumb", at: t0))
        reduce(&s, .received(events([["type": "host", "text": "One. Two. Three."],
                                     ["type": "host-cut", "text": "One. Two. Three.", "said": "One.", "unsaid": "Two. Three."]]), at: t0))
        #expect(s.meeting?.transcript.last?.cut == LiveMeeting.Line.Cut(said: "One.", unsaid: "Two. Three."))
        // The first mark stays (it's the cut that happened); a line cut on this phone is marked too.
        reduce(&s, .cut(text: "One. Two. Three.", said: "", unsaid: "One. Two. Three."))
        #expect(s.meeting?.transcript.last?.cut?.said == "One.")
        reduce(&s, .received(events([["type": "host", "text": "Four. Five."]], seq: 2), at: t0))
        reduce(&s, .cut(text: "Four. Five.", said: "Four.", unsaid: "Five."))
        #expect(s.meeting?.transcript.last?.cut == LiveMeeting.Line.Cut(said: "Four.", unsaid: "Five."))
        // An older Mac's unknown event, or a cut of words not in the chat, changes nothing.
        reduce(&s, .cut(text: "Never shown.", said: "", unsaid: "Never shown."))
        #expect(s.meeting?.transcript.count == 2)
    }

    @Test func theNewerSummaryWins() throws {
        var s = AppState()
        let loopEnv = try fixture("snapshot-loop.json")
        reduce(&s, .received(loopEnv, at: t0))
        #expect(s.loop("crumb")?.state == .ready)
        reduce(&s, .received(home(live: false, loopStatus: "building"), at: t0.addingTimeInterval(60)))
        #expect(s.loop("crumb")?.state == .building)
    }
}
