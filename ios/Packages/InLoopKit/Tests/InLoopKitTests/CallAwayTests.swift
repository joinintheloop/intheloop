import Foundation
import Testing
@testable import InLoopKit

/// Leaving the app mid-meeting (ADR-083): it pauses, waits ten minutes for Resume, then ends.
@Suite("Leaving the app pauses the meeting")
struct CallAwayTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("Only a meeting already under way before this launch comes back paused")
    func relaunchRule() {
        let launch = t0
        // The owner's (Nov 2): started 0.2 s before a fresh launch, nothing said yet. Not paused.
        #expect(!CallAway.pausesAfterRelaunch(joinedHere: false, startedHere: false,
                                              startedAt: launch.addingTimeInterval(-0.2), launchedAt: launch, saidBefore: false))
        // Started by this launch, or joined here: never.
        #expect(!CallAway.pausesAfterRelaunch(joinedHere: false, startedHere: true,
                                              startedAt: launch.addingTimeInterval(-600), launchedAt: launch, saidBefore: true))
        #expect(!CallAway.pausesAfterRelaunch(joinedHere: true, startedHere: false,
                                              startedAt: launch.addingTimeInterval(-600), launchedAt: launch, saidBefore: true))
        // Reopened mid-meeting: something was said, or it began well before the launch.
        #expect(CallAway.pausesAfterRelaunch(joinedHere: false, startedHere: false,
                                             startedAt: launch.addingTimeInterval(-5), launchedAt: launch, saidBefore: true))
        #expect(CallAway.pausesAfterRelaunch(joinedHere: false, startedHere: false,
                                             startedAt: launch.addingTimeInterval(-120), launchedAt: launch, saidBefore: false))
        // No start time and nothing said: not enough to call it a relaunch.
        #expect(!CallAway.pausesAfterRelaunch(joinedHere: false, startedHere: false,
                                              startedAt: nil, launchedAt: launch, saidBefore: false))
    }

    /// A meeting on this phone, the mic open, Claude halfway through a reply.
    func talking() -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        v.phoneSpeaks = true
        reduce(&v, .micTapped)
        reduce(&v, .hostSaid("The goals card is up. What do you want at the end?"))
        reduce(&v, .sentenceStarted)
        return v
    }

    @Test func leavingStopsClaudeAndTheMicAndSaysWhy() {
        var v = talking()
        #expect(v.speaking && v.listening)
        let effects = reduce(&v, .appLeft(at: t0))
        #expect(effects == [.stopListening(deliver: false), .stopSpeaking])
        #expect(v.paused == .away)
        #expect(v.awaySince == t0)
        #expect(!v.speaking && v.queue.isEmpty && !v.listening)
        // The line closes: nothing keeps the app running in the background.
        #expect(!v.lineOpen)
        // Mute is still yours: Resume brings the open mic back.
        #expect(v.mic == .open)
        #expect(CallPill(meeting: LiveMeeting(fromPhone: true), voice: v).line == "Paused · Tap to resume")
    }

    @Test func nothingMoreIsSaidAloudWhileAway() {
        var v = talking()
        reduce(&v, .appLeft(at: t0))
        // A reply that arrives while away is shown, not said.
        #expect(reduce(&v, .hostSaid("Still there?")) == [])
        #expect(!v.speaking)
        #expect(v.said.last == CallCaption(who: .claude, text: "Still there?"))
        // A partial heard by a recognizer about to stop is ignored.
        #expect(reduce(&v, .heard("hello there")) == [])
    }

    @Test func resumeBringsTheMicBack() {
        var v = talking()
        reduce(&v, .appLeft(at: t0))
        #expect(reduce(&v, .resumeTapped) == [.startListening])
        #expect(v.paused == nil && v.awaySince == nil)
        #expect(v.listening && v.lineOpen)
    }

    @Test func aPhoneCallWhileAwayDoesntResumeIt() {
        var v = talking()
        reduce(&v, .appLeft(at: t0))
        #expect(reduce(&v, .interruptionBegan) == [])
        #expect(reduce(&v, .interruptionEnded(shouldResume: true)) == [])
        #expect(v.paused == .away)
    }

    @Test func leavingDuringAPhoneCallBecomesAway() {
        var v = talking()
        reduce(&v, .interruptionBegan)
        #expect(v.paused == .interrupted)
        reduce(&v, .appLeft(at: t0))
        #expect(v.paused == .away)
        // iOS giving the audio back doesn't bring the meeting back: you weren't there.
        #expect(reduce(&v, .interruptionEnded(shouldResume: true)) == [])
        #expect(v.paused == .away)
    }

    @Test func aMeetingOnTheMacDoesntPause() {
        var v = CallVoice()
        v.permission = .granted
        reduce(&v, .micTapped)
        #expect(reduce(&v, .appLeft(at: t0)) == [])
        #expect(v.paused == nil)
    }

    @Test func leavingTwiceKeepsTheFirstTime() {
        var v = talking()
        reduce(&v, .appLeft(at: t0))
        reduce(&v, .appLeft(at: t0.addingTimeInterval(60)))
        #expect(v.awaySince == t0)
    }

    @Test func endingClearsIt() {
        var v = talking()
        reduce(&v, .appLeft(at: t0))
        reduce(&v, .ended)
        #expect(v.paused == nil && v.awaySince == nil)
    }

    @Test func comingBackWithinTenMinutesOffersResumeAfterItEnds() {
        #expect(CallAway.limit == 600)
        #expect(CallAway.onReturn(awaySince: t0, now: t0) == .offerResume)
        #expect(CallAway.onReturn(awaySince: t0, now: t0.addingTimeInterval(599)) == .offerResume)
        #expect(CallAway.onReturn(awaySince: t0, now: t0.addingTimeInterval(600)) == .end)
        #expect(CallAway.onReturn(awaySince: t0, now: t0.addingTimeInterval(3600)) == .end)
        #expect(CallAway.onReturn(awaySince: t0, now: t0.addingTimeInterval(5), limit: 3) == .end)
    }

    @Test func aLockPausesForNowAndOptionBKeepsGoing() {
        // The decision (ADR-083): a lock pauses, as leaving the app does.
        #expect(CallAway.lockPauses)
        #expect(CallAway.pausesOnLeaving(locked: true))
        #expect(CallAway.pausesOnLeaving(locked: false))
        // Option B: a lock keeps the call going like FaceTime; leaving the app still pauses.
        #expect(!CallAway.pausesOnLeaving(locked: true, lockPauses: false))
        #expect(CallAway.pausesOnLeaving(locked: false, lockPauses: false))
    }
}
