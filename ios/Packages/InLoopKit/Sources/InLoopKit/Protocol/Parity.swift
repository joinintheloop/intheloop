import Foundation

// ADR-067: what the phone needs to do everything the Mac window does (docs/phone/PARITY.md).
// Codable mirrors of the parity types in src/phone/protocol.ts. Optional where the Mac may leave
// a field out; unknown fields are ignored, so the Mac can add some within a version. Strings
// that name a choice (a pin's kind, a role) stay strings, so a newer Mac's values still decode.

// MARK: - A loop, in detail (fields of `LoopSnapshot`)

/// One of the charter's choices: a role, a step size, or what the person decides.
public struct PhoneChoice: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var label: String
    public var line: String
    /// For a role: the step size and involvement it brings.
    public var step: String?
    public var involve: String?
}

/// The loop charter: how Claude works with you, and each part, as the Mac keeps it.
public struct PhoneCharter: Codable, Sendable, Hashable {
    public var role: String
    public var step: String
    public var involve: String
    /// The person picked the role, or it's still a suggestion.
    public var roleChosen: Bool
    public var parts: [Part]
    public var startedFrom: StartedFrom?

    public struct Part: Codable, Sendable, Hashable, Identifiable {
        public var field: String
        public var heading: String
        public var hint: String
        public var group: String
        public var text: String
        public var id: String { field }
    }

    /// Where the loop came from: "starting-point", "past-work" or "idea". `draft`: the charter
    /// is still that draft ("check it").
    public struct StartedFrom: Codable, Sendable, Hashable {
        public var kind: String
        public var name: String?
        public var repo: String?
        public var draft: Bool
    }
}

/// The loop's plan: phases and their tasks.
public struct LoopPlan: Codable, Sendable, Hashable {
    public var title: String
    public var goal: String
    public var phases: [Phase]

    public struct Phase: Codable, Sendable, Hashable {
        public var title: String
        public var tasks: [Task]
    }

    public struct Task: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var text: String
        /// todo, doing, done, blocked, dropped.
        public var status: String
        public var isDone: Bool { status == "done" }
    }
}

/// A decision made in a meeting.
public struct PhoneDecision: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var text: String
    public var meeting: String?
}

/// A note left on the work, and whether Claude built it: open, queued, done or dropped.
public struct PhoneFeedback: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var text: String
    public var state: String
    public var meeting: String?
}

/// The latest Google copy of a piece of work.
public struct PhoneExport: Codable, Sendable, Hashable {
    public var path: String
    /// "Google Docs", "Google Sheets" or "Google Slides".
    public var app: String
    public var url: String
    public var exportedAt: String
}

// MARK: - The work at phone width (phase C: `work:view`, `work:point`)

/// One part of one page of a piece of work, as the Mac pictured it at phone width. A deck is a
/// page per slide (its phone card); a long page, document or sheet is cut into pages about a
/// screen and a half tall; an image is one. Through Connect a page comes in several parts
/// (≤ 30 KB each), on the Wi-Fi in one: ask for each with `[project, path, { page, part }]`.
public struct WorkView: Codable, Sendable, Hashable {
    public var path: String
    public var kind: String
    public var title: String
    /// Changes when the piece changes: `work:point` sends it back, and the cache keys on it.
    public var version: String
    /// From 1.
    public var page: Int
    public var pages: Int
    /// The page in CSS points at phone width (390 wide).
    public var width: Int
    public var height: Int
    public var parts: Int
    public var part: Part
    /// A PDF: only its first page is shown.
    public var firstOnly: Bool?
    /// On the last page: the piece goes on past what a picture can hold.
    public var cut: Bool?

    public struct Part: Codable, Sendable, Hashable {
        /// From 0.
        public var index: Int
        /// Where it sits in the page, CSS points.
        public var top: Int
        public var height: Int
        /// A JPEG data URL.
        public var jpeg: String
        public var data: Data? { DataURL.bytes(jpeg) }
    }

    public var isDeck: Bool { kind == "slides" || kind == "deck" }
}

/// The element under a tap on a work view (`work:point`), as `work:note`'s anchor.
public struct WorkPoint: Codable, Sendable, Hashable {
    /// JSON for `work:note`'s third argument.
    public var anchor: String
    public var box: Box
    public var text: String

