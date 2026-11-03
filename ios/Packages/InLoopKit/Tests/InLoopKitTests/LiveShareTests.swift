import Foundation
import Testing
@testable import InLoopKit

/// Live screen sharing (ADR-088): the change score, the frame-choice rules, the shared folder
/// and when the broadcast may run.
@Suite("Sharing your screen live")
struct LiveShareTests {
    // MARK: The change score

    /// A signature whose first `changed` cells are white and the rest black.
    private func sig(_ changed: Int, base: UInt8 = 0) -> FrameSignature {
        let n = FrameSignature.cols * FrameSignature.rows
        return FrameSignature(cells: (0..<n).map { $0 < changed ? 255 : base })
    }

    @Test func theScoreIsTheShareOfCellsThatMoved() {
        let n = FrameSignature.cols * FrameSignature.rows
        #expect(sig(0).change(from: sig(0)) == 0)
        #expect(sig(n).change(from: sig(0)) == 1)
        #expect(abs(sig(n / 4).change(from: sig(0)) - 0.25) < 0.001)
    }

    @Test func smallWobblesDontCount() {
        // A whole screen a shade lighter (auto-brightness, a fade) is the same screen.
        let n = FrameSignature.cols * FrameSignature.rows
        let a = FrameSignature(cells: Array(repeating: 100, count: n))
        let b = FrameSignature(cells: Array(repeating: 100 + UInt8(FrameSignature.cellThreshold), count: n))
        #expect(a.change(from: b) == 0)
    }

    @Test func differentShapesAreAllChanged() {
        #expect(FrameSignature(cells: [1, 2]).change(from: sig(0)) == 1)
    }

    @Test func aGreyPictureAveragesIntoTheGrid() {
        // 32 × 64 pixels: the top half white, the bottom half black.
        let w = 32, h = 64
        let pixels: [UInt8] = (0..<(w * h)).map { $0 / w < h / 2 ? 255 : 0 }
        let s = pixels.withUnsafeBufferPointer { FrameSignature(gray: $0, width: w, height: h, rowBytes: w) }
        #expect(s.cells.count == FrameSignature.cols * FrameSignature.rows)
        #expect(s.cells.first == 255)
        #expect(s.cells.last == 0)
        // RGBA as Core Image renders it gives the same grid.
        let rgba: [UInt8] = pixels.flatMap { [$0, $0, $0, 255] }
        let r = rgba.withUnsafeBufferPointer { FrameSignature.rgba($0, width: w, height: h, rowBytes: w * 4) }
        #expect(r.cells == s.cells)
    }

    // MARK: Choosing frames

    private let t0 = Date(timeIntervalSince1970: 1_000_000)

    /// Frame `seq` showing a screen with `changed` white cells, still since `still` seconds
    /// before `at`.
    private func frame(_ seq: Int, _ changed: Int, at: TimeInterval, still: TimeInterval = 10) -> LiveFrame {
        LiveFrame(seq: seq, at: t0 + at, width: 540, height: 1170, sig: sig(changed), movedAt: t0 + at - still)
    }

    private var bigCells: Int { FrameSignature.cols * FrameSignature.rows / 2 }

    @Test func talkingSendsTheFrameFromWhenYouStarted() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        do { let r = p.speechStarted(now: t0 + 1); #expect(r?.seq == 1) }
        // A tiny change while talking (a cursor): only the start frame goes.
        p.saw(frame(2, 3, at: 2), now: t0 + 2)
        let picks = p.turnEnded(now: t0 + 3)
        #expect(picks.map(\.why) == [.speechStart])
        #expect(picks.map(\.frame.seq) == [1])
        #expect(!p.inTurn)
    }

