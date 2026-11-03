import Foundation

/// Which voice says Claude's words in a meeting on this phone, kept the same for the whole
/// meeting (ADR-082). The owner, Nov 1: "Claude's voice changed to the robot voice randomly in
/// the middle … just keep a consistent voice."
///
/// The Mac's natural voice is the meeting's voice whenever the Mac can make it when the meeting's
/// first sentence is said. Each sentence waits for it generously (`wait`), and is asked for once
/// more if the first try fails (`retries`). Only when it still doesn't come does the phone's own
/// voice take over, once, for the rest of the meeting (`missed` says to note it); there's no
/// switching back. A meeting that starts without the Mac's voice (away from its Wi-Fi, or the
/// Voice lab's "always this iPhone's voice") uses the phone's from its first word.
public struct MeetingVoice: Sendable, Equatable {
    public enum Source: String, Sendable, Equatable { case mac, phone }

    /// The voice chosen for this meeting; nil until its first sentence.
    public private(set) var source: Source?
    /// The Mac's voice stopped coming mid-meeting and the phone's took over.
    public private(set) var switched = false

    /// How long a reply's first sentence waits for the Mac's voice (the phone shows "Thinking"),
    /// and a later one (it has had the sentences before it to arrive).
    public static let firstWait: Duration = .seconds(8)
    public static let laterWait: Duration = .seconds(12)
    /// More tries for a sentence the Mac didn't make (a dropped request, a 404 while it loaded).
    public static let retries = 3
    /// The pause before asking again after the Mac answered with nothing.
    public static let retryPause: Duration = .milliseconds(250)

    /// After a request came back empty `elapsed` into a sentence's wait: how long to pause
    /// before asking again, or nil to give up (no tries or time left). A request made ahead that
    /// had already failed comes back at once (the owner's phone, Nov 2: "no sentence after
    /// 0.0137 seconds"); one quick retry was all it had, so the pause keeps a second failure from
    /// burning the rest, and the wait budget, not the try count, decides when the iPhone's voice
    /// takes over.
    public static func retryAfterEmpty(elapsed: Duration, tries: Int, limit: Duration) -> Duration? {
        guard tries < retries else { return nil }
        let pause = retryPause
        return elapsed + pause < limit - .milliseconds(300) ? pause : nil
    }

    /// A duration for the log, in milliseconds ("14 ms"), not Swift's "0.0137 seconds".
    public static func ms(_ d: Duration) -> String {
        let (s, atto) = d.components
        return "\(s * 1000 + atto / 1_000_000_000_000_000) ms"
    }

    public init() {}

    /// The voice for the next sentence. `macAvailable`: this phone can ask the Mac for its voice
    /// now. `phoneAlways`: the Voice lab's choice to read every meeting here.
    public mutating func next(macAvailable: Bool, phoneAlways: Bool) -> Source {
        if let source {
            // Chosen: the Mac's voice going away now is a miss (the caller says), never a quiet
            // switch for one sentence.
            return source
        }
        let s: Source = (macAvailable && !phoneAlways) ? .mac : .phone
        source = s
        return s
    }

    /// The Mac's voice didn't come for a sentence, after its wait and its retries: the phone's
    /// own voice from now on. True the first time, when the switch should be noted.
    @discardableResult
    public mutating func missed() -> Bool {
        guard source == .mac else { return false }
        source = .phone
        switched = true
        return true
    }

    /// The meeting is over: the next one chooses again.
    public mutating func reset() { self = MeetingVoice() }

    /// How long to wait for the Mac's voice for a sentence.
    public static func wait(firstOfReply: Bool) -> Duration { firstOfReply ? firstWait : laterWait }

    /// The quiet line in the chat when the voice changes.
    public static let switchNote = "Claude’s voice is this iPhone’s for the rest of the meeting: your Mac’s voice stopped coming through."
}
