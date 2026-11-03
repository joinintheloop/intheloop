import Foundation

// ADR-069: the Outer Loop. A brain dump said on the phone is sorted on the Mac (the phone holds
// no model credential); the review (Keep, Skip, Move) works from either. Codable mirrors of
// `PhoneOuterView`, `PhoneOuterDump` and `PhoneOuterItem` in src/phone/protocol.ts, in the same
// style as Parity.swift: strings that name a choice stay strings, so a newer Mac's still decode.

/// `outer:view`'s answer: the newest dumps that fit a receipt, and where Move can send things.
public struct PhoneOuterView: Codable, Sendable, Hashable {
    /// The quiet offers on empty states, shown until used or dismissed.
    public var offers: Offers
    /// When the set-me-up interview was last done (ISO).
    public var interviewed: String?
    /// Newest first.
    public var dumps: [PhoneOuterDump]
    public var loops: [Loop]
    public var boards: [Board]

    public struct Offers: Codable, Sendable, Hashable {
        public var interview: Bool
        public var dump: Bool
        public init(interview: Bool, dump: Bool) { self.interview = interview; self.dump = dump }
    }

    public struct Loop: Codable, Sendable, Hashable, Identifiable {
        public var name: String
        public var title: String
        public var id: String { name }
        public init(name: String, title: String) { self.name = name; self.title = title }
    }

    /// A moodboard: a loop's (its folder name), or nil for Everything you like.
    public struct Board: Codable, Sendable, Hashable, Identifiable {
        public var key: String?
        public var title: String
        public var id: String { key ?? "" }
        public init(key: String?, title: String) { self.key = key; self.title = title }

        private enum K: String, CodingKey { case key, title }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: K.self)
            key = try c.decodeIfPresent(String.self, forKey: .key)
            title = try c.decode(String.self, forKey: .title)
        }
        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: K.self)
            try c.encode(key, forKey: .key) // null for Everything you like, as the Mac sends it
            try c.encode(title, forKey: .title)
        }
    }

    public init(offers: Offers = .init(interview: false, dump: false), interviewed: String? = nil,
                dumps: [PhoneOuterDump] = [], loops: [Loop] = [], boards: [Board] = []) {
        self.offers = offers; self.interviewed = interviewed; self.dumps = dumps; self.loops = loops; self.boards = boards
    }

    /// Dumps that still want something from the person: sorting, failed, or with items to review
    /// (`toReview` in the Mac's outer-logic.ts).
    public var toReview: [PhoneOuterDump] { dumps.filter { $0.status != PhoneOuterDump.sorted || $0.pending > 0 } }

    /// Items waiting for Keep or Skip, across every dump.
    public var pendingTotal: Int { dumps.reduce(0) { $0 + $1.pending } }

    public func dump(_ id: String) -> PhoneOuterDump? { dumps.first { $0.id == id } }

    /// The view with one dump replaced by the Mac's newer copy (an `outer:decide` answer), or
    /// added at the top when it's new.
    public func replacing(_ d: PhoneOuterDump) -> PhoneOuterView {
        var v = self
        if let i = v.dumps.firstIndex(where: { $0.id == d.id }) { v.dumps[i] = d } else { v.dumps.insert(d, at: 0) }
        return v
    }

    /// A board's name as the review shows it.
    public func boardTitle(_ key: String?) -> String {
        guard let key else { return OuterWords.accountBoard }
        return boards.first { $0.key == key }?.title ?? loops.first { $0.name == key }?.title ?? key
    }

    public func loopTitle(_ name: String?) -> String? {
        guard let name else { return nil }
        return loops.first { $0.name == name }?.title ?? name
    }
}

