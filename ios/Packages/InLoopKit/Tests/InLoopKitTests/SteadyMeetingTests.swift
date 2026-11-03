import Foundation
import Testing
@testable import InLoopKit

/// ADR-082: what the owner hit in a meeting on his iPhone (Nov 1).
@Suite("A steady meeting on the phone")
struct SteadyMeetingTests {
    func pick(_ mv: inout MeetingVoice, _ mac: Bool, _ always: Bool) -> MeetingVoice.Source {
        mv.next(macAvailable: mac, phoneAlways: always)
    }

    func miss(_ mv: inout MeetingVoice) -> Bool { mv.missed() }

    func onPhone() -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        v.access = .allowed
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .micTapped)
        return v
    }

    // MARK: The caption holds still

    @Test func yourWordsAreOneRowFromFirstWordToSent() {
        var v = onPhone()
        reduce(&v, .hostSaid("What do you like the look of?"))
        reduce(&v, .sentenceStarted)
        reduce(&v, .sentenceDone)
        let claude = callCaptions(v).last!.id
        var ids: Set<Int> = []
        for partial in ["Can", "Can the", "Can the hours", "Can the hours go first"] {
            reduce(&v, .heard(partial))
            let live = callCaptions(v).last!
            #expect(live.who == .you && live.text == partial)
            ids.insert(live.id)
        }
        reduce(&v, .finished("Can the hours go first?"))
        ids.insert(callCaptions(v).last!.id)
        // The same row all along, and not Claude's.
        #expect(ids.count == 1)
        #expect(!ids.contains(claude))
        // Claude's line above it kept its own row.
        #expect(callCaptions(v).first!.id == claude)
    }

    @Test func aPartialThatDropsAWordForAMomentDoesntShrinkTheLine() {
        #expect(steadyHeard(shown: "can the hours go", partial: "can the hours") == "can the hours go")
        #expect(steadyHeard(shown: "can the hours go", partial: "can the hou") == "can the hours go")
        // More words, or a corrected earlier word, show as they are.
        #expect(steadyHeard(shown: "can the hours", partial: "can the hours go") == "can the hours go")
        #expect(steadyHeard(shown: "can the ours go", partial: "can the hours") == "can the hours")
        #expect(steadyHeard(shown: "", partial: "can") == "can")
        var v = onPhone()
        reduce(&v, .heard("can the hours go"))
        reduce(&v, .heard("can the hours"))
        #expect(v.heard == "can the hours go")
        reduce(&v, .heard("can the hours go first"))
        #expect(v.heard == "can the hours go first")
    }

    // MARK: Claude's own voice isn't you

    /// "The goals card is up" came back through the loudspeaker as his line after Next cut
    /// Claude off: the echo memory was gone 1.5 s later, before the recognizer's final arrived.
    @Test func echoAfterClaudeIsCutOffIsStillEcho() {
        var v = onPhone()
        reduce(&v, .hostSaid("The goals card is up. How will you know it's done?"))
        reduce(&v, .sentenceStarted)
        // The loudspeaker in the mic, while Claude speaks: ignored, but the recognizer is on it.
        #expect(reduce(&v, .heard("The goals card")) == [])
        // Next: Claude stops; a moment later the echo window would have closed.
        reduce(&v, .interrupt)
        reduce(&v, .echoSettled)
        #expect(!v.recent.isEmpty)
        // Its final, late: not a line from the person.
        let effects = reduce(&v, .finished("The goals card is up"))
        #expect(!effects.contains(.send("The goals card is up")))
        #expect(v.said.allSatisfy { $0.who == .claude })
        // Then the memory goes, and the person's own words are theirs.
        #expect(v.recent.isEmpty)
        #expect(reduce(&v, .finished("Let's do the look next")).contains(.send("Let's do the look next")))
    }

    @Test func claudesLastWordsArrivingAfterItStoppedArentShownAsYou() {
        var v = onPhone()
        reduce(&v, .hostSaid("The look card is up."))
        reduce(&v, .sentenceStarted)
        reduce(&v, .sentenceDone)
        // Quiet now, but the echo memory is still there: a partial of its words isn't you.
        #expect(reduce(&v, .heard("the look card is")) == [])
        #expect(v.heard.isEmpty)
        reduce(&v, .echoSettled)
        #expect(!reduce(&v, .finished("The look card is up")).contains(.send("The look card is up")))
    }

    @Test func echoMatchesLooselyButYourOwnWordsGetThrough() {
        #expect(isEcho("The goals cards is up", of: ["The goals card is up."]))
        #expect(isEcho("its the details card", of: ["It's the details card now."]))
        #expect(!isEcho("Can we go back to goals please", of: ["The goals card is up."]))
        #expect(!isEcho("Yes", of: []))
    }

    @Test func aHeldMicIsAlwaysYou() {
        var v = onPhone()
        reduce(&v, .hostSaid("The goals card is up."))
        reduce(&v, .sentenceStarted)
        reduce(&v, .holdBegan)
        reduce(&v, .heard("the goals card is up"))
        reduce(&v, .holdEnded)
        #expect(reduce(&v, .finished("The goals card is up")).contains(.send("The goals card is up")))
    }

    @Test func aFailedRecognizerDoesntKeepTheEchoMemoryForever() {
        var v = onPhone()
        reduce(&v, .hostSaid("The goals card is up."))
        reduce(&v, .sentenceStarted)
        reduce(&v, .heard("the goals card"))
        reduce(&v, .sentenceDone)
        reduce(&v, .echoSettled)
        #expect(!v.recent.isEmpty)
        reduce(&v, .recognizerFailed)
        #expect(v.recent.isEmpty)
    }

    // MARK: One voice for the meeting

    @Test func theMacsVoiceStaysAndAMissSwitchesOnceForGood() {
        var mv = MeetingVoice()
        #expect(pick(&mv, true, false) == .mac)
        #expect(pick(&mv, true, false) == .mac)
        // A sentence the Mac's voice never delivered: the phone's from now on, noted once.
        #expect(miss(&mv))
        #expect(mv.switched)
        #expect(pick(&mv, true, false) == .phone)
        #expect(!miss(&mv))
        // Never back to the Mac's in the same meeting, however available it is.
        for _ in 0..<5 { #expect(pick(&mv, true, false) == .phone) }
        // The next meeting chooses again.
        mv.reset()
        #expect(pick(&mv, true, false) == .mac)
    }

    @Test func aMeetingWithoutTheMacsVoiceUsesThePhonesThroughout() {
        var mv = MeetingVoice()
        #expect(pick(&mv, false, false) == .phone)
        // The Mac's voice turning up later doesn't change voices mid-meeting.
        #expect(pick(&mv, true, false) == .phone)
        #expect(!mv.switched)
        var lab = MeetingVoice()
        #expect(pick(&lab, true, true) == .phone)
        #expect(!miss(&lab))
    }

    @Test func theMacsVoiceGetsLongerThanBefore() {
        // It was 3.5 s for a reply's first sentence; a long sentence missed it and the reply was
        // read in the iPhone's voice.
        #expect(MeetingVoice.wait(firstOfReply: true) >= .seconds(8))
        #expect(MeetingVoice.wait(firstOfReply: false) >= .seconds(12))
        #expect(MeetingVoice.retries >= 1)
    }

    @Test func anEmptyAnswerIsAskedAgainAfterAPauseWithinTheWait() {
        // The owner's phone (Nov 2): "no sentence after 0.013700417 seconds; asking again". The
        // request made ahead had already come back empty; the one retry went at once.
        let limit = MeetingVoice.wait(firstOfReply: false)
        let first = MeetingVoice.retryAfterEmpty(elapsed: .milliseconds(14), tries: 0, limit: limit)
        #expect(first == MeetingVoice.retryPause)
        #expect(MeetingVoice.retryAfterEmpty(elapsed: .seconds(2), tries: 1, limit: limit) != nil)
        // Out of tries, or of time: the iPhone's voice takes over.
        #expect(MeetingVoice.retryAfterEmpty(elapsed: .seconds(1), tries: MeetingVoice.retries, limit: limit) == nil)
        #expect(MeetingVoice.retryAfterEmpty(elapsed: limit - .milliseconds(400), tries: 0, limit: limit) == nil)
        #expect(MeetingVoice.ms(.milliseconds(14)) == "14 ms")
        #expect(MeetingVoice.ms(.seconds(3) + .milliseconds(355)) == "3355 ms")
    }

    // MARK: The Mac's voice on the call's line

    @Test func readsTheMacsWAVForTheLine() {
        let wav = SpeechAudio.silence(seconds: 0.5)
        let pcm = SpeechAudio.samples(wav)
        #expect(pcm?.rate == 24_000)
        #expect(pcm?.samples.count == 12_000)
        #expect(SpeechAudio.samples(Data("not audio".utf8)) == nil)
    }

    // MARK: The agenda

    @Test func theAgendaKnowsWhatWasCovered() {
        var state = AppState()
        reduce(&state, .startingMeeting(project: "p", title: "P", at: Date()))
        let batch: (Int, [JSONValue]) -> PhoneEnvelope = { seq, events in
            PhoneEnvelope(id: "e\(seq)", ts: 0, from: .mac,
                          body: .events(EventBatch(seq: seq, boot: "b", events: events.map(PhoneEvent.init))))
        }
        reduce(&state, .received(batch(1, [["type": "stage", "item": ["kind": "text", "body": "x"], "segment": "goals"]]), at: Date()))
        reduce(&state, .received(batch(2, [["type": "stage", "item": ["kind": "text", "body": "y"], "segment": "look"]]), at: Date()))
        reduce(&state, .received(batch(3, [["type": "segment", "segment": "details"]]), at: Date()))
        #expect(state.meeting?.segment == "details")
        #expect(state.meeting?.seen == ["goals", "look", "details"])
    }
}
