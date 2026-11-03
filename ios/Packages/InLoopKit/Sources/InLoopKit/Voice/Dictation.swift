import Foundation

/// Talking into a text box instead of typing (New loop's "What do you want to work on?"): what
/// was in the box when the mic opened, each finished stretch of speech after it, and the words
/// being heard now, read as one text so the box fills in live. The mic, the recognizer and the
/// permission questions are the call's own (`CallVoice`); only where the words go differs.
public struct Dictation: Sendable, Equatable {
    /// The box's text when dictation started: kept as it was, the speech goes after it.
    public var base: String
    /// Finished stretches of speech, in order.
    public private(set) var said: [String] = []

    public init(base: String) { self.base = base }

    /// A finished stretch of speech (the recognizer's pause, or the mic being stopped).
    public mutating func add(_ utterance: String) {
        let t = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        said.append(t)
    }

    /// The box's text now: what was there, what's been said, and what's being heard.
    public func text(heard: String = "") -> String {
        let now = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = (said + (now.isEmpty ? [] : [now])).joined(separator: " ")
        guard !spoken.isEmpty else { return base }
        let before = base.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        guard !before.isEmpty else { return spoken }
        // A line break the person typed stays; otherwise one space between.
        return base.hasSuffix("\n") ? base + spoken : before + " " + spoken
    }
}