/// A brain dump or the set-up interview, with what Claude sorted it into.
public struct PhoneOuterDump: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// "dump" or "interview".
    public var kind: String
    /// "mac" or "phone".
    public var from: String
    /// ISO.
    public var at: String
    /// "sorting", "sorted" or "failed".
    public var status: String
    public var error: String?
    /// The start of what was said (≤ 160 characters).
    public var excerpt: String
    /// Items still waiting for Keep or Skip.
    public var pending: Int
    public var items: [PhoneOuterItem]

    public static let sorting = "sorting", sorted = "sorted", failed = "failed"

    public init(id: String, kind: String = "dump", from: String = "phone", at: String, status: String,
                error: String? = nil, excerpt: String, pending: Int, items: [PhoneOuterItem]) {
        self.id = id; self.kind = kind; self.from = from; self.at = at; self.status = status
        self.error = error; self.excerpt = excerpt; self.pending = pending; self.items = items
    }

    public var isSorting: Bool { status == Self.sorting }
    public var isFailed: Bool { status == Self.failed }
    public var date: Date? { ISODate.parse(at) }

    /// The items in the review's order, a group per destination (About you, remember,
    /// moodboards, loops, new loops); a destination this app doesn't know goes last.
    public var groups: [(dest: String, items: [PhoneOuterItem])] {
        let known = OuterDest.allCases.map(\.rawValue)
        let order = known + items.map(\.dest).filter { !known.contains($0) }.uniqued()
        return order.compactMap { d in
            let these = items.filter { $0.dest == d }
            return these.isEmpty ? nil : (d, these)
        }
    }

    /// "Your brain dump", as the Mac's review calls it.
    public var name: String {
        kind == "interview" ? "Your set-up interview" : "Your brain dump"
    }
}

/// One sorted proposal. Nothing is written until it's kept.
public struct PhoneOuterItem: Codable, Sendable, Hashable, Identifiable {
    /// "p1", "p2"…
    public var id: String
    /// about, memory, pin, note or loop (`OuterDest`).
    public var dest: String
    public var text: String
    /// Why Claude put it here, in plain words.
    public var why: String
    /// pending, kept or skipped.
    public var state: String
    /// memory: "do" (how you like to work) or "dont".
    public var memoryKind: String?
    /// pin: a loop's board, or nil for Everything you like.
    public var board: String?
    /// pin: note, quote, color or link.
    public var pinKind: String?
    public var url: String?
    /// pin: "#rrggbb".
    public var color: String?
    /// pin: a short caption; loop: its name as the person would say it.
    public var title: String?
    /// note: the loop it's for.
    public var loop: String?
    /// What keeping it did, in words.
    public var result: String?

    public static let pending = "pending", kept = "kept", skipped = "skipped"

    public init(id: String, dest: String, text: String, why: String, state: String = PhoneOuterItem.pending,
                memoryKind: String? = nil, board: String? = nil, pinKind: String? = nil, url: String? = nil,
                color: String? = nil, title: String? = nil, loop: String? = nil, result: String? = nil) {
        self.id = id; self.dest = dest; self.text = text; self.why = why; self.state = state
        self.memoryKind = memoryKind; self.board = board; self.pinKind = pinKind; self.url = url
        self.color = color; self.title = title; self.loop = loop; self.result = result
    }

    public var isPending: Bool { state == Self.pending }
    public var isKept: Bool { state == Self.kept }
    public var isSkipped: Bool { state == Self.skipped }
    public var destination: OuterDest? { OuterDest(rawValue: dest) }

    /// Where it goes now, as the Move menu marks it.
    public var whereTo: OuterMoveTo? {
        switch destination {
        case .about: .about
        case .loop: .loop
        case .memory: .memory(memoryKind == "dont" ? .dont : .do)
        case .pin: .pin(board: board)
        case .note: loop.map { .note(loop: $0) }
        case nil: nil
        }
    }
}

/// Where a sorted piece goes.
public enum OuterDest: String, CaseIterable, Sendable, Hashable {
    case about, memory, pin, note, loop

    /// The review's group heading (`DEST_LABEL` in src/core/outer/shared.ts).
    public var label: String {
        switch self {
        case .about: "About you"
        case .memory: "For Claude to remember"
        case .pin: "For a moodboard"
        case .note: "For a loop"
        case .loop: "New loops to start"
        }
    }

    /// What Keep does, said before it's tapped (`DEST_KEEP`).
    public var keep: String {
        switch self {
        case .about: "Adds this to About me."
        case .memory: "Claude remembers this in every loop."
        case .pin: "Pins this on the moodboard."
        case .note: "Tells Claude in this loop, like a note between meetings."
        case .loop: "Starts this loop. Its first meeting checks the details with you."
        }
    }
}

