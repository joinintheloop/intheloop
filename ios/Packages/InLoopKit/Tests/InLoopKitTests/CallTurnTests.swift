import Foundation
import Testing
@testable import InLoopKit

@Suite("Whose turn it is, and the captions")
struct CallTurnTests {
    /// A meeting on this phone, mic allowed and open.
    func onPhone() -> (LiveMeeting, CallVoice) {
        var v = CallVoice()
        v.permission = .granted
        v.access = .allowed
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .micTapped)
        return (LiveMeeting(), v)
    }

    @Test func listeningThenYouThenThinkingThenClaudeThenListening() {
        var (m, v) = onPhone()
        #expect(CallTurn(meeting: m, voice: v) == .listening)
        reduce(&v, .heard("can the hours"))
        #expect(CallTurn(meeting: m, voice: v) == .you)
        reduce(&v, .finished("Can the hours go first?"))
        // Sent: Claude is thinking until it makes a sound.
        #expect(CallTurn(meeting: m, voice: v) == .thinking)
        m.presence = .thinking
        #expect(CallTurn(meeting: m, voice: v) == .thinking)
        // The words arrive; their sound hasn't yet (the Mac's voice is on its way).
        m.presence = .speaking
        #expect(reduce(&v, .hostSaid("Yes. I'll move them.")) == [.speak("Yes.")])
        #expect(CallTurn(meeting: m, voice: v) == .thinking)
        reduce(&v, .sentenceStarted)
        #expect(CallTurn(meeting: m, voice: v) == .claude)
        reduce(&v, .sentenceDone)
        reduce(&v, .sentenceStarted)
        reduce(&v, .sentenceDone)
        m.presence = .listening
        #expect(CallTurn(meeting: m, voice: v) == .listening)
    }

    @Test func claudesVoiceInTheMicIsNeverYou() {
        var (m, v) = onPhone()
        reduce(&v, .hostSaid("The bakery name is bigger now."))
        reduce(&v, .sentenceStarted)
        // The speaker leaking into the mic: not shown as you, and Claude carries on.
        #expect(reduce(&v, .heard("the bakery")) == [])
        #expect(v.heard.isEmpty)
        #expect(CallTurn(meeting: m, voice: v) == .claude)
        // One word of yours isn't enough to cut in either.
        reduce(&v, .heard("wait"))
        #expect(CallTurn(meeting: m, voice: v) == .claude)
    }

    @Test func bargingInMakesItYourTurn() {
        var (m, v) = onPhone()
        reduce(&v, .hostSaid("The bakery name is bigger now. Shall we look at the menu?"))
        reduce(&v, .sentenceStarted)
        #expect(reduce(&v, .heard("hold on a second")) == [
            .stopSpeaking,
            .cutOff(text: "The bakery name is bigger now. Shall we look at the menu?", said: "The bakery name is bigger now.", unsaid: "Shall we look at the menu?"),
        ])
        #expect(CallTurn(meeting: m, voice: v) == .you)
        #expect(!v.sounding)
    }

    @Test func aTypedLineIsThinkingToo() {
        var (m, v) = onPhone()
        reduce(&v, .typed("Make it green"))
        #expect(CallTurn(meeting: m, voice: v) == .thinking)
        #expect(v.said.last == CallCaption(who: .you, text: "Make it green"))
        // Claude answered on stage, without words: back to listening.
        reduce(&v, .claudeIdle)
        #expect(CallTurn(meeting: m, voice: v) == .listening)
    }

    @Test func aMeetingRunOnTheMacFollowsTheMacsPresence() {
        var v = CallVoice()
        var m = LiveMeeting()
        m.presence = .thinking
        #expect(CallTurn(meeting: m, voice: v) == .thinking)
        m.presence = .speaking
        #expect(CallTurn(meeting: m, voice: v) == .claude)
        v.paused = .interrupted
        #expect(CallTurn(meeting: m, voice: v) == .paused)
    }

    @Test func captionsAreTheLastTwoLinesInStepWithTheVoice() {
        var (_, v) = onPhone()
        reduce(&v, .heard("can the"))
        #expect(callCaptions(v) == [CallCaption(who: .you, text: "can the", final: false)])
        reduce(&v, .heard("can the hours go first"))
        reduce(&v, .finished("Can the hours go first?"))
        // The partial settles into one final line: no duplicate.
        #expect(callCaptions(v) == [CallCaption(who: .you, text: "Can the hours go first?")])
        reduce(&v, .hostSaid("Yes. I'll move them. Anything else?"))
        // Not captioned until it sounds.
        #expect(callCaptions(v).count == 1)
        reduce(&v, .sentenceStarted)
        #expect(callCaptions(v).map(\.text) == ["Can the hours go first?", "Yes."])
        reduce(&v, .sentenceDone)
        reduce(&v, .sentenceStarted)
        // At most two: the oldest goes.
        #expect(callCaptions(v).map(\.text) == ["Yes.", "I'll move them."])
        // A start reported twice for one sentence shows once.
        reduce(&v, .sentenceStarted)
        #expect(callCaptions(v).map(\.text) == ["Yes.", "I'll move them."])
    }

    @Test func aMacRunMeetingsCaptionsComeFromTheMac() {
        var v = CallVoice()
        reduce(&v, .captioned("Here's the menu page."))
        reduce(&v, .captioned("Here's the menu page."))
        #expect(callCaptions(v) == [CallCaption(who: .claude, text: "Here's the menu page.")])
        // Ignored while the phone is the voice (its own sentences caption it).
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .captioned("Something else."))
        #expect(callCaptions(v).count == 1)
    }

    @Test func withClaudesVoiceOffTheReplyIsTheCaption() {
        var (m, v) = onPhone()
        reduce(&v, .speakerTapped)
        reduce(&v, .finished("Is it done?"))
        m.presence = .speaking
        #expect(reduce(&v, .hostSaid("Yes, it's done.")) == [])
        #expect(callCaptions(v).last == CallCaption(who: .claude, text: "Yes, it's done."))
        // Nothing is coming out of the speaker: not "Thinking" while the Mac says it's speaking.
        #expect(CallTurn(meeting: m, voice: v) == .listening)
    }

    /// The Mac prepares its voice with the same boundaries (src/phone/voice.ts `phoneSentences`,
    /// test/phone-voice.test.ts has the same cases).
    @Test func sentencesSplitWhereTheMacPreparesThem() {
        #expect(speechSentences("Use the label \"Menu.\" Then keep the hours below it.") == ["Use the label \"Menu.\" Then keep the hours below it."])
        #expect(speechSentences("Got it.  Next?\nThe menu, e.g. bread… Done!") == ["Got it.", "Next?", "The menu, e.g.", "bread…", "Done!"])
    }

    @Test func backInAMeetingUnderWayShowsClaudesLastWords() {
        var (_, v) = onPhone()
        #expect(reduce(&v, .caughtUp("Here's the menu page.")) == [])
        #expect(callCaptions(v) == [CallCaption(who: .claude, text: "Here's the menu page.")])
        // Only to fill an empty caption: live lines aren't replaced by the backlog.
        reduce(&v, .caughtUp("Older words."))
        #expect(callCaptions(v).count == 1)
    }

    /// The owner, 2026-11-02: "start was clunky and slow". Until anything is said, the call shows
    /// Claude opening the meeting; on this phone's voice, until Claude's first words sound.
    @Test func theMeetingIsOpeningUntilClaudesFirstWordsSound() {
        var (m, v) = onPhone()
        #expect(callOpening(m, v))
        m.presence = .speaking
        // The first reply is in; its sound is on its way from the Mac.
        m.add(.claude, "Welcome back. Three things changed.")
        reduce(&v, .hostSaid("Welcome back. Three things changed."))
        #expect(callOpening(m, v))
        reduce(&v, .sentenceStarted)
        #expect(!callOpening(m, v))
        // Once Claude has spoken it never opens again, even when the captions have moved on.
        reduce(&v, .sentenceDone)
        reduce(&v, .sentenceStarted)
        reduce(&v, .sentenceDone)
        reduce(&v, .typed("One"))
        reduce(&v, .typed("Two"))
        #expect(!callOpening(m, v))
    }

    @Test func youTalkingOrTypingFirstEndsTheOpening() {
        var (m, v) = onPhone()
        reduce(&v, .heard("hello are"))
        #expect(!callOpening(m, v))
        (m, v) = onPhone()
        reduce(&v, .typed("Hello?"))
        #expect(!callOpening(m, v))
    }

    @Test func aMeetingOnTheMacOpensUntilItsVoiceIsHeard() {
        var m = LiveMeeting()
        var v = CallVoice()
        #expect(callOpening(m, v))
        m.presence = .speaking
        #expect(!callOpening(m, v))
        m.presence = .listening
        m.add(.claude, "Morning!")
        #expect(!callOpening(m, v))
        // Joined part way through: the catch-up captions Claude's last words.
        m = LiveMeeting()
        reduce(&v, .caughtUp("Here's the menu page."))
        #expect(!callOpening(m, v))
    }

    @Test func aWrappedUpOrPausedMeetingIsNotOpening() {
        var (m, v) = onPhone()
        m.wrapping = true
        #expect(!callOpening(m, v))
        m.wrapping = false
        reduce(&v, .appLeft(at: Date()))
        #expect(!callOpening(m, v))
    }

    /// Next cuts Claude off; the next part's words are said (the review walk, 2026-11-02, saw
    /// "Thinking" stay up after a Next in the fixture meeting).
    @Test func afterACutTheNextReplyIsSaid() {
        var (m, v) = onPhone()
        reduce(&v, .hostSaid("Here's the preorder button. Green it is."))
        reduce(&v, .sentenceStarted)
        reduce(&v, .interrupt)
        m.presence = .speaking
        #expect(reduce(&v, .hostSaid("Your hours now fit on a phone.")) == [.speak("Your hours now fit on a phone.")])
        reduce(&v, .sentenceStarted)
        #expect(CallTurn(meeting: m, voice: v) == .claude)
        #expect(callCaptions(v).last?.text == "Your hours now fit on a phone.")
    }

    @Test func leavingClearsTheCaptions() {
        var (_, v) = onPhone()
        reduce(&v, .typed("Bye"))
        reduce(&v, .ended)
        #expect(callCaptions(v).isEmpty)
        #expect(!v.waitingForClaude)
    }
}