    public struct Box: Codable, Sendable, Hashable {
        public var x: Double
        public var y: Double
        public var w: Double
        public var h: Double
    }

    public init(anchor: String, box: Box, text: String) {
        self.anchor = anchor; self.box = box; self.text = text
    }

    /// What the phone can say about a spot without the Mac (asleep, on a cached view): the page
    /// (a deck's slide) and how far down, 0...1. No element: the note isn't "pinned".
    public static func roughAnchor(path: String, deck: Bool, page: Int, depth: Double) -> String {
        var o: [String: JSONValue] = ["page": .string(deck ? "\(path)#\(page)" : path),
                                      "scroll": .number((min(1, max(0, depth)) * 100).rounded() / 100)]
        o["pinned"] = .bool(false)
        let data = (try? Wire.encoder().encode(JSONValue.object(o))) ?? Data("{}".utf8)
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

// MARK: - Moodboards

/// A pin on a moodboard.
public struct PhonePin: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// image, link, note, quote, color, file.
    public var kind: String
    public var title: String?
    public var why: String?
    public var text: String?
    public var url: String?
    /// article, news, video, product, place, page.
    public var linkKind: String?
    public var color: String?
    public var name: String?
    /// you, claude or phone.
    public var addedBy: String
    public var addedAt: String
    /// It has a picture: in `thumb` when it fit, else ask with `phone:pin`.
    public var picture: Bool?
    public var thumb: String?
    /// A link's preview (ADR-068): what its page says about itself, and its picture's size.
    public var preview: Preview?
    public var filed: Filed?
    public var inheritedFrom: Inherited?

    public struct Preview: Codable, Sendable, Hashable {
        /// `og:site_name`: "The New York Times".
        public var site: String?
        public var description: String?
        public var w: Int?
        public var h: Int?

        public init(site: String? = nil, description: String? = nil, w: Int? = nil, h: Int? = nil) {
            self.site = site
            self.description = description
            self.w = w
            self.h = h
        }
    }

    public struct Filed: Codable, Sendable, Hashable {
        public var by: String
        public var reason: String?
        public var at: String
    }

    public struct Inherited: Codable, Sendable, Hashable {
        public var key: String
        public var title: String
    }

    public var hasPicture: Bool { picture == true }
    public var thumbData: Data? { DataURL.bytes(thumb) }
}

/// A save waiting in the inbox, or filed lately (then `board`, `by`, `reason` say where and why).
public struct MoodInboxItem: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var kind: String
    public var title: String?
    public var savedAt: String?
    public var from: String
    /// Filed: the loop, or nil for the account's board.
    public var board: String?
    public var boardTitle: String?
    public var by: String?
    public var reason: String?
    public var at: String?
    /// Where the person moved it: a loop, or nil for the account's board. Only when `wasMoved`.
    public var movedTo: String?
    /// The person moved it after Claude filed it (`movedTo` was sent, even as null).
    public var wasMoved: Bool = false

    private enum CodingKeys: String, CodingKey { case id, kind, title, savedAt, from, board, boardTitle, by, reason, at, movedTo }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        savedAt = try c.decodeIfPresent(String.self, forKey: .savedAt)
        from = try c.decode(String.self, forKey: .from)
        board = try c.decodeIfPresent(String.self, forKey: .board)
        boardTitle = try c.decodeIfPresent(String.self, forKey: .boardTitle)
        by = try c.decodeIfPresent(String.self, forKey: .by)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        wasMoved = c.contains(.movedTo)
        movedTo = try c.decodeIfPresent(String.self, forKey: .movedTo)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(kind, forKey: .kind)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(savedAt, forKey: .savedAt)
        try c.encode(from, forKey: .from)
        try c.encodeIfPresent(board, forKey: .board)
        try c.encodeIfPresent(boardTitle, forKey: .boardTitle)
        try c.encodeIfPresent(by, forKey: .by)
        try c.encodeIfPresent(reason, forKey: .reason)
        try c.encodeIfPresent(at, forKey: .at)
        if wasMoved { try c.encode(movedTo, forKey: .movedTo) }
    }
}

/// The Moodboard tab: every board, and the save inbox.
public struct MoodboardsSnapshot: Codable, Sendable, Hashable {
    public var boards: [Board]
    public var inbox: Inbox

