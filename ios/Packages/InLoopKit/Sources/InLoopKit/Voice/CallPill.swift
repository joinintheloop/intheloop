import Foundation

/// What the call pill outside the app shows (the Live Activity on the Lock Screen and in the
/// Dynamic Island, ADR-051): who's talking, what the call is doing, and whether you're muted.
/// Plain values, worked out from the meeting and the call's voice, so the widget only draws it
/// and a test can check every case. It's the Live Activity's content state, so it stays small
/// (ActivityKit allows 4 KB) and changes only when something on the pill would.
public struct CallPill: Codable, Hashable, Sendable {
    public enum Speaker: String, Codable, Hashable, Sendable { case claude, you, nobody }
    public enum Status: String, Codable, Hashable, Sendable {
        case listening, muted, thinking, asking, paused, wrapping, reconnecting
        /// You left the app and the meeting waits for you (ADR-083).
        case away
    }

    public var speaker: Speaker
    public var status: Status
    /// Your mic is muted (paused counts: nothing is heard).
    public var muted: Bool

    public init(speaker: Speaker, status: Status, muted: Bool) {
        self.speaker = speaker
        self.status = status
        self.muted = muted
    }

    public init(meeting m: LiveMeeting, voice v: CallVoice) {
        muted = !v.listening
        if let p = v.paused {
            speaker = .nobody
            status = p == .away ? .away : .paused
            return
        }
        if !v.heard.isEmpty || v.holding {
            speaker = .you
        } else if v.speaking || m.presence == .speaking {
            speaker = .claude
        } else {
            speaker = .nobody
        }
        if m.isWrappingUp {
            status = .wrapping
        } else if m.stale {
            status = .reconnecting
        } else if m.ask != nil {
            status = .asking
        } else if m.presence == .thinking, speaker == .nobody {
            status = .thinking
        } else {
            status = v.listening ? .listening : .muted
        }
    }

    /// Paused, for another call or because you left the app.
    public var isPaused: Bool { status == .paused || status == .away }

    /// The pill's one line.
    public var line: String {
        switch status {
        case .paused: return "Paused for another call"
        case .away: return "Paused · Tap to resume"
        case .wrapping: return "Wrapping up"
        case .reconnecting: return "Reconnecting to your Mac"
        default: break
        }
        switch speaker {
        case .claude: return "Claude is speaking"
        case .you: return "You're speaking"
        case .nobody: break
        }
        switch status {
        case .asking: return "Claude has a question for you"
        case .thinking: return "Claude is thinking"
        case .muted: return "You're muted"
        default: return "Listening"
        }
    }
}
