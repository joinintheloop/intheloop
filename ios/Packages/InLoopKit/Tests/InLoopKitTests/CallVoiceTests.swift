import Foundation
import Testing
@testable import InLoopKit

@Suite("The call's voice")
struct CallVoiceTests {
    /// Permission given, the meeting on the phone, the speaker on.
    func ready() -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        v.phoneSpeaks = true
        return v
    }

    @Test func theBridgeLineIsSaidWhileClaudeWritesAndClaudeFollowsIt() {
        // ADR-088: the owner's first turn on the phone was 16.7 s of silence.
        var v = ready()
        // Not while nobody is waiting for Claude.
        #expect(reduce(&v, .bridgeSaid("One moment.")) == [])
        reduce(&v, .typed("Can you hear me?"))
        #expect(v.waitingForClaude)
        #expect(reduce(&v, .bridgeSaid("One moment.")) == [.speakBridge("One moment.")])
        #expect(v.bridging)
        // Its own words coming back through the mic aren't the person.
        #expect(!isRealSpeech("one moment", over: v))
        // Claude's reply waits for it, then follows.
        #expect(reduce(&v, .hostSaid("Yes, I can. Where were we?")) == [])
        #expect(reduce(&v, .sentenceDone) == [.speak("Yes, I can.")])
        #expect(!v.bridging)
        // A second line while Claude talks: never.
        #expect(reduce(&v, .bridgeSaid("Still with you.")) == [])
    }

    @Test func theFirstTapExplainsBeforeIOSAsksThenUnmutes() {
        var v = CallVoice()
        #expect(reduce(&v, .micTapped) == [.explain])
        #expect(v.permission == .explaining)
        #expect(v.mic == .muted)
        #expect(reduce(&v, .explained(accepted: true)) == [.requestPermission])
        #expect(reduce(&v, .permission(granted: true)) == [.startListening])
        #expect(v.mic == .open)
        #expect(v.listening)
    }

    @Test func notNowAsksNothingAndADenialStaysMutedWithAWayOut() {
        var v = CallVoice()
        reduce(&v, .micTapped)
        #expect(reduce(&v, .explained(accepted: false)) == [])
        #expect(v.permission == .unknown)

        reduce(&v, .holdBegan)
        reduce(&v, .explained(accepted: true))
        #expect(reduce(&v, .permission(granted: false)) == [])
        #expect(v.mic == .muted)
        #expect(!v.listening)
        #expect(v.micOff)
        // Trying again doesn't explain again (iOS won't ask twice): it opens the Settings guide.
        #expect(!v.guide)
        #expect(reduce(&v, .micTapped) == [])
        #expect(v.guide)
    }

    @Test func comingBackFromSettingsWithTheMicOnUnmutesAndSaysSo() {
        var v = CallVoice()
        v.phoneSpeaks = true
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        #expect(v.permission == .denied)
        reduce(&v, .micTapped)
        #expect(v.guide)
        // Back from Settings with only the mic still off: the guide stays.
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        #expect(v.guide)
        #expect(v.access.next == .settings([.microphone]))
        // Turned on: the guide closes, you're unmuted and listening, and told so once.
        #expect(reduce(&v, .access(.allowed)) == [.startListening])
        #expect(!v.guide)
        #expect(v.backOn)
        #expect(v.mic == .open)
        #expect(v.listening)
        reduce(&v, .backOnSeen)
        #expect(!v.backOn)
    }

    @Test func allowedAgainWithoutTryingToTalkDoesntUnmute() {
        var v = CallVoice()
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .denied)))
        #expect(reduce(&v, .access(.allowed)) == [])
        #expect(v.permission == .granted)
        #expect(v.mic == .muted)
        #expect(!v.backOn)
    }

    @Test func aMeetingThatWrapsUpWhileYouAreInSettingsDoesntReopenTheMic() {
        var v = CallVoice()
        v.phoneSpeaks = true
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        reduce(&v, .micTapped)
        #expect(v.guide)
        reduce(&v, .wrapUp)
        #expect(!v.guide)
        #expect(reduce(&v, .access(.allowed)) == [])
        #expect(v.mic == .muted)
        #expect(!v.backOn)
    }

    @Test func closingTheGuideForgetsTheTap() {
        var v = CallVoice()
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        reduce(&v, .micTapped)
        reduce(&v, .guideClosed)
        #expect(!v.guide)
        // Turned on later from Settings by itself: the mic stays as the person left it.
        #expect(reduce(&v, .access(.allowed)) == [])
        #expect(v.mic == .muted)
    }

    @Test func aRestrictionOpensTheGuideToo() {
        var v = CallVoice()
        reduce(&v, .access(CallReadiness(microphone: .allowed, speech: .restricted)))
        #expect(v.permission == .restricted)
        reduce(&v, .holdBegan)
        #expect(v.guide)
        #expect(!v.holding)
        #expect(v.access.next == .restricted([.speech]))
    }

    @Test func turnedOffInSettingsDuringACallMutes() {
        var v = ready()
        reduce(&v, .micTapped)
        #expect(v.listening)
        #expect(reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed))) == [.stopListening(deliver: false)])
        #expect(v.mic == .muted)
        #expect(v.micOff)
    }

    @Test func notAskedYetLeavesTheExplainerAlone() {
        var v = CallVoice()
        reduce(&v, .micTapped)
        reduce(&v, .access(CallReadiness()))
        #expect(v.permission == .explaining)
    }

    @Test func aHoldThatAskedForPermissionDoesntStartListeningByItself() {
        var v = CallVoice()
        #expect(reduce(&v, .holdBegan) == [.explain])
        reduce(&v, .explained(accepted: true))
        #expect(reduce(&v, .permission(granted: true)) == [])
        #expect(!v.listening)
    }

    @Test func muteAndUnmuteLikeACall() {
        var v = ready()
        #expect(reduce(&v, .micTapped) == [.startListening])
        reduce(&v, .heard("can the"))
        #expect(v.heard == "can the")
        // Muting mid-sentence throws the sentence away, as a call would.
        #expect(reduce(&v, .micTapped) == [.stopListening(deliver: false)])
        #expect(v.mic == .muted)
        #expect(v.heard == "")
        #expect(reduce(&v, .heard("late words")) == [])
        #expect(v.heard == "")
    }

    @Test func pushToTalkSendsWhatWasSaidWhenLetGo() {
        var v = ready()
        #expect(reduce(&v, .holdBegan) == [.startListening])
        #expect(v.listening)
        reduce(&v, .heard("make the button"))
        #expect(reduce(&v, .holdEnded) == [.stopListening(deliver: true)])
        #expect(!v.listening)
        #expect(reduce(&v, .finished("Make the button green.")) == [.send("Make the button green.")])
        #expect(v.heard == "")
        // Nothing said: nothing sent.
        reduce(&v, .holdBegan)
        reduce(&v, .holdEnded)
        #expect(reduce(&v, .finished("  ")) == [])
    }

    @Test func anOpenMicSendsEachUtteranceAndKeepsListening() {
        var v = ready()
        reduce(&v, .micTapped)
        #expect(reduce(&v, .finished("Yes, much better.")) == [.send("Yes, much better."), .startListening])
        // Holding while unmuted changes nothing; letting go doesn't stop the open mic.
        #expect(reduce(&v, .holdBegan) == [])
        #expect(reduce(&v, .holdEnded) == [])
        #expect(v.listening)
    }

    @Test func claudeSpeaksSentenceBySentenceOnlyWhenTheMeetingIsOnThePhone() {
        var v = ready()
        let reply = "The bakery name is first now. It scales down on phones, too! Does that feel right?"
        #expect(reduce(&v, .hostSaid(reply)) == [.speak("The bakery name is first now.")])
        #expect(v.queue == ["It scales down on phones, too!", "Does that feel right?"])
        // A second reply waits its turn.
        #expect(reduce(&v, .hostSaid("One more thing.")) == [])
        #expect(reduce(&v, .sentenceDone) == [.speak("It scales down on phones, too!")])
        #expect(reduce(&v, .sentenceDone) == [.speak("Does that feel right?")])
        #expect(reduce(&v, .sentenceDone) == [.speak("One more thing.")])
        #expect(reduce(&v, .sentenceDone) == [])
        #expect(!v.speaking)

        // Following a meeting the Mac speaks: the phone stays quiet.
        var mac = ready()
        mac.phoneSpeaks = false
        #expect(reduce(&mac, .hostSaid(reply)) == [])
    }

    @Test func theSpeakerToggleSilencesClaudeAndDropsWhatsQueued() {
        var v = ready()
        reduce(&v, .hostSaid("One. Two. Three."))
        #expect(reduce(&v, .speakerTapped) == [.stopSpeaking])
        #expect(v.queue.isEmpty && !v.speaking)
        #expect(reduce(&v, .hostSaid("Four.")) == [])
        #expect(reduce(&v, .speakerTapped) == [])
        #expect(reduce(&v, .hostSaid("Five.")) == [.speak("Five.")])
    }

    @Test func aCutMarksEveryReplyItReachedAndTheCaptionItCutInto() {
        var v = ready()
        reduce(&v, .hostSaid("One. Two. Three."))
        reduce(&v, .sentenceStarted)
        reduce(&v, .sentenceDone)
        reduce(&v, .sentenceStarted)
        // A second reply queued behind the first never started.
        reduce(&v, .hostSaid("Four."))
        #expect(reduce(&v, .interrupt) == [
            .stopSpeaking,
            .cutOff(text: "One. Two. Three.", said: "One. Two.", unsaid: "Three."),
            .cutOff(text: "Four.", said: "", unsaid: "Four."),
        ])
        #expect(v.said.last == CallCaption(who: .claude, text: "Two.", cut: true))
        #expect(v.voicing.isEmpty)
        // Said to the end: nothing to mark.
        reduce(&v, .hostSaid("Five."))
        reduce(&v, .sentenceDone)
        #expect(reduce(&v, .interrupt) == [])
        // The speaker turned off isn't a cut: the reply is read, not interrupted.
        reduce(&v, .hostSaid("Six. Seven."))
        #expect(reduce(&v, .speakerTapped) == [.stopSpeaking])
    }

    @Test func aCutOnTheMacMarksTheCaptionOfAMeetingTheMacVoices() {
        var v = ready()
        v.phoneSpeaks = false
        reduce(&v, .captioned("Three meals to try this week."))
        #expect(reduce(&v, .cutOnMac) == [])
        #expect(v.said.last == CallCaption(who: .claude, text: "Three meals to try this week.", cut: true))
    }

    @Test func tappingTheOrbInterruptsButLeavesTheSpeakerOn() {
        var v = ready()
        reduce(&v, .hostSaid("One. Two."))
        // Cut off: the chat marks what was said, and the Mac hears where (ADR-079).
        #expect(reduce(&v, .interrupt) == [.stopSpeaking, .cutOff(text: "One. Two.", said: "One.", unsaid: "Two.")])
        #expect(v.said.last?.cut != false)
        #expect(v.speaker && !v.speaking && v.queue.isEmpty)
        #expect(reduce(&v, .hostSaid("Three.")) == [.speak("Three.")])
    }

    @Test func holdingTheMicBargesInAtOnce() {
        var v = ready()
        reduce(&v, .hostSaid("Here is a long explanation. With a second sentence."))
        #expect(reduce(&v, .holdBegan) == [
            .stopSpeaking,
            .cutOff(text: "Here is a long explanation. With a second sentence.", said: "Here is a long explanation.", unsaid: "With a second sentence."),
            .startListening,
        ])
        #expect(!v.speaking)
        #expect(v.queue.isEmpty)
    }

    @Test func anOpenMicBargesInOnRealWordsButNotOnClaudesOwnVoice() {
        var v = ready()
        reduce(&v, .micTapped)
        reduce(&v, .hostSaid("The preorder button is green now. It matches the logo."))
        // The speaker leaking into the mic: Claude's own words don't interrupt it.
        #expect(reduce(&v, .heard("the preorder button")) == [])
        #expect(v.speaking)
        // A cough, or one word, doesn't either.
        #expect(reduce(&v, .heard("um")) == [])
        #expect(v.speaking)
        // Real words do.
        #expect(reduce(&v, .heard("wait can we")) == [
            .stopSpeaking,
            .cutOff(text: "The preorder button is green now. It matches the logo.", said: "The preorder button is green now.", unsaid: "It matches the logo."),
        ])
        #expect(!v.speaking)
        #expect(v.queue.isEmpty)
        #expect(reduce(&v, .finished("Wait, can we keep it pine?")) == [.send("Wait, can we keep it pine?"), .startListening])
    }

    @Test func anEchoThatFinishesIsNotSentAsTheirs() {
        var v = ready()
        reduce(&v, .micTapped)
        reduce(&v, .hostSaid("Your hours now fit on a phone."))
        #expect(reduce(&v, .finished("your hours now fit on a phone")) == [.startListening])
        #expect(v.speaking)
    }

    @Test func aCorrectionThatSoundsLikeClaudeIsStillSent() {
        // Held to talk: deliberate, so never an echo, even mid-sentence.
        var v = ready()
        reduce(&v, .hostSaid("The button should be green."))
        reduce(&v, .holdBegan)
        reduce(&v, .holdEnded)
        #expect(reduce(&v, .finished("The button should be blue")) == [.send("The button should be blue")])

        // An open mic once Claude has been quiet a moment: the echo window is over.
        var o = ready()
        reduce(&o, .micTapped)
        reduce(&o, .hostSaid("The button should be green."))
        reduce(&o, .sentenceDone)
        #expect(reduce(&o, .finished("the button should be green")) == [.startListening])
        reduce(&o, .echoSettled)
        #expect(reduce(&o, .finished("The button should be blue")) == [.send("The button should be blue"), .startListening])
    }

    @Test func aRecognizerThatKeepsFailingMutesWithALine() {
        var v = ready()
        reduce(&v, .micTapped)
        #expect(reduce(&v, .recognizerFailed) == [.startListening])
        #expect(reduce(&v, .recognizerFailed) == [.startListening])
        #expect(reduce(&v, .recognizerFailed) == [.stopListening(deliver: false)])
        #expect(v.mic == .muted)
        #expect(v.problem != nil)
        // Trying again clears it.
        #expect(reduce(&v, .micTapped) == [.startListening])
        #expect(v.problem == nil)
    }

    @Test func leavingWhileHeldWordsAreOnTheirWayDropsThem() {
        var v = ready()
        reduce(&v, .holdBegan)
        #expect(reduce(&v, .holdEnded) == [.stopListening(deliver: true)])
        // Left before the recognizer handed the words over: they're cancelled, not sent.
        #expect(reduce(&v, .ended) == [.stopListening(deliver: false)])
    }

    @Test func leavingTurnsEverythingOff() {
        var v = ready()
        reduce(&v, .micTapped)
        reduce(&v, .hostSaid("Bye now. See you Thursday."))
        #expect(reduce(&v, .ended) == [.stopListening(deliver: false), .stopSpeaking])
        #expect(!v.listening && !v.speaking && v.mic == .muted)
    }

    @Test func wrappingUpClosesTheMicButLetsClaudeSayGoodbye() {
        var v = ready()
        reduce(&v, .micTapped)
        reduce(&v, .hostSaid("Thanks. See you Thursday."))
        #expect(reduce(&v, .wrapUp) == [.stopListening(deliver: false)])
        #expect(v.speaking)
        #expect(reduce(&v, .sentenceDone) == [.speak("See you Thursday.")])
    }

    @Test func theMeetingMovingToTheMacStopsThePhonesVoice() {
        var v = ready()
        reduce(&v, .hostSaid("One. Two."))
        #expect(reduce(&v, .meetingOnPhone(false)) == [.stopSpeaking])
        #expect(reduce(&v, .hostSaid("Three.")) == [])
    }

    @Test func sentencesSplitWhereTheMacSplitsThem() {
        #expect(speechSentences("Hi there. How are you?  Fine!\nNew line… ok") == ["Hi there.", "How are you?", "Fine!", "New line…", "ok"])
        #expect(speechSentences("Version 2.5 is out.") == ["Version 2.5 is out."])
        #expect(speechSentences("   ") == [])
    }
}

