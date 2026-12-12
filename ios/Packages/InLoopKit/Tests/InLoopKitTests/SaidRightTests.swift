import Foundation
import Testing
@testable import InLoopKit

/// The phone's own voice says a corrected word as the Mac's does (ADR-111, B22): the same cases
/// as `test/say-as.test.ts`, so the two swaps can't drift apart.
@Suite("Words said the corrected way")
struct SaidRightTests {
    let list = [SayAs(word: "Julianne", like: "Julian"), SayAs(word: "Kroger", like: "KROH-ger")]

    @Test func wholeWordsAnyCapitalsThePossessiveKept() {
        #expect(SaidRight.apply("Julianne and JULIANNE went to Kroger.", list) == "Julian and Julian went to KROH-ger.")
        #expect(SaidRight.apply("It's Julianne's list, from Kroger’s site.", list) == "It's Julian's list, from KROH-ger’s site.")
        // Not inside another word.
        #expect(SaidRight.apply("Juliannes and Krogering", list) == "Juliannes and Krogering")
        #expect(SaidRight.apply("Nothing to change.", list) == "Nothing to change.")
        #expect(SaidRight.apply("Kroger", []) == "Kroger")
    }

    @Test func aLongerPhraseWinsAndOddCharactersAreLiteral() {
        let list = [
            SayAs(word: "Harvard", like: "HAR-vud"),
            SayAs(word: "Harvard Market", like: "Harvard Mar-KAY"),
        ]
        #expect(SaidRight.apply("QFC Harvard Market, near Harvard.", list) == "QFC Harvard Mar-KAY, near HAR-vud.")
        #expect(SaidRight.apply("a.b", [SayAs(word: "a.b", like: "ay bee")]) == "ay bee")
        #expect(SaidRight.apply("axb", [SayAs(word: "a.b", like: "ay bee")]) == "axb")
    }

    @Test func eitherApostropheMatches() {
        let list = [SayAs(word: "O'Rourke", like: "oh-RORK")]
        #expect(SaidRight.apply("Ask O’Rourke today.", list) == "Ask oh-RORK today.")
    }

    @Test func theMeetingsEventsCarryTheListAndItOutlivesTheMeeting() {
        var s = AppState()
        let events: [JSONValue] = [
            ["type": "says", "says": [["word": "Kroger", "like": "KROH-ger"], ["word": 3]]],
            ["type": "host", "text": "Kroger closes at nine."],
            ["type": "meeting-ended"],
        ]
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: events.map(PhoneEvent.init)))), at: .now))
        #expect(s.says == [SayAs(word: "Kroger", like: "KROH-ger")])
        // An empty list is a list: every correction removed.
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 2, boot: "b", events: [PhoneEvent(["type": "says", "says": []])]))), at: .now))
        #expect(s.says == [])
    }

    @Test func claudesRespelledWordsComingBackAreStillAnEcho() {
        var v = CallVoice()
        v.permission = .granted
        v.phoneSpeaks = true
        v.sayAs = [SayAs(word: "Kroger", like: "KROH-ger")]
        reduce(&v, .hostSaid("Kroger closes at nine."))
        // "KROH-ger" heard back as "crow ger": with the respelling known, still Claude's voice.
        #expect(!isRealSpeech("kroh ger closes at nine", over: v))
    }

    // ADR-143: the Mac voice's names, as IPA, for this phone's own voice.

    let names = [NameIpa(word: "Kroger", us: "ˈkɹoʊɡəɹ", gb: "ˈkɹəʊɡə"), NameIpa(word: "O'Rourke", us: "oʊˈɹɔɹk", gb: "əʊˈɹɔːk")]

    @Test func namesFallOnWholeWordsWithThePossessiveLeftOut() {
        let text = "Kroger’s deal: ask O’Rourke at KROGER, not Krogering."
        let found = NamesSaid.ranges(in: text, names, british: false)
        let ns = text as NSString
        #expect(found.map { ns.substring(with: $0.range) } == ["Kroger", "O’Rourke", "KROGER"])
        #expect(found.map(\.ipa) == ["ˈkɹoʊɡəɹ", "oʊˈɹɔɹk", "ˈkɹoʊɡəɹ"])
        #expect(NamesSaid.ranges(in: text, names, british: true).first?.ipa == "ˈkɹəʊɡə")
        #expect(NamesSaid.ranges(in: "Nothing here.", names, british: false).isEmpty)
        #expect(NamesSaid.ranges(in: text, [], british: false).isEmpty)
    }

    @Test func anAcronymStaysLettersUnlessItsAHandFix() {
        let names = [NameIpa(word: "Seo", us: "ˈsioʊ", gb: "ˈsiəʊ"), NameIpa(word: "Ikea", us: "aɪˈkiə", gb: "aɪˈkɪə", fixed: true)]
        let text = "Seo runs SEO at IKEA."
        let ns = text as NSString
        #expect(NamesSaid.ranges(in: text, names, british: false).map { ns.substring(with: $0.range) } == ["Seo", "IKEA"])
    }

    @Test func britishUnlessAmerican() {
        #expect(!NamesSaid.british(language: "en-US"))
        #expect(NamesSaid.british(language: "en-GB"))
        #expect(NamesSaid.british(language: "en-AU"))
    }

    @Test func theMeetingsNamesGatherAndGoWhenItEnds() {
        var s = AppState()
        let events: [JSONValue] = [
            ["type": "names", "names": [["word": "Kroger", "us": "ˈkɹoʊɡəɹ", "gb": "ˈkɹəʊɡə"], ["word": "Ikea", "us": "aɪˈkiə", "gb": "aɪˈkɪə", "fixed": true], ["word": 3]]],
            ["type": "host", "text": "Kroger closes at nine."],
            ["type": "names", "names": [["word": "Nguyen", "us": "nuˈjɛn", "gb": "nuˈjɛn"]]],
        ]
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 1, boot: "b", events: events.map(PhoneEvent.init)))), at: .now))
        #expect(s.names.keys.sorted() == ["ikea", "kroger", "nguyen"])
        #expect(s.names["ikea"]?.fixed == true && s.names["kroger"]?.fixed == false)
        #expect(s.names["kroger"]?.gb == "ˈkɹəʊɡə")
        reduce(&s, .received(PhoneEnvelope(from: .mac, body: .events(EventBatch(seq: 2, boot: "b", events: [PhoneEvent(["type": "meeting-ended"])]))), at: .now))
        #expect(s.names.isEmpty)
    }
}
