import Foundation
import Testing
@testable import InLoopKit

/// The call as a call (ADR-051): iOS taking the audio and giving it back, AirPods coming and
/// going, the speaker and the earpiece, the line that keeps a locked phone in the meeting, and
/// mute holding through all of it.
@Suite("The call's line")
struct CallLineTests {
    func inCall(mic: CallVoice.Mic = .open) -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        reduce(&v, .meetingOnPhone(true))
        if mic == .open { reduce(&v, .micTapped) }
        return v
    }

    // MARK: The line

    @Test func theLineRunsForTheWholeMeetingOnThePhoneMutedOrNot() {
        var v = inCall(mic: .muted)
        #expect(v.lineOpen)
        #expect(!v.listening)
        reduce(&v, .micTapped)
        #expect(v.lineOpen && v.listening)
        reduce(&v, .micTapped)
        #expect(v.lineOpen)
        reduce(&v, .ended)
        reduce(&v, .meetingOnPhone(false))
        #expect(!v.lineOpen)
    }

    @Test func afterTheMeetingEndsNothingReopensTheLine() {
        var v = inCall(mic: .muted)
        reduce(&v, .hostSaid("Goodbye."))
        reduce(&v, .ended)
        #expect(!v.lineOpen)
        // Claude's echo settling after the hang-up doesn't bring the mic back (Codex review).
        reduce(&v, .echoSettled)
        reduce(&v, .sentenceDone)
        #expect(!v.lineOpen)
        #expect(reduce(&v, .hostSaid("Late.")) == [])
    }

    @Test func resumeWorksEvenIfIOSNeverSaysTheInterruptionEnded() {
        var v = inCall()
        reduce(&v, .interruptionBegan)
        #expect(reduce(&v, .resumeTapped) == [.startListening])
        #expect(v.paused == nil)
    }

    @Test func withoutTheMicAllowedThereIsNoLineAndAMacMeetingOnlyOpensItWhileYouTalk() {
        var v = CallVoice()
        reduce(&v, .meetingOnPhone(true))
        #expect(!v.lineOpen)

        var mac = CallVoice()
        mac.permission = .granted
        #expect(!mac.lineOpen)
        reduce(&mac, .micTapped)
        #expect(mac.lineOpen)
        reduce(&mac, .micTapped)
        #expect(!mac.lineOpen)
    }

    // MARK: Interruptions

    @Test func aPhoneCallStopsBothVoicesThenTheyComeBackOnTheirOwn() {
        var v = inCall()
        reduce(&v, .hostSaid("First. Second."))
        reduce(&v, .heard("so")) // one word: not enough to cut Claude off
        #expect(reduce(&v, .interruptionBegan) == [.stopListening(deliver: false), .stopSpeaking])
        #expect(v.paused == .interrupted)
        #expect(!v.listening && !v.speaking && v.queue.isEmpty)
        #expect(!v.lineOpen)
        #expect(v.heard == "")
        // Still unmuted: it's iOS that stopped the mic, not you.
        #expect(v.mic == .open)
        // What Claude says meanwhile is in the chat, not read out after the call.
        #expect(reduce(&v, .hostSaid("While you were away.")) == [])
        #expect(reduce(&v, .heard("late words")) == [])
        #expect(reduce(&v, .interruptionEnded(shouldResume: true)) == [.startListening])
        #expect(v.paused == nil && v.listening && v.lineOpen)
        #expect(reduce(&v, .hostSaid("Welcome back.")) == [.speak("Welcome back.")])
    }

    @Test func anInterruptionThatDoesntSayResumeWaitsForResume() {
        var v = inCall()
        reduce(&v, .interruptionBegan)
        #expect(reduce(&v, .interruptionEnded(shouldResume: false)) == [])
        #expect(v.paused == .waiting)
        #expect(!v.listening)
        #expect(reduce(&v, .resumeTapped) == [.startListening])
        #expect(v.paused == nil)
        // Nothing to resume: nothing happens.
        #expect(reduce(&v, .resumeTapped) == [])
    }

    @Test func muteHoldsThroughAnInterruption() {
        var v = inCall(mic: .muted)
        #expect(reduce(&v, .interruptionBegan) == [])
        #expect(reduce(&v, .interruptionEnded(shouldResume: true)) == [])
        #expect(v.mic == .muted && !v.listening)
        #expect(v.lineOpen)

        // Muted during the pause: still muted after it.
        var w = inCall()
        reduce(&w, .interruptionBegan)
        #expect(reduce(&w, .micTapped) == [])
        #expect(reduce(&w, .interruptionEnded(shouldResume: true)) == [])
        #expect(w.mic == .muted)

        // Unmuted during the pause: it listens once the call is back, not before.
        var x = inCall(mic: .muted)
        reduce(&x, .interruptionBegan)
        #expect(reduce(&x, .micTapped) == [])
        #expect(!x.listening)
        #expect(reduce(&x, .interruptionEnded(shouldResume: true)) == [.startListening])
    }

    @Test func aHeldMicIsLetGoByAnInterruptionAndCantBePressedDuringIt() {
        var v = inCall(mic: .muted)
        reduce(&v, .holdBegan)
        reduce(&v, .heard("half a"))
        #expect(reduce(&v, .interruptionBegan) == [.stopListening(deliver: false)])
        #expect(!v.holding)
        #expect(reduce(&v, .holdBegan) == [])
        #expect(reduce(&v, .holdEnded) == [])
        #expect(reduce(&v, .interruptionEnded(shouldResume: true)) == [])
        #expect(v.mic == .muted)
        // The released hold's words never come: nothing is sent when the old run reports.
        #expect(reduce(&v, .finished("")) == [])
    }

    @Test func outsideACallOnThePhoneAnInterruptionChangesNothing() {
        var v = CallVoice()
        v.permission = .granted
        #expect(reduce(&v, .interruptionBegan) == [])
        #expect(v.paused == nil)
        #expect(reduce(&v, .interruptionEnded(shouldResume: false)) == [])
    }

    @Test func leavingWhilePausedClearsThePause() {
        var v = inCall()
        reduce(&v, .interruptionBegan)
        reduce(&v, .interruptionEnded(shouldResume: false))
        reduce(&v, .ended)
        #expect(v.paused == nil)
        var w = inCall()
        reduce(&w, .interruptionBegan)
        reduce(&w, .meetingOnPhone(false))
        #expect(w.paused == nil)
    }

    // MARK: Routes

    @Test func airPodsInTakeTheCallAndTheMicStartsAfresh() {
        var v = inCall()
        reduce(&v, .heard("half a"))
        #expect(reduce(&v, .routeChanged(headset: "AirPods Pro")) == [.route(.headset), .stopListening(deliver: false), .startListening])
        #expect(v.output == .headset)
        #expect(v.heard == "")
        #expect(v.mic == .open)
        // The same headset reported again (our own route change, a category change): nothing.
        #expect(reduce(&v, .routeChanged(headset: "AirPods Pro")) == [])
    }

    @Test func airPodsOutGoBackToThePhoneAndStopClaudeMidSentence() {
        var v = inCall(mic: .muted)
        reduce(&v, .outputChosen(.receiver))
        reduce(&v, .routeChanged(headset: "AirPods"))
        reduce(&v, .hostSaid("Something private. And more."))
        #expect(reduce(&v, .routeChanged(headset: nil)) == [.stopSpeaking, .route(.receiver)])
        #expect(v.output == .receiver)
        #expect(v.queue.isEmpty)
        #expect(v.mic == .muted)
        // Claude's next reply plays on the earpiece as usual.
        #expect(reduce(&v, .hostSaid("Next.")) == [.speak("Next.")])
    }

    @Test func aHeadsetLeavingWhileTheSpeakerWasChosenChangesNothing() {
        var v = inCall()
        reduce(&v, .routeChanged(headset: "AirPods"))
        #expect(reduce(&v, .outputChosen(.speaker)) == [.route(.speaker), .stopListening(deliver: false), .startListening])
        reduce(&v, .hostSaid("Still talking."))
        #expect(reduce(&v, .routeChanged(headset: nil)) == [])
        #expect(v.speaking)
        #expect(v.output == .speaker)
    }

    @Test func speakerAndEarpieceSwitchWithoutRestartingTheMic() {
        var v = inCall()
        #expect(v.output == .speaker)
        #expect(reduce(&v, .outputChosen(.receiver)) == [.route(.receiver)])
        #expect(v.builtIn == .receiver)
        #expect(reduce(&v, .outputChosen(.receiver)) == [])
        // No headset: it can't be chosen.
        #expect(reduce(&v, .outputChosen(.headset)) == [])
        #expect(reduce(&v, .outputChosen(.speaker)) == [.route(.speaker)])
        // The choice outlasts the meeting.
        reduce(&v, .outputChosen(.receiver))
        reduce(&v, .ended)
        #expect(v.output == .receiver && v.builtIn == .receiver)
    }

    @Test func muteHoldsThroughEveryRouteChange() {
        for mic in [CallVoice.Mic.muted, .open] {
            var v = inCall(mic: mic)
            reduce(&v, .routeChanged(headset: "AirPods"))
            reduce(&v, .outputChosen(.speaker))
            reduce(&v, .outputChosen(.receiver))
            reduce(&v, .outputChosen(.headset))
            reduce(&v, .routeChanged(headset: nil))
            reduce(&v, .interruptionBegan)
            reduce(&v, .interruptionEnded(shouldResume: true))
            #expect(v.mic == mic)
            #expect(v.listening == (mic == .open))
        }
    }

    // MARK: The pill

    @Test func thePillSaysWhoIsTalkingAndWhetherYoureMuted() {
        var m = LiveMeeting(project: "crumb", title: "Crumb and Co", fromPhone: true, startedAt: Date())
        var v = inCall(mic: .muted)
        #expect(CallPill(meeting: m, voice: v) == CallPill(speaker: .nobody, status: .muted, muted: true))
        #expect(CallPill(meeting: m, voice: v).line == "You're muted")

        reduce(&v, .micTapped)
        #expect(CallPill(meeting: m, voice: v) == CallPill(speaker: .nobody, status: .listening, muted: false))
        reduce(&v, .heard("can we"))
        #expect(CallPill(meeting: m, voice: v).speaker == .you)
        #expect(CallPill(meeting: m, voice: v).line == "You're speaking")
        reduce(&v, .finished("Can we?"))

        reduce(&v, .hostSaid("Sure."))
        #expect(CallPill(meeting: m, voice: v).speaker == .claude)
        #expect(CallPill(meeting: m, voice: v).line == "Claude is speaking")
        reduce(&v, .sentenceDone)

        m.presence = .thinking
        #expect(CallPill(meeting: m, voice: v).line == "Claude is thinking")
        m.presence = .idle
        m.stale = true
        #expect(CallPill(meeting: m, voice: v).status == .reconnecting)
        m.stale = false
        m.wrapping = true
        #expect(CallPill(meeting: m, voice: v).line == "Wrapping up")
        m.wrapping = false

        reduce(&v, .interruptionBegan)
        #expect(CallPill(meeting: m, voice: v) == CallPill(speaker: .nobody, status: .paused, muted: true))
        #expect(CallPill(meeting: m, voice: v).line == "Paused for another call")
    }

    @Test func thePillIsSmallEnoughForALiveActivity() throws {
        let data = try JSONEncoder().encode(CallPill(speaker: .claude, status: .reconnecting, muted: true))
        #expect(data.count < 200)
        #expect(try JSONDecoder().decode(CallPill.self, from: data) == CallPill(speaker: .claude, status: .reconnecting, muted: true))
    }
}
