import Foundation

/// One line of the call's captions: who said it and the words. Your line is `final` once it was
/// sent; until then it's what's been heard so far.
///
/// `id` is the line's place in the call, so the screen keeps one row per line: your words as
/// they're heard and the line they're sent as are the same row, growing a word at a time (the
/// owner, Nov 1: the caption "is going up and down … I want it to just stay solid, add the next
/// word"). Two captions are equal by who, words and finality; the id is only the row.
public struct CallCaption: Sendable, Equatable, Hashable, Identifiable {
    public enum Who: String, Sendable, Equatable, Hashable { case claude, you }
    public var who: Who
    public var text: String
    public var final: Bool
    /// Claude's sentence the person cut into: "you cut in" shows after it.
    public var cut: Bool
    public var id: Int

    public init(who: Who, text: String, final: Bool = true, cut: Bool = false, id: Int = 0) {
        self.who = who
        self.text = text
        self.final = final
        self.cut = cut
        self.id = id
    }

    public static func == (a: CallCaption, b: CallCaption) -> Bool {
        a.who == b.who && a.text == b.text && a.final == b.final && a.cut == b.cut
    }

    public func hash(into h: inout Hasher) {
        h.combine(who); h.combine(text); h.combine(final); h.combine(cut)
    }
}

/// Whose turn it is on the call, for the tiles and the captions: exactly one of you and Claude
/// looks active at a time (the owner, 2026-11-01: "it shows I'm talking … when agent is talking"
/// and "no clear indication when agent is processing").
public enum CallTurn: Sendable, Equatable {
    /// Nobody's talking; the mic is open or muted.
    case listening
    /// You're talking (or holding to talk).
    case you
    /// You've finished and Claude hasn't made a sound yet: working out its answer, or its voice
    /// is on its way from the Mac.
    case thinking
    /// Claude is talking.
    case claude
    /// iOS has the audio (a phone call, Siri).
    case paused

    public init(meeting m: LiveMeeting, voice v: CallVoice) {
        if v.paused != nil {
            self = .paused
        } else if v.holding || !v.heard.isEmpty {
            self = .you
        } else if v.phoneSpeaks {
            // The phone is the call's voice: Claude talks when its sound does, and the Mac saying
            // "speaking" before then means words are on their way.
            if v.sounding {
                self = .claude
            } else if v.waitingForClaude || v.speaking || m.presence == .thinking || (m.presence == .speaking && v.speaker) {
                self = .thinking
            } else {
                self = .listening
            }
        } else if m.presence == .speaking || v.sounding {
            self = .claude
        } else if v.waitingForClaude || m.presence == .thinking {
            self = .thinking
        } else {
            self = .listening
        }
    }
}

/// The meeting is opening: nothing has been said on the call yet, by Claude or you, and Claude
/// isn't talking. The first seconds of a meeting (6 to 9 s on the owner's iPhone, 2026-11-02)
/// show Claude at work on its opening rather than "getting ready" (the Mac says "Claude is
/// getting the meeting ready"). On this phone's voice, Claude's first reply can be in while its
/// sound is still on its way: still opening until it sounds. A meeting joined part way through
/// isn't opening: catching up captions Claude's last words.
public func callOpening(_ m: LiveMeeting, _ v: CallVoice) -> Bool {
    guard !m.isWrappingUp, v.paused == nil, v.said.isEmpty, v.heard.isEmpty, !v.holding, !v.sounding else { return false }
    guard !m.transcript.contains(where: { $0.who == .you }) else { return false }
    let replies = m.transcript.filter { $0.who == .claude }.count
    if v.phoneSpeaks {
        return replies == 0 || (replies == 1 && (v.speaking || v.waitingForClaude))
    }
    return replies == 0 && m.presence != .speaking && m.caption.isEmpty
}

/// The captions to show now, oldest first, at most two: the last thing said, then what's being
/// said (Claude's sentence as it sounds, or your words as they're heard). A partial of yours
/// that became the sent line shows once. Your words as heard carry the id the sent line will
/// get, so they're one row on screen from the first word to the last.
public func callCaptions(_ v: CallVoice) -> [CallCaption] {
    var lines = v.said
    if !v.heard.isEmpty {
        let live = CallCaption(who: .you, text: v.heard, final: false, id: v.captionSeq)
        // A partial that already arrived as the sent line isn't shown twice.
        if lines.last.map({ $0.who == .you && $0.text == live.text }) != true { lines.append(live) }
    }
    return Array(lines.suffix(2))
}

/// What to show of your words as they're heard, given what's on screen now. The recognizer's
/// partials sometimes drop the last word or two for a moment before they come back; the line
/// doesn't shrink for that (it would jump). A partial that changes earlier words, or says more,
/// is shown as it is: those are the recognizer's corrections, and what's sent is its final.
public func steadyHeard(shown: String, partial: String) -> String {
    let now = partial.split(separator: " ")
    let was = shown.split(separator: " ")
    guard !now.isEmpty, now.count < was.count else { return partial }
    // Fewer words, each the start of what's shown (the last one may still be forming).
    let lead = Array(now.dropLast())
    guard Array(was.prefix(lead.count)) == lead, let last = now.last,
          was[now.count - 1].lowercased().hasPrefix(last.lowercased()) else { return partial }
    return shown
}
