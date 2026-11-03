import Foundation
import Testing
@testable import InLoopKit

@Suite("The call's sounds (ADR-075)")
struct CallSoundTests {
    @Test func eachSoundIsShortQuietAndEndsInSilence() {
        for cue in CallCue.allCases {
            let s = CallSound.samples(cue)
            let seconds = Double(s.count) / CallSound.rate
            #expect(seconds > 0.3 && seconds < 0.75, "\(cue) lasts \(seconds) s")
            let peak = s.map(abs).max() ?? 0
            #expect(abs(peak - CallSound.peak) < 0.001, "\(cue) peaks at \(peak)")
            // Starts and ends at nothing: no click either side.
            #expect(abs(s.first ?? 1) < 0.001)
            #expect(abs(s.last ?? 1) < 0.0005)
        }
    }

    @Test func soundsAreDistinct() {
        let all = CallCue.allCases.map { CallSound.samples($0) }
        #expect(Set(all.map(\.count)).count >= 3)
        #expect(CallSound.samples(.join) != CallSound.samples(.leave))
    }

    @Test func wavHeaderMatchesTheSamples() {
        let d = CallSound.wav(.card)
        #expect(String(decoding: d.prefix(4), as: UTF8.self) == "RIFF")
        #expect(d.count == 44 + CallSound.samples(.card).count * 2)
    }
}

@Suite("When a call on the phone sounds (ADR-075)")
struct CallCueTests {
    let off = CallCueMoment(onPhone: false, card: nil, decided: 0)
    let on = CallCueMoment(onPhone: true, card: nil, decided: 0)

    @Test func joiningAndLeaving() {
        #expect(callCue(from: off, to: on, live: false) == .join)
        #expect(callCue(from: on, to: off, live: true) == .leave)
        #expect(callCue(from: off, to: off, live: true) == nil)
    }

    @Test func aCardLandsOnceAndADecisionIsMade() {
        var card = on
        card.card = "ask_1"
        #expect(callCue(from: on, to: card, live: true) == .card)
        // The same card in the next update: no second sound.
        #expect(callCue(from: card, to: card, live: true) == nil)
        var done = on
        done.decided = 1
        #expect(callCue(from: card, to: done, live: true) == .decided)
        // Skipped (the card went without a decision): quiet.
        #expect(callCue(from: card, to: on, live: true) == nil)
    }

    @Test func aDecisionOutranksTheNextCard() {
        var before = on
        before.card = "ask_1"
        var after = on
        after.card = "ask_2"
        after.decided = 1
        #expect(callCue(from: before, to: after, live: true) == .decided)
    }

    @Test func aMeetingFollowedFromTheMacIsQuietHere() {
        var card = off
        card.card = "ask_1"
        card.decided = 2
        #expect(callCue(from: off, to: card, live: true) == nil)
    }

    @Test func aCaughtUpBacklogIsNotReplayed() {
        var after = on
        after.card = "ask_3"
        after.decided = 2
        #expect(callCue(from: on, to: after, live: false) == nil)
    }

    @Test func aSkippedCardIsNotADecision() {
        var m = LiveMeeting()
        m.decided = [.init(question: "Ship it", answer: "Skipped")]
        #expect(CallCueMoment(onPhone: true, meeting: m).decided == 0)
        m.decided.append(.init(question: "Logo", answer: "Keep the emblem"))
        #expect(CallCueMoment(onPhone: true, meeting: m).decided == 1)
    }

    @Test func aRatingIsNotACard() {
        var m = LiveMeeting()
        m.ask = .rate(id: "ask_9")
        #expect(CallCueMoment(onPhone: true, meeting: m).card == nil)
        m.ask = .confirm(id: "ask_8", summary: "Ship it")
        #expect(CallCueMoment(onPhone: true, meeting: m).card == "ask_8")
    }
}
