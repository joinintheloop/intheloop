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

/// A name as the Mac's voice says it (ADR-143): its CMUdict names layer or hand fixes, as the
/// IPA Apple's voices read, American and British. Sent in the meeting's `names` events.
public struct NameIpa: Codable, Sendable, Hashable {
    /// As written, without a possessive: "Kroger".
    public var word: String
    public var us: String
    public var gb: String
    /// One of the Mac's hand fixes ("IKEA"): said as the name in capitals too, as on the Mac.
    public var fixed: Bool

    public init(word: String, us: String, gb: String, fixed: Bool = false) {
        self.word = word; self.us = us; self.gb = gb; self.fixed = fixed
    }

    static func key(_ w: String) -> String { w.lowercased().replacingOccurrences(of: "’", with: "'") }
}

/// Where the names fall in a sentence as the voice gets it (corrections already swapped in), with
/// the IPA for each: whole words only, any capitals, either apostrophe, a possessive left out of
/// the range ("Kroger's": the IPA on "Kroger", the "'s" said as usual). The app hands each range
/// to `AVSpeechSynthesisIPANotationAttribute`; every Apple English voice measured honours it.
public enum NamesSaid {
    public static func ranges(in text: String, _ names: [NameIpa], british: Bool) -> [(range: NSRange, ipa: String)] {
        guard !names.isEmpty, !text.isEmpty else { return [] }
        var ipa: [String: String] = [:]
        var fixed: Set<String> = []
        var words: [String] = []
        for n in names.sorted(by: { $0.word.count > $1.word.count }) {
            let k = NameIpa.key(n.word)
            guard !k.isEmpty, ipa[k] == nil else { continue }
            ipa[k] = british ? n.gb : n.us
            if n.fixed { fixed.insert(k) }
            words.append(NSRegularExpression.escapedPattern(for: n.word).map { $0 == "'" || $0 == "’" ? "['’]" : String($0) }.joined())
        }
        let pattern = "(?<![\\p{L}\\p{N}])(?:\(words.joined(separator: "|")))(?=(?:['’]s)?(?![\\p{L}\\p{N}]))"
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return [] }
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            let found = ns.substring(with: m.range)
            let k = NameIpa.key(found)
            // "SEO" after the name "Seo": letters, as the Mac says an acronym (its hand fixes aside).
            if isAcronym(found), !fixed.contains(k) { return nil }
            return ipa[k].map { (m.range, $0) }
        }
    }

    /// The Mac's acronym rule (`isAcronym` in names-ipa.ts): short and all capitals, or no vowels.
    static func isAcronym(_ word: String) -> Bool {
        let bare = word.replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "’", with: "")
        if bare.count > 1, bare.count <= 5, bare == bare.uppercased() { return true }
        return bare.lowercased().rangeOfCharacter(from: CharacterSet(charactersIn: "aeiouy")) == nil
    }

    /// The voice reads British IPA unless it's American English (Australian, Irish, Indian and
    /// South African English are non-rhotic too).
    public static func british(language: String) -> Bool {
        language.hasPrefix("en") && language != "en-US"
    }
}