@Suite("The stage picture")
struct StagePictureTests {
    func batch(_ events: [JSONValue], seq: Int) -> PhoneEnvelope {
        PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: seq, boot: "b", events: events.map(PhoneEvent.init))))
    }

    let site: JSONValue = ["type": "stage", "item": ["kind": "site", "page": "index.html", "selector": ".brand"]]
    let picture: JSONValue = [
        "type": "stage-image", "key": "abc123", "page": "index.html",
        "parts": [["name": "page", "width": 390, "height": 1260, "scale": 2, "target": ["x": 20, "y": 40, "w": 200, "h": 48]]],
    ]

    @Test func decodesWithTheTargetBox() throws {
        guard case let .stageImage(img) = PhoneEvent(picture).kind else { Issue.record("not a stage image"); return }
        #expect(img.key == "abc123")
        let part = try #require(img.parts.first)
        #expect(part.width == 390 && part.height == 1260 && part.scale == 2)
        #expect(part.target == Box(x: 20, y: 40, w: 200, h: 48))
        // Without a key it's not one the phone can fetch.
        #expect(PhoneEvent(["type": "stage-image", "parts": []]).kind == .other("stage-image"))
    }

    @Test func aPageKeepsTheOldPictureUntilItsOwnArrivesAndASlideDropsIt() throws {
        var s = AppState()
        reduce(&s, .received(batch([site], seq: 1), at: .now))
        #expect(s.meeting?.stagePicturePending == true)
        reduce(&s, .received(batch([picture], seq: 2), at: .now))
        #expect(s.meeting?.stagePicture?.key == "abc123")
        #expect(s.meeting?.stagePicturePending == false)

        // Another page: the old picture stays up while the new one is made.
        reduce(&s, .received(batch([["type": "stage", "item": ["kind": "before_after", "page": "index.html", "before": "x"]]], seq: 3), at: .now))
        #expect(s.meeting?.stagePicture?.key == "abc123")
        #expect(s.meeting?.stagePicturePending == true)

        // A decision is a sheet over the work: its empty picture leaves the work's alone.
        reduce(&s, .received(batch([
            ["type": "stage", "item": ["kind": "decision", "question": "A or B?", "options": [["id": "A", "label": "a"], ["id": "B", "label": "b"]]]],
            ["type": "stage-image", "key": "dec", "parts": []],
        ], seq: 4), at: .now))
        #expect(s.meeting?.stagePicture?.key == "abc123")

        // A slide is drawn on the phone: no picture.
        reduce(&s, .received(batch([["type": "stage", "item": ["kind": "slide", "title": "Next", "bullets": []]]], seq: 5), at: .now))
        #expect(s.meeting?.stagePicture == nil)
        #expect(s.meeting?.stagePicturePending == false)
    }
}

