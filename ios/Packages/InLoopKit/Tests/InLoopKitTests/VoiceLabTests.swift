import Foundation
import Testing
@testable import InLoopKit

@Suite("Voice lab (ADR-073)")
struct VoiceLabTests {
    private func defaults() -> UserDefaults {
        let name = "voicelab-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    @Test func linesAreAGreetingANumberAndNameAndAQuestion() {
        let lines = VoiceLab.lines(name: "Jack Smith")
        #expect(lines.count == 3)
        #expect(lines[0] == "Hi Jack, good to see you again.")
        #expect(lines[1].contains("38") && lines[1].contains("Ana"))
        #expect(lines[2].hasSuffix("?"))
        #expect(VoiceLab.lines(name: nil)[0] == "Hi, good to see you again.")
        #expect(VoiceLab.lines(name: "")[0] == "Hi, good to see you again.")
    }

    @Test func choicesAndScoresSurviveARelaunch() {
        let d = defaults()
        var p = VoicePrefs.load(d)
        #expect(p == VoicePrefs())
        p.rate(VoiceLab.option(.mac, "af_heart"), 4)
        p.rate(VoiceLab.option(.iphone, "x"), 9)
        p.usePhoneVoice("com.apple.voice.premium.en-US.Zoe")
        p.firstMs["mac:af_heart"] = 812
        p.save(d)
        let back = VoicePrefs.load(d)
        #expect(back.ratings == ["mac:af_heart": 4])
        #expect(back.phoneVoice == "com.apple.voice.premium.en-US.Zoe")
        #expect(back.phoneAlways)
        #expect(back.firstMs["mac:af_heart"] == 812)
    }

    @Test func aMacVoiceKeepsTheIPhoneVoiceForAwayFromHome() {
        var p = VoicePrefs()
        p.usePhoneVoice("zoe")
        p.useMacVoice()
        #expect(!p.phoneAlways)
        #expect(p.phoneVoice == "zoe")
    }

    @Test func theFixtureMacAnswersWithSilenceAsAWAV() {
        let wav = SpeechAudio.silence(seconds: 0.5)
        #expect(SpeechAudio.isWAV(wav))
        #expect(wav.count == 44 + 12_000 * 2)
    }
}