    @Test func aBigChangeWhileTalkingSendsTheEndFrameToo() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.speechStarted(now: t0 + 1)
        p.saw(frame(2, bigCells, at: 3, still: 0), now: t0 + 3)
        let picks = p.turnEnded(now: t0 + 4)
        #expect(picks.map(\.why) == [.speechStart, .turnEnd])
        #expect(picks.map(\.frame.seq) == [1, 2])
    }

    @Test func neverMoreThanTwoFramesATurn() {
        var p = LiveFramePicker()
        // A new screen settles between turns (queued), then they talk across another change.
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        do { let r = p.saw(frame(2, bigCells, at: 5), now: t0 + 5); #expect(r) }
        p.saw(frame(3, bigCells + 100, at: 6, still: 0), now: t0 + 6)
        p.speechStarted(now: t0 + 6)
        p.saw(frame(4, 80, at: 8, still: 0), now: t0 + 8)
        let picks = p.turnEnded(now: t0 + 9)
        #expect(picks.count == 2)
        #expect(picks.map(\.why) == [.speechStart, .turnEnd])
    }

    @Test func aQueuedChangeGoesWithTheNextLineWhenThereIsRoom() {
        var p = LiveFramePicker(rules: { var r = LiveFramePicker.Rules(); r.aloneUpdates = false; return r }())
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        // An error appears and stays: queued.
        do { let r = p.saw(frame(2, bigCells, at: 3), now: t0 + 3); #expect(r) }
        // They go back to the first screen, then type a line.
        p.saw(frame(3, 0, at: 10), now: t0 + 10)
        let picks = p.turnEnded(now: t0 + 11)
        #expect(picks.map(\.why) == [.changed])
        #expect(picks.map(\.frame.seq) == [2])
    }

    @Test func aChangeIsQueuedOnlyOnceSettled() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        // Still moving (an animation, a scroll): not yet.
        do { let r = p.saw(frame(2, bigCells, at: 3, still: 0.5), now: t0 + 3); #expect(!r) }
        #expect(p.queued == nil)
        // Still for 1.5 s: queued.
        do { let r = p.saw(frame(2, bigCells, at: 3, still: 0.5), now: t0 + 4.1); #expect(r) }
        #expect(p.queued?.seq == 2)
    }

    @Test func smallChangesAreNeverQueued() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        do { let r = p.saw(frame(2, 20, at: 5), now: t0 + 5); #expect(!r) }
        do { let r = p.quietUpdate(now: t0 + 30, claudeIdle: true); #expect(r == nil) }
    }

    @Test func aQuietUpdateWaitsForClaudeAndIsThrottled() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        p.saw(frame(2, bigCells, at: 5), now: t0 + 5)
        // Claude is talking: it waits.
        do { let r = p.quietUpdate(now: t0 + 5, claudeIdle: false); #expect(r == nil) }
        let first = p.quietUpdate(now: t0 + 6, claudeIdle: true)
        #expect(first?.why == .changed)
        #expect(first?.frame.seq == 2)
        p.sent(frame(2, bigCells, at: 5))
        // Another new screen five seconds later: queued, but not sent alone within 15 s.
        p.saw(frame(3, 0, at: 11), now: t0 + 11)
        do { let r = p.quietUpdate(now: t0 + 12, claudeIdle: true); #expect(r == nil) }
        do { let r = p.quietUpdate(now: t0 + 21.5, claudeIdle: true); #expect(r?.frame.seq == 3) }
    }

    @Test func noQuietUpdateRightAfterALineOrWhileTalking() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        _ = p.turnEnded(now: t0 + 1)
        p.sent(frame(1, 0, at: 0))
        p.saw(frame(2, bigCells, at: 3), now: t0 + 3)
        do { let r = p.quietUpdate(now: t0 + 3, claudeIdle: true); #expect(r == nil) } // 2 s after the line
        p.speechStarted(now: t0 + 6)
        do { let r = p.quietUpdate(now: t0 + 6, claudeIdle: true); #expect(r == nil) } // talking
    }

    @Test func quietUpdatesCanBeTurnedOff() {
        var p = LiveFramePicker(rules: { var r = LiveFramePicker.Rules(); r.aloneUpdates = false; return r }())
        p.saw(frame(1, bigCells, at: 0), now: t0)
        #expect(p.queued != nil)
        do { let r = p.quietUpdate(now: t0 + 60, claudeIdle: true); #expect(r == nil) }
    }

    @Test func theSameScreenIsntSentTwice() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.speechStarted(now: t0)
        let first = p.turnEnded(now: t0 + 2)
        #expect(first.count == 1)
        p.sent(first[0].frame)
        // Next line, nothing on screen changed (a newer frame of the same screen).
        p.saw(frame(2, 2, at: 5), now: t0 + 5)
        p.speechStarted(now: t0 + 6)
        do { let r = p.turnEnded(now: t0 + 8); #expect(r.isEmpty) }
    }

    @Test func aTypedLineSendsTheScreenIfClaudeHasntSeenIt() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        let picks = p.turnEnded(now: t0 + 1)
        #expect(picks.map(\.why) == [.turnEnd])
    }

    @Test func askingAlwaysGivesTheLatest() {
        var p = LiveFramePicker()
        do { let r = p.asked(); #expect(r == nil) }
        p.saw(frame(1, 0, at: 0), now: t0)
        p.sent(frame(1, 0, at: 0))
        do { let r = p.asked(); #expect(r?.frame.seq == 1) }
        do { let r = p.asked(); #expect(r?.why == .asked) }
    }

    @Test func aDroppedStartIsForgottenAfterAWhile() {
        var p = LiveFramePicker()
        p.saw(frame(1, 0, at: 0), now: t0)
        p.speechStarted(now: t0)
        p.saw(frame(2, bigCells, at: 10), now: t0 + 10)
        // Still the same utterance: the first start stands.
        do { let r = p.speechStarted(now: t0 + 10); #expect(r == nil) }
        #expect(p.start?.seq == 1)
        // Long after (the words were echo and never sent): a fresh start.
        do { let r = p.speechStarted(now: t0 + 30); #expect(r?.seq == 2) }
    }

    @Test func resetForgetsEverything() {
        var p = LiveFramePicker()
        p.saw(frame(1, bigCells, at: 0), now: t0)
        p.speechStarted(now: t0)
        p.reset()
        #expect(p.latest == nil && p.start == nil && p.queued == nil && !p.inTurn)
    }

    // MARK: The folder and the broadcast's permission to run

    @Test func theFolderKeepsOneFrameAndItsStatus() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let f = LiveShareFolder(directory: dir)
        try f.writeFrame(Data([0xFF, 0xD8, 1]))
        try f.writeFrame(Data([0xFF, 0xD8, 2]))
        #expect(f.frame() == Data([0xFF, 0xD8, 2]))
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".jpg") } == ["frame.jpg"])
        let s = sig(7)
        try f.writeStatus(LiveStatus(on: true, since: t0, alive: t0 + 1, seq: 3, at: t0 + 1, width: 540, height: 1170,
                                     bytes: 3, sig: Data(s.cells).base64EncodedString(), movedAt: t0))
        let back = try #require(f.status())
        #expect(back.signature == s)
        #expect(back.frame?.seq == 3)
        #expect(back.isLive(at: t0 + 5))
        #expect(!back.isLive(at: t0 + 8))
        f.finish(LiveStatus(on: false, since: t0, ended: "you stopped it"))
        #expect(f.frame() == nil)
        #expect(f.status()?.on == false)
        #expect(f.stopRequested() == nil)
        f.requestStop(at: t0 + 9)
        #expect(f.stopRequested() == t0 + 9)
    }

    @Test func theBroadcastRunsOnlyInALiveMeeting() {
        let mark = LiveMeetingMark(project: "crumb", title: nil, since: t0, takesScreens: true, takesLive: true)
        #expect(liveShareMayRun(mark: mark, stopAsked: nil, startedAt: t0, now: t0 + 60) == nil)
        #expect(liveShareMayRun(mark: nil, stopAsked: nil, startedAt: t0, now: t0) != nil)
        var paused = mark
        paused.paused = true
        #expect(liveShareMayRun(mark: paused, stopAsked: nil, startedAt: t0, now: t0)?.contains("paused") == true)
        var old = mark
        old.takesLive = false
        #expect(liveShareMayRun(mark: old, stopAsked: nil, startedAt: t0, now: t0) != nil)
        // A stop asked before this broadcast began doesn't stop it; one after does.
        #expect(liveShareMayRun(mark: mark, stopAsked: t0 - 60, startedAt: t0, now: t0 + 1) == nil)
        #expect(liveShareMayRun(mark: mark, stopAsked: t0 + 5, startedAt: t0, now: t0 + 6) != nil)
        // A mark left by a killed app goes stale.
        #expect(liveShareMayRun(mark: mark, stopAsked: nil, startedAt: t0, now: t0 + 5 * 3600) != nil)
    }

    @Test func liveFieldsTravelOnlyWhenSet() throws {
        let shot = ScreenShot(id: "scr_0123456789abcdef", jpeg: Data([0xFF, 0xD8, 0xFF]), width: 540, height: 1170)
        let live = ScreenSend.parts(shot, route: .lan, from: .live, why: .speechStart, hold: true)
        let json = try #require(String(data: try Wire.encoder().encode(live[0]), encoding: .utf8))
        #expect(json.contains("\"why\":\"speech-start\""))
        #expect(json.contains("\"hold\":true"))
        #expect(json.contains("\"from\":\"live\""))
        let plain = ScreenSend.parts(shot, route: .lan, from: .shortcut)
        let old = try #require(String(data: try Wire.encoder().encode(plain[0]), encoding: .utf8))
        #expect(!old.contains("why") && !old.contains("hold") && !old.contains("ask"))
        #expect(ScreenSend.macTakesLive(["screen"]) == false)
        #expect(ScreenSend.macTakesLive(["screen", "screen-live"]) == true)
        #expect(ScreenSend.macTakesLive(nil) == nil)
    }
}
