import Foundation

/// Something saved for a moodboard: a picture, a link or a few words, with an optional "why I
/// saved this" and where it should go (ADR-057). The phone sends it as `moodboard:save`'s one
/// argument; the Mac writes it to `~/InTheLoop/moodboard/inbox/<id>.json` once, and its own
/// moodboard code files it (the shape is the round-3 save-inbox contract, minus `v`, `id` and
/// `savedAt`, which the Mac adds).
public struct MoodboardSave: Codable, Sendable, Hashable {
    public enum From: String, Codable, Sendable, Hashable {
        /// Saved inside the app (the Save button, a loop's page).
        case phone
        /// Saved from another app through the share sheet.
        case share
    }

    public enum Kind: String, Codable, Sendable, Hashable { case image, link, text }

    /// Where it goes. `.sort` is "Sort it for me": the Mac's Claude picks the moodboard.
    public enum Target: Sendable, Hashable {
        case sort
        /// "Everything": the account's moodboard, shared by every loop.
        case account
        case loop(String, sub: String? = nil)

        public var project: String? { if case let .loop(p, _) = self { return p }; return nil }
    }

    public var from: From
    public var target: Target
    public var kind: Kind
    public var url: String?
    public var title: String?
    public var text: String?
    /// Why the person saved it, in their words.
    public var note: String?
    /// The picture, as base64 JPEG (at most `SaveLimits.imageBytes` before encoding). Only on
    /// the wire: the outbox keeps the bytes in a file beside it, not in its JSON.
    public var image: String?

    public init(from: From, target: Target = .sort, kind: Kind, url: String? = nil, title: String? = nil,
                text: String? = nil, note: String? = nil, image: String? = nil) {
        self.from = from; self.target = target; self.kind = kind; self.url = url; self.title = title
        self.text = text; self.note = note; self.image = image
    }

    private enum K: String, CodingKey { case from, target, kind, url, title, text, note, image }
    private enum T: String, CodingKey { case project, sub, account }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        from = try c.decode(From.self, forKey: .from)
        kind = try c.decode(Kind.self, forKey: .kind)
        url = try c.decodeIfPresent(String.self, forKey: .url)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        image = try c.decodeIfPresent(String.self, forKey: .image)
        if (try? c.decodeNil(forKey: .target)) ?? true {
            target = .sort
        } else {
            let t = try c.nestedContainer(keyedBy: T.self, forKey: .target)
            if let p = try t.decodeIfPresent(String.self, forKey: .project) {
                target = .loop(p, sub: try t.decodeIfPresent(String.self, forKey: .sub))
            } else if try t.decodeIfPresent(Bool.self, forKey: .account) == true {
                target = .account
            } else {
                target = .sort
            }
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        try c.encode(from, forKey: .from)
        try c.encode(kind, forKey: .kind)
        // "Sort it for me" is an explicit null, as the contract writes it.
        switch target {
        case .sort: try c.encodeNil(forKey: .target)
        case .account:
            var t = c.nestedContainer(keyedBy: T.self, forKey: .target)
            try t.encode(true, forKey: .account)
        case let .loop(p, sub):
            var t = c.nestedContainer(keyedBy: T.self, forKey: .target)
            try t.encode(p, forKey: .project)
            try t.encodeIfPresent(sub, forKey: .sub)
        }
        try c.encodeIfPresent(url, forKey: .url)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(text, forKey: .text)
        try c.encodeIfPresent(note, forKey: .note)
        try c.encodeIfPresent(image, forKey: .image)
    }

    /// Trimmed, cut to the limits, empty fields dropped. Nil when there's nothing to save.
    public func cleaned() -> MoodboardSave? {
        // The Mac counts UTF-16 units (JavaScript's length), so an emoji is two; cut on whole characters.
        func clip(_ s: String?, _ max: Int) -> String? {
            guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
            guard t.utf16.count > max else { return t }
            var out = "", used = 0
            for c in t {
                let n = c.utf16.count
                if used + n > max { break }
                out.append(c); used += n
            }
            return out
        }
        var out = self
        out.url = clip(url, SaveLimits.url)
        out.title = clip(title, SaveLimits.title)
        out.text = clip(text, SaveLimits.text)
        out.note = clip(note, SaveLimits.note)
        switch kind {
        case .link: if out.url == nil || URL(string: out.url!)?.scheme == nil { return nil }
        case .text: if out.text == nil { return nil }
        case .image: break // the picture travels beside it (see `Outbox`)
        }
        return out
    }

    /// The call that carries it (`moodboard:save`), with `id` as its command id: every retry
    /// sends this id, so the Mac writes it to the inbox once.
    public func envelope(id: String = PhoneEnvelope.newId(), at date: Date = .now) throws -> PhoneEnvelope {
        .call(PhoneMethod.moodboardSave, [try JSONValue.from(self)], id: id, at: date)
    }

