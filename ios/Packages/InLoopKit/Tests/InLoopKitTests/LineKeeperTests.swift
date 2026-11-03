import Foundation
import Testing
@testable import InLoopKit

/// ADR-087: the line flapped open and closed every half second on the owner's iPhone, because
/// every configuration change built a new engine whose start changed the configuration again.
@Suite("Keeping the line up")
struct LineKeeperTests {
    /// An engine that changes its configuration a moment after every start, as the owner's did,
    /// driven the way `CallAudio` drives it. Returns how many times it was started and how the
    /// keeper ended.
    func drive(stopsOnChange: Bool, seconds: TimeInterval = 120) -> (starts: Int, last: LineKeeper.Step?) {
        var k = LineKeeper()
        var t = Date(timeIntervalSince1970: 0)
        let end = t.addingTimeInterval(seconds)
        var starts = 0
        var last: LineKeeper.Step?
        while t < end {
            starts += 1
            k.opened(at: t)
            // The change arrives 150 ms after the start.
            t += 0.15
            let step = k.configurationChanged(running: !stopsOnChange, at: t)
            last = step
            switch step {
            case .keep: return (starts, step)
            case .giveUp: return (starts, step)
            case let .retry(after): t += Double(after.components.seconds) + Double(after.components.attoseconds) / 1e18
            }
        }
        return (starts, last)
    }

    @Test func anEngineThatKeepsChangingIsTriedAFewTimesThenGivenUpNotFlappedForever() {
        let r = drive(stopsOnChange: true)
        // The old handler started a new engine every 0.45 s: about 260 starts in two minutes.
        #expect(r.starts <= 1 + LineKeeper.delays.count)
        #expect(r.last == .giveUp)
    }

    @Test func aChangeWhileTheEngineStillRunsLeavesTheLineAlone() {
        let r = drive(stopsOnChange: false)
        #expect(r.starts == 1)
        #expect(r.last == .keep)
    }

    @Test func triesWaitLongerEachTime() {
        var k = LineKeeper()
        let t = Date(timeIntervalSince1970: 0)
        var waits: [Duration] = []
        while case let .retry(after) = k.lost(at: t) { waits.append(after) }
        #expect(waits == LineKeeper.delays)
        #expect(zip(waits, waits.dropFirst()).allSatisfy { $0 < $1 })
    }

    @Test func aSteadyLineEarnsAFreshSetOfTries() {
        var k = LineKeeper()
        var t = Date(timeIntervalSince1970: 0)
        for _ in 0..<(LineKeeper.delays.count - 1) {
            k.opened(at: t)
            t += 1
            _ = k.lost(at: t)
        }
        // Up for longer than `steady`: AirPods in, an hour later out, isn't a loop.
        k.opened(at: t)
        t += LineKeeper.steady + 1
        #expect(k.lost(at: t) == .retry(after: .zero))
    }

    @Test func aDeliberateCloseStartsAgainWithEveryTry() {
        var k = LineKeeper()
        let t = Date(timeIntervalSince1970: 0)
        while k.lost(at: t) != .giveUp {}
        k.reset()
        #expect(k.lost(at: t) == .retry(after: .zero))
    }

    // MARK: Giving up, in the call's rules

    func inCall(mic: CallVoice.Mic = .open) -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        reduce(&v, .meetingOnPhone(true))
        if mic == .open { reduce(&v, .micTapped) }
        return v
    }

    @Test func aLineThatGivesUpTurnsTheMicOffAndSaysSoAndNothingReopensIt() {
        var v = inCall()
        #expect(reduce(&v, .lineFailed) == [.stopListening(deliver: false)])
        #expect(!v.lineOpen)
        #expect(!v.listening)
        #expect(v.mic == .muted)
        #expect(v.problem == lineDownProblem)
        // Later events (Claude's reply, an echo settling) don't bring the line back.
        reduce(&v, .hostSaid("Here's the plan."))
        reduce(&v, .sentenceDone)
        reduce(&v, .echoSettled)
        #expect(!v.lineOpen)
        // Typing still works.
        reduce(&v, .typed("Make it blue"))
        #expect(v.waitingForClaude)
    }

    @Test func aMicTapAfterGivingUpTriesAgain() {
        var v = inCall()
        reduce(&v, .lineFailed)
        #expect(reduce(&v, .micTapped) == [.startListening])
        #expect(v.lineOpen && v.listening)
        #expect(v.problem == nil)
    }

    @Test func aNewMeetingStartsWithTheLineAllowed() {
        var v = inCall()
        reduce(&v, .lineFailed)
        reduce(&v, .ended)
        reduce(&v, .meetingOnPhone(true))
        #expect(v.lineOpen)
        #expect(v.problem == nil)
    }

    // MARK: Opened again mid-meeting

    @Test func aMeetingFoundAfterARelaunchWaitsPausedForResume() {
        var v = CallVoice()
        v.permission = .granted
        let at = Date(timeIntervalSince1970: 100)
        #expect(reduce(&v, .rejoinedAfterRelaunch(at: at)) == [])
        #expect(v.phoneSpeaks)
        #expect(v.paused == .away)
        #expect(v.awaySince == at)
        // Nothing starts the mic or the audio until Resume.
        #expect(!v.lineOpen)
        #expect(!v.showsStartNotice)
        reduce(&v, .hostSaid("Welcome back."))
        #expect(v.saying == nil)
        reduce(&v, .resumeTapped)
        #expect(v.paused == nil)
        #expect(v.lineOpen)
    }
}
