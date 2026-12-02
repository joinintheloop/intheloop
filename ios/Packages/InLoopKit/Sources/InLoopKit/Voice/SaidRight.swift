import Foundation

/// A word the person corrected ("it's pronounced…", ADR-111): how it's written, and how it
/// should sound. The Mac keeps the list (`<home>/pronunciations.json`) and sends it in the
/// Settings snapshot, so this phone's own voice says the word the same way the Mac's does.
public struct SayAs: Codable, Sendable, Hashable {
    /// As written: "Julianne".
    public var word: String
    /// How it sounds, in plain letters: "Julian", "KROH-ger".
    public var like: String

    public init(word: String, like: String) {
        self.word = word; self.like = like
    }
}

/// The swap, as `applySayAs` does it on the Mac (`src/core/voice/say-as.ts`): only on the text
/// handed to the voice, never on what's shown. Whole words only, any capitals, the possessive
/// kept ("Julianne's" → "Julian's"), the longest word first so "Harvard Market" wins over
/// "Harvard", all in one pass so one correction never lands inside another's replacement.
public enum SaidRight {
    public static func apply(_ text: String, _ entries: [SayAs]) -> String {
        guard !entries.isEmpty, !text.isEmpty else { return text }
        let key = { (w: String) in w.lowercased().replacingOccurrences(of: "’", with: "'") }
        var like: [String: String] = [:]
        var words: [String] = []
        for e in entries.sorted(by: { $0.word.count > $1.word.count }) {
            let w = e.word.trimmingCharacters(in: .whitespaces)
            guard !w.isEmpty else { continue }
            // The last of two that differ only by apostrophe wins, as in the Mac's Map.
            if like.updateValue(e.like, forKey: key(w)) != nil { continue }
            // Either apostrophe matches either, in one pass over the escaped word.
            words.append(NSRegularExpression.escapedPattern(for: w).map { $0 == "'" || $0 == "’" ? "['’]" : String($0) }.joined())
        }
        guard !words.isEmpty else { return text }
        let pattern = "(?<![\\p{L}\\p{N}])(?:\(words.joined(separator: "|")))(?=(?:['’]s)?(?![\\p{L}\\p{N}]))"
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return text }
        let ns = text as NSString
        var out = ""
        var at = 0
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: at, length: m.range.location - at))
            let found = ns.substring(with: m.range)
            out += like[key(found)] ?? found
            at = m.range.location + m.range.length
        }
        out += ns.substring(from: at)
        return out
    }
}