    /// Reads the save back out of a `moodboard:save` call.
    public static func from(_ envelope: PhoneEnvelope) -> MoodboardSave? {
        guard let call = envelope.call, call.method == PhoneMethod.moodboardSave, let arg = call.args.first else { return nil }
        return try? arg.decode(MoodboardSave.self)
    }
}

/// Sizes a save must fit. The picture's limit is the contract's; the text limits keep a link or
/// a note well inside one Connect command (about 48 KB once sealed, ADR-057).
public enum SaveLimits {
    /// The JPEG itself, before base64.
    public static let imageBytes = 1_500_000
    /// The longest side a saved picture keeps (plenty for a moodboard tile, and for Claude).
    public static let imagePixels = 2048
    // The Mac's limits (`PhoneSave` in src/core/moodboard/contract.ts).
    public static let url = 2000
    public static let title = 300
    public static let text = 5000
    public static let note = 500
    /// One sealed Connect command (`sealedOk(…, 'command', 65536)` in firebase/firestore.rules).
    public static let connectCommand = 65_536
    /// One call to the Mac's Wi-Fi bridge (`MAX_V2_BODY` in src/phone/bridge.ts).
    public static let lanCall = 2_200_000
    /// A picture held for the Wi-Fi this long goes through Connect after all, made small
    /// enough for one command (ADR-057): a Mac that's never on the phone's Wi-Fi still gets it.
    public static let holdForWiFi: TimeInterval = 24 * 3600

    /// The most picture bytes a save can carry through Connect, given the rest of its envelope.
    public static func relayImageBytes(envelopeWithoutImage bytes: Int) -> Int {
        // Plaintext room in one sealed command, less the envelope and `,"image":""`, as base64.
        let room = (connectCommand / 4) * 3 - 16 - bytes - 16
        return max(0, room / 4 * 3)
    }
}

/// What the Mac said it did with a save, from `moodboard:save`'s result (or what the phone
/// knows already, when the person chose the moodboard).
public struct SaveFiling: Sendable, Hashable {
    /// The moodboard's name for people: a loop's title, or "Everything".
    public var board: String
    /// Claude sorted it (rather than the person choosing).
    public var byClaude: Bool
    /// Claude's one-line reason, when it sorted.
    public var reason: String?

    /// It's on the account's moodboard, the one every loop shares.
    public var account: Bool = false

    public init(board: String, byClaude: Bool, reason: String? = nil, account: Bool = false) {
        self.board = board; self.byClaude = byClaude; self.reason = reason; self.account = account
    }

    /// The Mac's word that it filed a save (an event, or Today's list).
    public init(_ f: MoodboardFiled) {
        self.init(board: f.boardTitle, byClaude: f.by == "claude", reason: f.reason.isEmpty ? nil : f.reason,
                  account: f.board == nil)
    }

    /// Filings the Mac announced in an envelope, by inbox id: `moodboard-filed` events as they
    /// happen (Wi-Fi), and Today's `moodboardFiled` (Connect, or a phone that was away).
    public static func announced(in env: PhoneEnvelope) -> [String: SaveFiling] {
        var out: [String: SaveFiling] = [:]
        if case let .home(h)? = env.snapshot?.content {
            for f in h.moodboardFiled ?? [] { out[f.id] = SaveFiling(f) }
        }
        for e in env.events?.events ?? [] where e.type == "moodboard-filed" {
            if let f = try? e.raw.decode(MoodboardFiled.self) { out[f.id] = SaveFiling(f) }
        }
        return out
    }

    /// Reads a filing out of the Mac's answer. Lenient on purpose: the Mac may file now (and
    /// say where), or only later (then there's nothing here, and the phone says "On its way").
    ///
    ///     { "filed": { "title": "Crumb and Co", "project": "crumb", "by": "claude", "reason": "…" } }
    ///     { "filed": { "account": true, "by": "you" } }
    public static func from(result: JSONValue?, titles: [String: String] = [:]) -> SaveFiling? {
        guard let f = result?["filed"], f.object != nil else { return nil }
        let by = f["by"]?.string ?? f["sortedBy"]?.string
        let reason = f["reason"]?.string
        let board: String
        if let t = f["title"]?.string ?? f["board"]?.string, !t.isEmpty {
            board = t
        } else if let p = f["project"]?.string {
            board = titles[p] ?? p
        } else if f["account"]?.bool == true {
            board = "Everything"
        } else {
            return nil
        }
        return SaveFiling(board: board, byClaude: by == "claude", reason: reason)
    }
}