@Suite("The fixture Mac's stage")
struct FixtureStageTests {
    @Test func servesThePictureAndPointsAtTheElementUnderATap() async throws {
        let mac = FixtureTransport(directory: fixtures)
        let jpeg = try await mac.stageImage(key: "ecb6f82eebc6dcce", part: "page")
        #expect(jpeg.prefix(2) == Data([0xFF, 0xD8]))
        #expect(jpeg.count <= 200_000)

        // A tap on the green button: the smallest element there, as a pinned anchor.
        let r = try await mac.call(.call(PhoneMethod.stagePoint, ["ecb6f82eebc6dcce", "page", 190, 296]))
        #expect(r.ok)
        let anchor = try #require(r.result?["anchor"]?.string)
        let parsed = try Wire.decoder.decode(JSONValue.self, from: Data(anchor.utf8))
        #expect(parsed["selector"]?.string == "main > button.preorder")
        #expect(parsed["pinned"]?.bool == true)
        #expect(r.result?["text"]?.string == "Preorder for Saturday")
        #expect(r.result?["box"]?["y"]?.number == 271)

        let nothing = try await mac.call(.call(PhoneMethod.stagePoint, ["ecb6f82eebc6dcce", "page", 2, 1080]))
        #expect(!nothing.ok)
        let stale = try await mac.call(.call(PhoneMethod.stagePoint, ["gone", "page", 190, 296]))
        #expect(stale.error?.message == "That picture of the stage is out of date.")
    }

    @Test func theDemoMeetingsPagesComeWithPictures() async throws {
        let mac = FixtureTransport(directory: fixtures, options: .init(replay: .jump(to: "hours")))
        var s = AppState()
        for try await env in mac.events() {
            reduce(&s, .received(env, at: .now))
            if s.meeting?.stagePicture?.key == "0f1e2d3c4b5a6978" { break }
        }
        let part = try #require(s.meeting?.stagePicture?.parts.first)
        #expect(part.target == Box(x: 20, y: 410, w: 350, h: 145))
        _ = try await mac.stageImage(key: "0f1e2d3c4b5a6978", part: "page")
    }
}
