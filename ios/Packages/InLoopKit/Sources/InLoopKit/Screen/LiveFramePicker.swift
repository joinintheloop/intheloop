import Foundation

/// "The system decides when to screenshot" (ADR-088): which frames of a live share Claude sees.
/// Pure and tested (`LiveFramePickerTests`); the app feeds it the extension's status, the
/// person's speech and Claude's state, and sends what it picks.
///
/// - When the person starts talking, the frame on screen then is kept.
/// - When their line ends, it goes with their words; if the screen changed a lot while they
///   talked, the frame at the end goes too. At most `maxPerTurn` frames a turn.
/// - Between turns, a screen that changed a lot and then settled (a new screen in the app, an
///   error, an alert) is queued and goes with the next line. If Claude is idle and nobody is
///   talking, it goes alone as a quiet "screen changed", at most one every `aloneEvery`.
/// - Claude can ask (`look_at_screen`): the latest frame, whatever it is.
/// - A frame that's the same as the last one sent isn't sent again: Claude already has it.
public struct LiveFramePicker: Sendable {
    public struct Rules: Sendable, Hashable {
        /// "Changed a lot": this share of the screen's cells moved (`FrameSignature.change`).
        public var bigChange = 0.15
        /// At or under this, two frames are the same screen (a cursor, a clock).
        public var same = 0.02
        /// The screen must have been still this long to count as settled.
        public var settle: TimeInterval = 1.5
        /// At most one quiet "screen changed" update this often.
        public var aloneEvery: TimeInterval = 15
        /// And not this soon after the person's last line (Claude is about to answer it).
        public var quietAfterTurn: TimeInterval = 4
        /// Frames sent with one line, at most.
        public var maxPerTurn = 2
        /// Quiet updates on (they cost a reply each); off, changes wait for the next line.
        public var aloneUpdates = true
        /// A speech start this old with no line after it (the words were dropped as echo or
        /// empty) is forgotten when the person starts again.
        public var startForgottenAfter: TimeInterval = 20

        public init() {}
    }

    /// One frame chosen, and why.
    public struct Pick: Sendable, Hashable {
        public var frame: LiveFrame
        public var why: LiveWhy
        public init(frame: LiveFrame, why: LiveWhy) { self.frame = frame; self.why = why }
    }

    public var rules: Rules
    /// The newest frame the extension has written.
    public private(set) var latest: LiveFrame?
    /// The last frame Claude was sent.
    public private(set) var lastSent: LiveFrame?
    /// Kept when the person started talking.
    public private(set) var start: LiveFrame?
    /// Changed a lot and settled between turns, waiting for the next line (or a quiet update).
    public private(set) var queued: LiveFrame?
    private var startedAt: Date?
    private var lastTurnEnd: Date?
    private var lastAlone: Date?

    public init(rules: Rules = Rules()) { self.rules = rules }

    /// Talking now: between the first words heard and the line going to Claude.
    public var inTurn: Bool { startedAt != nil }

    // MARK: Events

    /// The extension wrote a frame (or a heartbeat with the same one). Between turns, a frame
    /// that's a new screen and has settled is queued; a returns `true` when it was.
    @discardableResult
    public mutating func saw(_ frame: LiveFrame, now: Date) -> Bool {
        latest = frame
        guard !inTurn, now.timeIntervalSince(frame.movedAt) >= rules.settle else { return false }
        // A new screen to Claude (far from the last it was sent) and to what's already queued.
        // Coming back to a screen Claude has seen keeps the queued one: an error that flashed
        // up and went is still worth a look.
        if let q = queued, q.seq == frame.seq { return false }
        let vsSent = lastSent.map { frame.sig.change(from: $0.sig) } ?? 1
        let vsQueued = queued.map { frame.sig.change(from: $0.sig) } ?? 1
        guard vsSent >= rules.bigChange, vsQueued >= rules.bigChange else { return false }
        queued = frame
        return true
    }

    /// The person started talking: the frame on screen now is the one their words are about.
    /// Returns it, so the app can copy its bytes before the extension overwrites them.
    @discardableResult
    public mutating func speechStarted(now: Date) -> LiveFrame? {
        if let s = startedAt, now.timeIntervalSince(s) < rules.startForgottenAfter { return nil }
        startedAt = now
        start = latest
        return start
    }

    /// The person's line is going to Claude now: the frames to send with it, oldest first.
    public mutating func turnEnded(now: Date) -> [Pick] {
        defer {
            startedAt = nil
            start = nil
            queued = nil
            lastTurnEnd = now
        }
        var picks: [Pick] = []
        let first = start
        if let s = first, isNew(s) { picks.append(Pick(frame: s, why: .speechStart)) }
        if let end = latest, end.seq != first?.seq {
            // With a start: only a big change while they talked. Without (a typed line, or the
            // share began mid-sentence): whatever is on screen, if Claude hasn't seen it.
            let moved = first.map { end.sig.change(from: $0.sig) >= rules.bigChange } ?? true
            if moved, isNew(end), !picks.contains(where: { end.sig.change(from: $0.frame.sig) <= rules.same }) {
                picks.append(Pick(frame: end, why: .turnEnd))
            }
        }
        if picks.count < rules.maxPerTurn, let q = queued, isNew(q),
           !picks.contains(where: { q.sig.change(from: $0.frame.sig) <= rules.same }) {
            picks.insert(Pick(frame: q, why: .changed), at: 0)
        }
        return Array(picks.prefix(rules.maxPerTurn))
    }

    /// A quiet "screen changed" for Claude, if now is the moment: something is queued, nobody is
    /// talking, Claude is idle, and the last one (and the last line) weren't too recent.
    public mutating func quietUpdate(now: Date, claudeIdle: Bool) -> Pick? {
        guard rules.aloneUpdates, claudeIdle, !inTurn, let q = queued else { return nil }
        if let t = lastTurnEnd, now.timeIntervalSince(t) < rules.quietAfterTurn { return nil }
        if let t = lastAlone, now.timeIntervalSince(t) < rules.aloneEvery { return nil }
        queued = nil
        guard isNew(q) else { return nil }
        lastAlone = now
        return Pick(frame: q, why: .changed)
    }

    /// Claude asked to look: the latest frame, even one it has seen (it asked).
    public mutating func asked() -> Pick? {
        latest.map { Pick(frame: $0, why: .asked) }
    }

    /// A frame reached the Mac.
    public mutating func sent(_ frame: LiveFrame) {
        lastSent = frame
        if let q = queued, q.sig.change(from: frame.sig) <= rules.same { queued = nil }
    }

    /// The share stopped (or a new one began): nothing carries over.
    public mutating func reset() {
        let r = rules
        self = LiveFramePicker(rules: r)
    }

    private func isNew(_ f: LiveFrame) -> Bool {
        guard let last = lastSent else { return true }
        return f.seq != last.seq && f.sig.change(from: last.sig) > rules.same
    }
}