    public struct Board: Codable, Sendable, Hashable, Identifiable {
        /// nil: the account's, "Everything you like".
        public var key: String?
        public var title: String
        /// account, loop or sub.
        public var level: String
        public var parent: String?
        public var count: Int
        /// Connect only: the board's snapshot document.
        public var cloudId: String?
        public var cover: String?
        /// When its pins last changed: a cached board older than this is out of date.
        public var updatedAt: String?

        public var id: String { key ?? "" }
        public var coverData: Data? { DataURL.bytes(cover) }
    }

    public struct Inbox: Codable, Sendable, Hashable {
        public var waiting: [MoodInboxItem]
        public var filed: [MoodInboxItem]
        public var sorting: Bool
        public var error: String?
    }
}

/// One moodboard, open.
public struct BoardSnapshot: Codable, Sendable, Hashable {
    public var key: String?
    public var title: String
    public var level: String
    /// Newest first.
    public var pins: [PhonePin]
    /// A sub-loop's: its loop's pins, after its own.
    public var fromAbove: [PhonePin]?
    /// Pins left out to fit.
    public var more: Int?
    public var summary: Summary?
    /// Claude is reading it now.
    public var reading: Bool?
    public var words: [Words]
    public var inherits: [Inherit]

    /// "What this moodboard says".
    public struct Summary: Codable, Sendable, Hashable {
        public var oneLine: String
        public var style: String
        public var palette: [String]
        public var references: String
        public var avoid: String
        public var at: String
        public var due: Bool
    }

    public struct Words: Codable, Sendable, Hashable {
        public var label: String
        public var lines: [String]
    }

    public struct Inherit: Codable, Sendable, Hashable {
        public var key: String?
        public var title: String
        public var count: Int
    }
}

/// A pin's picture, larger (`phone:pin`).
public struct PinPicture: Codable, Sendable, Hashable {
    public var id: String
    /// A JPEG data URL.
    public var jpeg: String
    public var data: Data? { DataURL.bytes(jpeg) }
}

// MARK: - The catalog (the New loop sheet)

public struct PhoneStarter: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var label: String
    public var blurb: String
    public var author: String?
    /// shipped, or personal (the person's own loop types).
    public var source: String
    public var lengthMinutes: Int
    public var frequency: String
    public var role: Role?
    public var deliverable: String?
    public var promise: String?
    public var after: String?

    public struct Role: Codable, Sendable, Hashable {
        public var id: String
        public var label: String
        public var step: String
    }

    /// The open loop: From scratch.
    public var isFromScratch: Bool { id == "open" }
}

/// A featured starting point (ADR-065).
public struct PhoneFeatured: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var repo: String
    public var name: String
    public var promise: String
    public var after: String?
    public var picture: String?
    public var reviewed: Reviewed

    public struct Reviewed: Codable, Sendable, Hashable {
        public var by: String
        public var date: String
    }
}

/// What a new loop can start from, and the charter's choices.
public struct CatalogSnapshot: Codable, Sendable, Hashable {
    public var starters: [PhoneStarter]
    public var featured: [PhoneFeatured]
    public var choices: Choices
    /// Claude Code has worked in folders on the Mac ("From past work" has something).
    public var pastWork: Bool?

    public struct Choices: Codable, Sendable, Hashable {
        public var roles: [PhoneChoice]
        public var steps: [PhoneChoice]
        public var involves: [PhoneChoice]
    }
}

/// A starting point's review, for the review card (`starting:review`).
public struct PhoneStartingReview: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// featured or link.
    public var tier: String
    public var source: Source
    public var reviewed: PhoneFeatured.Reviewed?
    public var name: String
    public var promise: String
    public var after: String?
    public var `for`: String?
    public var license: License
    public var role: PhoneStarter.Role?
    public var kept: Kept
    /// What was taken out before anything was copied, and why. Older Macs leave it out.
    public var removed: [Removed]? = nil
    public var warnings: [Warning]
    public var charter: [String: String]
    public var kickoff: [String]
    /// It can't be used at all, and why.
    public var refused: String?

    public struct Source: Codable, Sendable, Hashable {
        public var owner: String
        public var repo: String
        public var url: String
        public var stars: Int?
        public var updatedAt: String?
        public var description: String?
    }

    public struct License: Codable, Sendable, Hashable {
        public var name: String
        public var kind: String
    }

    public struct Kept: Codable, Sendable, Hashable {
        public var files: Int
        public var work: [String]
        public var pictures: Int
    }

    public struct Removed: Codable, Sendable, Hashable {
        public var why: String
        /// Paths inside the starting point's repo, never on the Mac.
        public var paths: [String]
        public var count: Int
        public var more: Int
    }

    public struct Warning: Codable, Sendable, Hashable {
        /// stop, warn or note.
        public var level: String
        public var title: String
        public var detail: String
    }
}

