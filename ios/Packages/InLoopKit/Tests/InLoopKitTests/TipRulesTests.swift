import Foundation
import Testing
@testable import InLoopKit

/// ADR-092: Claude's tips on the iPhone, the same rules as the Mac's (test/tips.test.ts).
struct TipRulesTests {
    let first = TipRule(id: "loop-picture", trigger: .first)
    let other = TipRule(id: "loops-search", trigger: .first)
    let stuck = TipRule(id: "meeting-muted-talk", trigger: .stuck, max: 3, again: true)
    let day1 = Date(timeIntervalSince1970: 1_793_000_000)
    var day2: Date { day1.addingTimeInterval(86_400) }
    var day3: Date { day1.addingTimeInterval(2 * 86_400) }
    var day4: Date { day1.addingTimeInterval(3 * 86_400) }

    @Test func showsOnceThenStays() {
        var s = TipStore()
        #expect(s.canShow(first, fired: false, now: day1))
        s.shown(first, now: day1)
        s.shown(first, now: day1)
        #expect(s.seen["loop-picture"]?.n == 1)
        #expect(s.stats["loop-picture"]?.shown == 1)
        // The rest of the day it was shown, then gone (one day).
        #expect(s.canShow(first, fired: false, now: day1))
        #expect(!s.canShow(first, fired: false, now: day2))
    }

    @Test func oneNewTipADay() {
        var s = TipStore()
        s.shown(first, now: day1)
        #expect(!s.canShow(other, fired: false, now: day1))
        #expect(s.canShow(other, fired: false, now: day2))
    }

    @Test func stuckWaitsForItsMomentAndDoesNotWaitForTomorrow() {
        var s = TipStore()
        s.shown(first, now: day1)
        #expect(!s.canShow(stuck, fired: false, now: day1))
        #expect(s.canShow(stuck, fired: true, now: day1))
        s.shown(stuck, now: day1)
        // It didn't use up the day.
        #expect(s.firstShownDay == TipStore.day(day1))
    }

    @Test func showMeEndsATipUnlessItCanComeBack() {
        var s = TipStore()
        s.showedMe(first)
        #expect(!s.canShow(first, fired: false, now: day1))
        s.shown(stuck, now: day1)
        s.showedMe(stuck)
        #expect(s.canShow(stuck, fired: true, now: day2))
        s.shown(stuck, now: day2)
        s.shown(stuck, now: day3)
        #expect(!s.canShow(stuck, fired: true, now: day4))
        s.dismissed("meeting-muted-talk")
        #expect(!s.canShow(stuck, fired: true, now: day3))
    }

    @Test func noMoreTipsTurnsThemAllOffAndCounts() throws {
        var s = TipStore()
        s.noMore("loop-picture")
        #expect(s.off)
        #expect(!s.canShow(other, fired: false, now: day1))
        #expect(s.stats["loop-picture"]?.noMore == 1)
        let back = try JSONDecoder().decode(TipStore.self, from: JSONEncoder().encode(s))
        #expect(back == s)
        // An old or broken store reads as empty, not as a crash.
        let broken = try JSONDecoder().decode(TipStore.self, from: Data(#"{"off":"yes","seen":7}"#.utf8))
        #expect(broken == TipStore())
    }
}
