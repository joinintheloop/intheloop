import Foundation
import Testing
@testable import InLoopKit

/// New loop's box, talked into (the owner, 2026-11-01: "add a voice to text button as well").
@Suite("Dictating into a box")
struct DictationTests {
    @Test func wordsAppearLiveAfterWhatWasTyped() {
        var d = Dictation(base: "")
        #expect(d.text() == "")
        #expect(d.text(heard: "A website") == "A website")
        d.add("A website for my bakery.")
        #expect(d.text(heard: "With an order") == "A website for my bakery. With an order")
        d.add("  ")
        d.add("With an order form.")
        #expect(d.text() == "A website for my bakery. With an order form.")
    }

    @Test func whatWasInTheBoxStaysAndGetsOneSpace() {
        var d = Dictation(base: "Sourdough   ")
        #expect(d.text() == "Sourdough   ", "Nothing said: the box is left as it was")
        d.add("for beginners")
        #expect(d.text() == "Sourdough for beginners")
        var e = Dictation(base: "Two things:\n")
        e.add("a menu")
        #expect(e.text(heard: "and a map") == "Two things:\na menu and a map")
    }

    @Test func dictationUsesTheCallsMicRules() {
        // The mic button in the box is the call's mic: a first tap explains before iOS asks, and
        // with the mic off in Settings it opens the way back, as in a meeting.
        var v = CallVoice()
        #expect(reduce(&v, .micTapped) == [.explain])
        var off = CallVoice()
        reduce(&off, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        reduce(&off, .micTapped)
        #expect(off.guide)
        // Outside a meeting the line runs only while listening, and nothing is spoken.
        var on = CallVoice()
        on.permission = .granted
        #expect(reduce(&on, .micTapped) == [.startListening])
        #expect(on.lineOpen && !on.phoneSpeaks && !on.showsStartNotice)
        #expect(reduce(&on, .finished("A cake shop")) == [.send("A cake shop"), .startListening])
        reduce(&on, .micTapped)
        #expect(!on.lineOpen)
    }
}