// MARK: - Settings (the You tab)

/// A paired phone as the Mac lists it.
public struct PhoneListed: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// As the Mac shows it: its rename, else the phone's nickname.
    public var name: String
    /// What the phone calls itself, when the Mac renamed it.
    public var nickname: String?
    public var renamed: Bool?
    public var pairedAt: String
    public var lastSeen: String?
    public var connected: Bool
    public var away: Bool
}

public struct SettingsSnapshot: Codable, Sendable, Hashable {
    public var mac: String
    public var me: Me
    public var aboutMe: String
    /// Send it back with `brain:set`, so an edit never overwrites a newer one from the Mac.
    public var aboutMeRev: String
    public var memories: [Memory]
    public var loops: [Loop]
    public var voice: Voice
    public var phones: [PhoneListed]
    public var connect: Connect

    public struct Me: Codable, Sendable, Hashable { public var name: String }

    public struct Memory: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        /// do or dont.
        public var kind: String
        public var text: String
        public var from: String
        /// The learned preference behind it, if any: Undo after a forget sends it back.
        public var key: String?
        public var value: String?
    }

    public struct Loop: Codable, Sendable, Hashable, Identifiable {
        public var name: String
        public var title: String
        public var leftOut: Bool
        public var id: String { name }
    }

    public struct Voice: Codable, Sendable, Hashable {
        /// always or push-to-talk.
        public var listening: String
        public var speak: Bool
        public var talk: Bool
        public var claude: String
        public var presenter: String?
        public var naturalReady: Bool
        public var voices: [Option]
        /// ADR-076: the model that hosts meetings, and the choices. Absent from an older Mac,
        /// which can't take `host` in `voice:set`, so the phone offers the choice only with them.
        public var host: String?
        public var hosts: [Option]?
        /// ADR-111: words the person corrected and how each is said; this phone's own voice
        /// swaps them in (`SaidRight`). Absent from an older Mac.
        public var says: [SayAs]?

        public struct Option: Codable, Sendable, Hashable, Identifiable {
            public var id: String
            public var name: String
            public var blurb: String
        }
    }

    public struct Connect: Codable, Sendable, Hashable {
        public var on: Bool
        public var running: Bool
        public var lastSync: String?
    }
}

// MARK: - The phone's name

/// `phone:hello`'s argument: what this phone calls itself.
public struct PhoneIntro: Codable, Sendable, Hashable {
    public var name: String
    public var model: String?
    public var app: String?
    /// Goes up each time the nickname changes, so an older hello never undoes a newer one.
    public var rev: Int?

    public init(name: String, model: String? = nil, app: String? = nil, rev: Int? = nil) {
        self.name = name; self.model = model; self.app = app; self.rev = rev
    }
}

/// `phone:hello`'s answer: this phone as the Mac knows it.
public struct PhoneWelcome: Codable, Sendable, Hashable {
    public var id: String
    /// How the Mac shows it: the Mac's rename wins there.
    public var name: String
    public var nickname: String
    public var renamedOnMac: Bool
}

/// Through Connect a read answers where its snapshot is; the phone reads that document.
public struct SnapshotPointer: Codable, Sendable, Hashable {
    public var snapshot: Ref

    public struct Ref: Codable, Sendable, Hashable {
        public var name: String
        public var board: String?
        public var project: String?
    }
}

/// A `data:` URL's bytes.
public enum DataURL {
    public static func bytes(_ s: String?) -> Data? {
        guard let s, s.hasPrefix("data:"), let comma = s.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(s[s.index(after: comma)...]))
    }
}
