import Foundation

/// The Voice lab (ADR-073): a developer screen in You › Developer that plays the same three
/// short lines in every voice a meeting on this iPhone could use, side by side, so the owner can
/// hear them and judge. The Mac's natural voices come over the Wi-Fi (`labSpeech`), this
/// iPhone's own from `AVSpeechSynthesizer`, and a Personal Voice when one is allowed.
public enum VoiceLab {
    /// Where a voice is made.
    public enum Kind: String, Codable, Sendable, CaseIterable {
        /// One of the Mac's natural (Kokoro) voices, made there.
        case mac
        /// One of this iPhone's voices.
        case iphone
        /// The person's own Personal Voice, made on this iPhone.
        case personal
    }

    /// How an option is named everywhere (the ratings, the Mac's file, accessibility).
    public static func option(_ kind: Kind, _ id: String) -> String { "\(kind.rawValue):\(id)" }

    /// The three lines: a greeting, a sentence with a number and a name, and a question. The
    /// same lines for every voice, so only the voice differs.
    public static func lines(name: String?) -> [String] {
        let first = name?.split(separator: " ").first.map(String.init).flatMap { $0.isEmpty ? nil : $0 }
        return [
            first.map { "Hi \($0), good to see you again." } ?? "Hi, good to see you again.",
            "Ana's preorder page went live on Tuesday, and 38 people signed up in the first two hours.",
            "Do you want the menu above the opening hours, or should we keep it where it is?",
        ]
    }
}

/// What the person chose and scored in the Voice lab, kept on this iPhone (one JSON value in
/// UserDefaults). The scores also go to the Mac (`voice:rate`) when it says `voice-lab`.
public struct VoicePrefs: Codable, Equatable, Sendable {
    /// 1…5 per option (`VoiceLab.option`).
    public var ratings: [String: Int] = [:]
    /// How long the first line took to arrive from the Mac, per Mac voice, the last time (ms).
    public var firstMs: [String: Int] = [:]
    /// This iPhone's voice for Claude when it reads (an `AVSpeechSynthesisVoice` identifier).
    /// Nil: the best English voice installed.
    public var phoneVoice: String?
    /// The iPhone voice was chosen over the Mac's: it reads every meeting on this iPhone, even
    /// on the Mac's Wi-Fi. Off: the Mac's voice when it can, this one away from home.
    public var phoneAlways = false

    public init() {}

    public static let key = "voiceLab.prefs"

    public static func load(_ defaults: UserDefaults = .standard) -> VoicePrefs {
        guard let data = defaults.data(forKey: key), let p = try? JSONDecoder().decode(VoicePrefs.self, from: data) else {
            return VoicePrefs()
        }
        return p
    }

    public func save(_ defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }

    /// A score from 1 to 5; anything else clears it.
    public mutating func rate(_ option: String, _ stars: Int) {
        ratings[option] = (1...5).contains(stars) ? stars : nil
    }

    /// "Use this voice" on one of this iPhone's voices (or a Personal Voice): it reads always.
    public mutating func usePhoneVoice(_ identifier: String) {
        phoneVoice = identifier
        phoneAlways = true
    }

    /// "Use this voice" on one of the Mac's: the Mac's voice again when it can; the iPhone voice
    /// chosen before stays as the voice away from home.
    public mutating func useMacVoice() {
        phoneAlways = false
    }
}
