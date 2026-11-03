import Foundation

/// A piece of work found by `work:library` (ADR-084): the shelf's piece, with its loop, whether
/// it's new since that loop's last meeting, and the words around a match inside it.
public struct WorkHit: Codable, Sendable, Hashable, Identifiable {
    public var path: String
    public var kind: String
    public var title: String
    public var count: Int?
    public var updatedAt: String
    public var project: String
    public var projectTitle: String
    public var isNew: Bool
    public var snippet: String?

    public var id: String { project + "/" + path }

    public init(path: String, kind: String, title: String, count: Int? = nil, updatedAt: String,
                project: String, projectTitle: String, isNew: Bool, snippet: String? = nil) {
        self.path = path; self.kind = kind; self.title = title; self.count = count; self.updatedAt = updatedAt
        self.project = project; self.projectTitle = projectTitle; self.isNew = isNew; self.snippet = snippet
    }

    /// The shelf's piece, to open in the viewer.
    public var piece: WorkPiece {
        WorkPiece(path: path, kind: kind, title: title, count: count, updatedAt: updatedAt, thumb: nil)
    }
}

/// `work:library`'s answer: at most 40 pieces, best first, and how many matched in all.
public struct WorkLibraryResult: Codable, Sendable, Hashable {
    public var items: [WorkHit]
    public var total: Int

    public init(items: [WorkHit], total: Int) { self.items = items; self.total = total }
}

/// The work search's words (ADR-084), as the Mac's `search-words.ts` has them, so the phone can
/// filter a loop's shelf at once and search what it has kept while the Mac is away. Matches
/// inside the work come from the Mac (`work:library`).
public enum WorkSearch {
    /// What each kind is also called, so "powerpoint" finds decks and "logo" finds pictures.
    public static let kindWords: [String: [String]] = [
        "page": ["page", "pages", "website", "site", "web"],
        "slides": ["slides", "slide", "deck", "decks", "presentation", "powerpoint", "keynote"],
        "doc": ["document", "documents", "doc", "docs", "writeup", "write-up", "brief", "plan"],
        "sheet": ["sheet", "sheets", "spreadsheet", "spreadsheets", "table", "csv", "excel", "numbers"],
        "image": ["image", "images", "picture", "pictures", "logo", "photo", "graphic"],
        "pdf": ["pdf", "pdfs"],
    ]

    /// Lower case, accents and curly quotes folded.
    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .lowercased()
            .replacingOccurrences(of: "\u{2019}", with: "'")
            .replacingOccurrences(of: "\u{2018}", with: "'")
    }

    /// The query's words: at most eight, each up to 40 characters, punctuation trimmed.
    public static func words(_ query: String) -> [String] {
        let trim = CharacterSet(charactersIn: "\"'(),.?!:;")
        return fold(query).split(whereSeparator: \.isWhitespace)
            .map { String($0.trimmingCharacters(in: trim).prefix(40)) }
            .filter { !$0.isEmpty }
            .prefix(8).map { $0 }
    }

    /// How well a piece matches by its title, kind and loop: 0 is no match. Title counts most.
    public static func score(_ words: [String], title: String, kind: String, loop: String = "") -> Int {
        guard !words.isEmpty else { return 1 }
        let t = fold(title)
        let l = fold(loop)
        let kinds = kindWords[kind] ?? [kind]
        var score = 0
        for w in words {
            if t.contains(w) { score += t.hasPrefix(w) || t.contains(" " + w) ? 6 : 4 }
            else if kinds.contains(where: { $0.hasPrefix(w) }) { score += 3 }
            else if l.contains(w) { score += 2 }
            else { return 0 }
        }
        return score
    }

    /// A loop's shelf, filtered by the words, best first; all of it, in order, with none.
    public static func filter(_ pieces: [WorkPiece], query: String, loop: String = "") -> [WorkPiece] {
        let w = words(query)
        guard !w.isEmpty else { return pieces }
        var scored: [(n: Int, p: WorkPiece, s: Int)] = []
        for (n, p) in pieces.enumerated() {
            let s = score(w, title: p.title, kind: p.kind, loop: loop)
            if s > 0 { scored.append((n, p, s)) }
        }
        scored.sort { a, b in a.s != b.s ? a.s > b.s : a.n < b.n }
        return scored.map(\.p)
    }

    /// Changed after the loop's last meeting (both ISO times), or no meeting yet.
    public static func isNew(_ updatedAt: String, since lastMeeting: String?) -> Bool {
        guard let lastMeeting, let at = ISODate.parse(updatedAt), let met = ISODate.parse(lastMeeting) else {
            return lastMeeting == nil
        }
        return at > met
    }

    /// What the phone kept of each loop's shelf, searched while the Mac is away: newest first, or
    /// best match first. `loops` pairs each loop's summary with its last detail.
    public static func local(_ loops: [(LoopSummary, [WorkPiece])], query: String, limit: Int = 40) -> WorkLibraryResult {
        let w = words(query)
        var found: [(hit: WorkHit, score: Int)] = []
        for (loop, work) in loops {
            for p in work {
                let s = score(w, title: p.title, kind: p.kind, loop: loop.title)
                guard s > 0 else { continue }
                found.append((WorkHit(path: p.path, kind: p.kind, title: p.title, count: p.count, updatedAt: p.updatedAt,
                                      project: loop.name, projectTitle: loop.title,
                                      isNew: isNew(p.updatedAt, since: loop.lastMeeting)), s))
            }
        }
        found.sort { a, b in
            if !w.isEmpty, a.score != b.score { return a.score > b.score }
            if a.hit.isNew != b.hit.isNew { return a.hit.isNew }
            return a.hit.updatedAt > b.hit.updatedAt
        }
        return WorkLibraryResult(items: found.prefix(limit).map(\.hit), total: found.count)
    }
}