public enum OuterWords {
    /// The account's moodboard (`ACCOUNT_BOARD`).
    public static let accountBoard = "Everything you like"
    /// A brain dump's longest (`DUMP_MAX`).
    public static let dumpMax = 12_000
    /// One proposal's words at most, and an edit's (`PROPOSAL_MAX`).
    public static let proposalMax = 600

    /// The most words a suggestion may carry where it goes (`destLimit`): a memory 300, a link's
    /// or color's note 500, anything else `proposalMax`.
    public static func limit(dest: String, pinKind: String?) -> Int {
        if dest == "memory" { return 300 }
        if dest == "pin", pinKind == "link" || pinKind == "color" { return 500 }
        return proposalMax
    }
}

/// Where Move sends a proposal (`OuterMoveTo`).
public enum OuterMoveTo: Sendable, Hashable {
    case about
    case loop
    case memory(MemoryKind)
    case pin(board: String?)
    case note(loop: String)

    public enum MemoryKind: String, Sendable, Hashable { case `do`, dont }

    /// Exactly the Mac's shape (its schema is strict: no extra fields).
    public var json: JSONValue {
        switch self {
        case .about: ["dest": "about"]
        case .loop: ["dest": "loop"]
        case let .memory(k): ["dest": "memory", "memoryKind": .string(k.rawValue)]
        case let .pin(board): ["dest": "pin", "board": board.map(JSONValue.string) ?? .null]
        case let .note(loop): ["dest": "note", "loop": .string(loop)]
        }
    }
}

/// What Keep, Skip and Move send: `outer:decide`'s third argument (`OuterDecision`).
public enum OuterDecision: Sendable, Hashable {
    /// `text`: the words changed before keeping them.
    case keep(text: String? = nil)
    /// New words, not kept yet: to shorten one before moving it somewhere with a smaller limit.
    case edit(text: String)
    case skip
    case undoSkip
    case move(OuterMoveTo)

    /// Exactly the Mac's shape (its schema is strict: no extra fields).
    public var json: JSONValue {
        switch self {
        case let .keep(text?): ["action": "keep", "text": .string(text)]
        case .keep(nil): ["action": "keep"]
        case let .edit(text): ["action": "edit", "text": .string(text)]
        case .skip: ["action": "skip"]
        case .undoSkip: ["action": "undo-skip"]
        case let .move(to): ["action": "move", "to": to.json]
        }
    }

    /// Reads one back (the fixture Mac): nil for anything the Mac's schema would refuse.
    public init?(json v: JSONValue) {
        guard let o = v.object, let action = o["action"]?.string else { return nil }
        switch action {
        case "keep":
            guard Set(o.keys).isSubset(of: ["action", "text"]) else { return nil }
            if let t = o["text"] {
                guard let s = t.string, s.count <= OuterWords.proposalMax else { return nil }
                self = .keep(text: s)
            } else { self = .keep() }
        case "edit":
            guard o.count == 2, let s = o["text"]?.string, !s.isEmpty, s.count <= OuterWords.proposalMax else { return nil }
            self = .edit(text: s)
        case "skip", "undo-skip":
            guard o.count == 1 else { return nil }
            self = action == "skip" ? .skip : .undoSkip
        case "move":
            guard o.count == 2, let to = o["to"]?.object, let dest = to["dest"]?.string else { return nil }
            switch dest {
            case "about", "loop":
                guard to.count == 1 else { return nil }
                self = .move(dest == "about" ? .about : .loop)
            case "memory":
                guard to.count == 2, let k = to["memoryKind"]?.string.flatMap(OuterMoveTo.MemoryKind.init(rawValue:)) else { return nil }
                self = .move(.memory(k))
            case "pin":
                guard to.count == 2, let b = to["board"] else { return nil }
                if b == .null { self = .move(.pin(board: nil)) } else if let s = b.string { self = .move(.pin(board: s)) } else { return nil }
            case "note":
                guard to.count == 2, let l = to["loop"]?.string else { return nil }
                self = .move(.note(loop: l))
            default: return nil
            }
        default: return nil
        }
    }
}

extension Array where Element: Hashable {
    fileprivate func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
