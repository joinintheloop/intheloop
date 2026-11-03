import Foundation

/// Keeping the call's audio line up (ADR-087). The owner's iPhone, 2026-11-02: every fresh
/// engine got an `AVAudioEngineConfigurationChange` a moment after it started, the old handler
/// threw the engine away and built a new one, whose start changed the configuration again, so
/// the line flapped open and closed every half second for the whole meeting and nobody heard
/// him. The rules now:
///
/// - A configuration change while the engine is still running changes nothing (`keep`).
/// - One that stopped it restarts the same engine, never a new one, and a line that won't open
///   tries again after a growing wait: `delays`, then it gives up and says so (the meeting
///   carries on by typing; a mic tap tries again).
/// - A line that stayed up for `steady` seconds has earned a fresh set of tries.
public struct LineKeeper: Sendable, Equatable {
    /// What to do about a line that went down.
    public enum Step: Sendable, Equatable {
        /// Still running: nothing.
        case keep
        /// Try again after this long (restart the same engine, or open a new one).
        case retry(after: Duration)
        /// Too many tries close together: stop, and tell the person.
        case giveUp
    }

    /// The waits before each try, one try per entry.
    public static let delays: [Duration] = [.zero, .milliseconds(500), .seconds(1), .seconds(2), .seconds(4)]
    /// A line up this long is steady: the tries start again from the first.
    public static let steady: TimeInterval = 10

    /// Tries used since the line was last steady.
    public private(set) var tries = 0
    private var openedAt: Date?

    public init() {}

    /// The line is up (opened, or restarted).
    public mutating func opened(at now: Date) {
        openedAt = now
    }

    /// The engine's configuration changed under it.
    public mutating func configurationChanged(running: Bool, at now: Date) -> Step {
        running ? .keep : lost(at: now)
    }

    /// The line went down, or wouldn't open: try again after a wait, or give up.
    public mutating func lost(at now: Date) -> Step {
        if let openedAt, now.timeIntervalSince(openedAt) >= Self.steady { tries = 0 }
        openedAt = nil
        guard tries < Self.delays.count else { return .giveUp }
        let wait = Self.delays[tries]
        tries += 1
        return .retry(after: wait)
    }

    /// The line was closed on purpose (the call paused or ended, a mic tap after giving up):
    /// the next time it opens starts with every try.
    public mutating func reset() {
        tries = 0
        openedAt = nil
    }
}
