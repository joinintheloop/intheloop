import Foundation

/// What to pin first on a loop's empty moodboard, from the kind of loop it is and its goal: the
/// loop page's empty strip shows three as ghost cards, so a person who has never made a moodboard
/// knows what one is for. The Mac's loop page says the same (`moodIdeas` in landing-logic.ts).
public struct MoodIdea: Sendable, Hashable, Identifiable {
    public enum Kind: String, Sendable { case photo, link, color, note }
    public var kind: Kind
    public var text: String
    public var id: String { text }

    public init(_ kind: Kind, _ text: String) {
        self.kind = kind
        self.text = text
    }
}

public enum MoodIdeas {
    /// Three ideas for a loop: its template (`LoopSummary.loop`) when it has one, else what its
    /// goal sounds like, else the general three.
    public static func forLoop(type: String?, goal: String, title: String = "") -> [MoodIdea] {
        let kind = type.flatMap { $0 == "open" ? nil : $0 } ?? guess(from: "\(title) \(goal)")
        return ideas[kind ?? ""] ?? general
    }

    /// The loop type the words sound like, or nil. Whole words, so "brand" isn't "brandy".
    static func guess(from words: String) -> String? {
        let w = Set(words.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init))
        let has = { (list: [String]) in list.contains { w.contains($0) } }
        if has(["logo", "brand", "branding", "identity", "packaging"]) { return "brand" }
        if has(["site", "website", "page", "landing", "shop", "store", "app"]) { return "website" }
        if has(["wedding", "party", "birthday", "event", "trip", "launch", "dinner", "celebration"]) { return "event" }
        if has(["investor", "investors", "board", "update", "deck", "pitch"]) { return "board" }
        if has(["model", "budget", "forecast", "pricing", "numbers"]) { return "financial-model" }
        if has(["run", "running", "10k", "marathon", "fitness", "habit", "career", "coach", "coaching"]) { return "coaching" }
        if has(["learn", "learning", "language", "guitar", "piano", "painting", "garden", "hobby"]) { return "hobby" }
        if has(["business", "bakery", "cafe", "café", "studio", "customers", "startup"]) { return "business" }
        return nil
    }

    static let general: [MoodIdea] = [
        .init(.photo, "A photo of something with the feel you want"),
        .init(.link, "A site you like the look of"),
        .init(.color, "A colour, or a word on the mood"),
    ]

    static let ideas: [String: [MoodIdea]] = [
        "website": [
            .init(.link, "Sites you like the look of"),
            .init(.photo, "Photos of your place or your work"),
            .init(.color, "Your logo or colours, if you have them"),
        ],
        "brand": [
            .init(.photo, "Logos and signs you admire"),
            .init(.color, "Colours that feel like you"),
            .init(.link, "Brands with the feel you want"),
        ],
        "event": [
            .init(.photo, "Venues, tables or flowers you love"),
            .init(.photo, "Invitations you like"),
            .init(.color, "Colours for the day"),
        ],
        "business": [
            .init(.link, "Shops or brands you admire"),
            .init(.photo, "Photos of what you make or sell"),
            .init(.color, "Your logo or colours"),
        ],
        "coaching": [
            .init(.photo, "A picture of where you want to get to"),
            .init(.note, "A quote that keeps you going"),
            .init(.link, "Plans or apps you like the look of"),
        ],
        "hobby": [
            .init(.photo, "Work by people you\u{2019}d love to learn from"),
            .init(.link, "Videos or guides that clicked"),
            .init(.note, "What you want to make first"),
        ],
        "board": [
            .init(.link, "Updates or decks you like reading"),
            .init(.color, "Your brand colours"),
            .init(.note, "What your investors care about most"),
        ],
        "financial-model": [
            .init(.link, "Sheets or reports you find easy to read"),
            .init(.color, "Your brand colours"),
            .init(.note, "The numbers you watch most"),
        ],
    ]
}
