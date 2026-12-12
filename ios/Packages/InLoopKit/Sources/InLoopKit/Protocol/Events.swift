import Foundation

/// A meeting event as the phone gets it (`PhoneEvent`: the window's `UiEvent`, minus what stays
/// on the Mac). The raw JSON is kept, so it re-encodes exactly; `kind` is what the phone reads.
/// A type the phone doesn't know, or a known one with a shape it can't read, is `.other`: the
/// Mac may add events within a protocol version, and decoding must never fail on them.
public struct PhoneEvent: Codable, Sendable, Hashable {
    public let raw: JSONValue
    public let kind: Kind

    public enum Kind: Sendable, Hashable {
        /// A whole reply from Claude, for the transcript.
        case host(String)
        /// The sentence Claude is saying now, for the caption.
        case spoken(String)
        /// A few content-free words to say while Claude writes (ADR-078, ADR-088): never the
        /// transcript.
        case bridge(String)
        /// The person cut Claude off: of the reply `text`, only `said` was said (ADR-079).
        case hostCut(text: String, said: String, unsaid: String)
        case you(String)
        case stage(StageItem, segment: String?)
        /// The meeting moved to a section of its plan without a new stage (`segment`).
        case segment(String)
        /// A picture of what's on stage, at phone width, for the stage event before it.
        case stageImage(StageImage)
        case presence(Presence)
        case ask(Ask)
        case answered(id: String, text: String)
        case phase(String)
        case note(String)
        case plan(MeetingPlan)
        case booked(meetingId: String, when: String)
        case meetingEnded(meetingId: String?)
        case build(status: String, text: String, project: String?)
        case projectsChanged
        case speaking(Bool)
        /// A background job's latest revision (ADR-095): the meeting's job chip.
        case job(PhoneJob)
        /// The words the person corrected and how each is said (ADR-111): sent with a meeting's
        /// first reply on the phone and again ahead of any reply after a change, so this phone's
        /// own voice says them that way.
        case says([SayAs])
        /// Names in the reply that follows, as the Mac's voice says them, in IPA (ADR-143): its
        /// CMUdict names layer and hand fixes, for this phone's own voice.
        case names([NameIpa])
        /// Words the recognizer should listen for in this meeting (B23), handed to it as
        /// contextual strings: the loop's names, plan, charter and stage words.
        case hears([String])
        case error(String)
        case other(String)
    }

    public init(_ raw: JSONValue) {
        self.raw = raw
        self.kind = Kind(raw)
    }

    public init(from decoder: Decoder) throws {
        self.init(try JSONValue(from: decoder))
    }

    public func encode(to encoder: Encoder) throws { try raw.encode(to: encoder) }

    public var type: String { raw["type"]?.string ?? "" }
}

extension PhoneEvent.Kind {
    init(_ e: JSONValue) {
        let type = e["type"]?.string ?? ""
        let text = e["text"]?.string
        switch type {
        case "host": self = text.map(Self.host) ?? .other(type)
        case "spoken": self = text.map(Self.spoken) ?? .other(type)
        case "bridge": self = text.map(Self.bridge) ?? .other(type)
        case "host-cut":
            guard let text else { self = .other(type); return }
            self = .hostCut(text: text, said: e["said"]?.string ?? "", unsaid: e["unsaid"]?.string ?? "")
        case "you": self = text.map(Self.you) ?? .other(type)
        case "note": self = text.map(Self.note) ?? .other(type)
        case "phase": self = e["phase"]?.string.map(Self.phase) ?? .other(type)
        case "presence": self = .presence(Presence(rawValue: e["presence"]?.string ?? "") ?? .idle)
        case "stage":
            guard let item = e["item"] else { self = .other(type); return }
            self = .stage(StageItem(item), segment: e["segment"]?.string)
        case "segment":
            self = e["segment"]?.string.map(Self.segment) ?? .other(type)
        case "stage-image":
            guard let image = StageImage(e) else { self = .other(type); return }
            self = .stageImage(image)
        case "ask":
            guard let a = e["ask"], let ask = Ask(a) else { self = .other(type); return }
            self = .ask(ask)
        case "answered":
            guard let id = e["id"]?.string else { self = .other(type); return }
            self = .answered(id: id, text: text ?? "")
        case "plan": self = .plan(MeetingPlan(e))
        case "booked":
            guard let id = e["meetingId"]?.string, let when = e["when"]?.string else { self = .other(type); return }
            self = .booked(meetingId: id, when: when)
        case "meeting-ended": self = .meetingEnded(meetingId: e["meetingId"]?.string)
        case "build":
            self = .build(status: e["status"]?.string ?? "progress", text: text ?? "", project: e["project"]?.string)
        case "projects-changed": self = .projectsChanged
        case "speaking": self = .speaking(e["on"]?.bool ?? true)
        case "job":
            guard let job = e["job"].flatMap(PhoneJob.init) else { self = .other(type); return }
            self = .job(job)
        case "error": self = .error(e["message"]?.string ?? "Something went wrong on the Mac.")
        case "hears":
            guard let list = e["words"]?.array else { self = .other(type); return }
            self = .hears(Array(list.compactMap(\.string).prefix(100)))
        case "says":
            guard let list = e["says"]?.array else { self = .other(type); return }
            self = .says(list.compactMap { v in
                guard let word = v["word"]?.string, let like = v["like"]?.string else { return nil }
                return SayAs(word: word, like: like)
            })
        case "names":
            guard let list = e["names"]?.array else { self = .other(type); return }
            self = .names(list.prefix(40).compactMap { v in
                guard let word = v["word"]?.string, let us = v["us"]?.string, let gb = v["gb"]?.string,
                      !word.isEmpty, word.count <= 60, us.count <= 80, gb.count <= 80 else { return nil }
                return NameIpa(word: word, us: us, gb: gb, fixed: v["fixed"]?.bool ?? false)
            })
        default: self = .other(type)
        }
    }
}

public enum Presence: String, Sendable, Hashable, Codable {
    case idle, listening, thinking, speaking
}

/// What's on the stage (`StageItem` in src/core/meeting/stage.ts), as much as the phone shows.
public enum StageItem: Sendable, Hashable {
    case site(page: String?, caption: String?)
    case beforeAfter(page: String?, caption: String?)
    case changes(titles: [String])
    case slide(title: String, bullets: [String])
    case decision(question: String, options: [AskOption])
    case question(String)
    case text(title: String?, body: String)
    case agenda([String])
    /// A screenshot the person sent of their phone's screen (ADR-081): the phone draws its own
    /// copy, by id, with Claude's `box` (fractions of the picture, from its top left) over it.
    case screen(id: String, box: Box?)
    case other(String)

    init(_ v: JSONValue) {
        let kind = v["kind"]?.string ?? ""
        let caption = v["caption"]?.string
        let page = v["page"]?.string
        let strings: (String) -> [String] = { key in v[key]?.array?.compactMap(\.string) ?? [] }
        switch kind {
        case "site": self = .site(page: page, caption: caption)
        case "before_after": self = .beforeAfter(page: page, caption: caption)
        case "changes": self = .changes(titles: v["items"]?.array?.compactMap { $0["title"]?.string } ?? [])
        case "slide": self = .slide(title: v["title"]?.string ?? "", bullets: strings("bullets"))
        case "decision":
            self = .decision(question: v["question"]?.string ?? "", options: v["options"]?.array?.compactMap(AskOption.init) ?? [])
        case "question": self = .question(v["text"]?.string ?? "")
        case "text": self = .text(title: v["title"]?.string, body: v["body"]?.string ?? "")
        case "agenda": self = .agenda(strings("items"))
        case "screen":
            guard let id = v["id"]?.string else { self = .other(kind); return }
            let box = v["box"].flatMap { b -> Box? in
                guard let x = b["x"]?.number, let y = b["y"]?.number, let w = b["w"]?.number, let h = b["h"]?.number else { return nil }
                return Box(x: x, y: y, w: w, h: h)
            }
            self = .screen(id: id, box: box)
        default: self = .other(kind)
        }
    }

    /// One line for the stage card's title: what's on stage, in words.
    public var headline: String {
        switch self {
        case let .site(page, caption): caption ?? Self.pageName(page)
        case let .beforeAfter(page, caption): caption ?? "Before and after · \(Self.pageName(page))"
        case let .changes(titles): titles.count == 1 ? titles[0] : "\(titles.count) changes since last time"
        case let .slide(title, _): title
        case let .decision(question, _): question
        case let .question(text): text
        case let .text(title, body): title ?? body
        case .agenda: "Today's plan"
        case .screen: "Your screen"
        case .other: "On the stage"
        }
    }

    /// The Mac renders a picture of it (a page, a before and after); the rest the phone draws.
    public var hasPicture: Bool {
        switch self {
        case .site, .beforeAfter: true
        default: false
        }
    }

    /// A short label for what kind of thing it is.
    public var label: String {
        switch self {
        case .site: "The site"
        case .beforeAfter: "Before and after"
        case .changes: "What changed"
        case .slide: "Slide"
        case .decision: "Your call"
        case .question: "A question"
        case .text: "Note"
        case .agenda: "Agenda"
        case .screen: "Your screen"
        case .other: "Stage"
        }
    }

    /// Lines under the headline, if any (bullets, change titles, the agenda).
    public var lines: [String] {
        switch self {
        case let .changes(titles): titles.count == 1 ? [] : titles
        case let .slide(_, bullets): bullets
        case let .agenda(items): items
        case let .text(title, body): title == nil ? [] : [body]
        case let .decision(_, options): options.map { "\($0.id)  \($0.label)" }
        default: []
        }
    }

    static func pageName(_ page: String?) -> String {
        guard let page, page != "index.html" else { return "Home page" }
        return page.replacingOccurrences(of: ".html", with: "").replacingOccurrences(of: "-", with: " ").capitalized
    }
}

/// A picture of the stage the Mac rendered at phone width (`stage-image`): a page at the spot
/// Claude is showing, or a before and an after. Fetched by key from `GET /v2/stage`. No parts
/// means the stage is drawn on the phone (a slide, a note, the agenda).
public struct StageImage: Sendable, Hashable {
    public var key: String
    public var page: String?
    public var parts: [Part]

    public struct Part: Sendable, Hashable, Identifiable {
        /// "page", or "before" and "after".
        public var name: String
        /// In CSS pixels of the page; the JPEG is `scale` times bigger.
        public var width: Double
        public var height: Double
        public var scale: Double
        /// Where Claude is pointing, in the same CSS pixels.
        public var target: Box?
        public var id: String { name }

        public init(name: String, width: Double, height: Double, scale: Double = 1, target: Box? = nil) {
            self.name = name; self.width = width; self.height = height; self.scale = scale; self.target = target
        }
    }

    public init(key: String, page: String? = nil, parts: [Part]) {
        self.key = key; self.page = page; self.parts = parts
    }

    init?(_ v: JSONValue) {
        guard let key = v["key"]?.string, !key.isEmpty else { return nil }
        self.key = key
        page = v["page"]?.string
        parts = v["parts"]?.array?.compactMap { p in
            guard let name = p["name"]?.string, let w = p["width"]?.number, let h = p["height"]?.number,
                  w > 0, h > 0 else { return nil }
            return Part(name: name, width: w, height: h, scale: p["scale"]?.number ?? 1, target: p["target"].flatMap(Box.init))
        } ?? []
    }
}

/// A rectangle in a stage picture, in CSS pixels.
public struct Box: Sendable, Hashable, Codable {
    public var x: Double
    public var y: Double
    public var w: Double
    public var h: Double

    public init(x: Double, y: Double, w: Double, h: Double) {
        self.x = x; self.y = y; self.w = w; self.h = h
    }

    init?(_ v: JSONValue) {
        guard let x = v["x"]?.number, let y = v["y"]?.number, let w = v["w"]?.number, let h = v["h"]?.number,
              w >= 0, h >= 0 else { return nil }
        self.init(x: x, y: y, w: w, h: h)
    }

    public var midX: Double { x + w / 2 }
    public var midY: Double { y + h / 2 }
}

public struct AskOption: Sendable, Hashable, Identifiable {
    public var id: String
    public var label: String
    public var detail: String?
    /// The one this kind of loop suggests (the kickoff's role card, ADR-055).
    public var recommended: Bool

    public init(id: String, label: String, detail: String? = nil, recommended: Bool = false) {
        self.id = id; self.label = label; self.detail = detail; self.recommended = recommended
    }

    init?(_ v: JSONValue) {
        guard let id = v["id"]?.string, let label = v["label"]?.string else { return nil }
        self.init(
            id: id, label: label, detail: v["detail"]?.string.flatMap { $0.isEmpty ? nil : $0 },
            recommended: v["recommended"]?.bool ?? false)
    }
}

/// Something Claude needs from the person in a meeting (`Ask` in ipc.ts).
public enum Ask: Sendable, Hashable, Identifiable {
    case choice(id: String, question: String, options: [AskOption])
    case confirm(id: String, summary: String)
    case rate(id: String)

    init?(_ v: JSONValue) {
        guard let id = v["id"]?.string else { return nil }
        switch v["kind"]?.string {
        case "choice":
            let options = v["options"]?.array?.compactMap(AskOption.init) ?? []
            guard !options.isEmpty else { return nil }
            self = .choice(id: id, question: v["question"]?.string ?? "Your call", options: options)
        case "confirm": self = .confirm(id: id, summary: v["summary"]?.string ?? "")
        case "rate": self = .rate(id: id)
        default: return nil
        }
    }

    public var id: String {
        switch self {
        case let .choice(id, _, _), let .confirm(id, _), let .rate(id): id
        }
    }

    /// The words, before any button.
    public var words: String {
        switch self {
        case let .choice(_, q, _): q
        case let .confirm(_, s): s
        case .rate: "How was this meeting?"
        }
    }
}

/// An answer to an `Ask` (`Answer` in ipc.ts), as `meeting:answer`'s argument.
public enum Answer: Sendable, Hashable {
    case choice(id: String, optionId: String)
    case confirm(id: String, yes: Bool)
    case rate(id: String, score: Int, note: String)

    public var json: JSONValue {
        switch self {
        case let .choice(id, optionId): ["id": .string(id), "kind": "choice", "optionId": .string(optionId)]
        case let .confirm(id, yes): ["id": .string(id), "kind": "confirm", "yes": .bool(yes)]
        case let .rate(id, score, note): ["id": .string(id), "kind": "rate", "score": .number(Double(score)), "note": .string(note)]
        }
    }
}

/// The plan for the meeting in progress (`MeetingPlanView`): its sections, for Next and ⋯.
public struct MeetingPlan: Sendable, Hashable {
    public var story: String?
    public var segments: [Segment]

    public struct Segment: Sendable, Hashable, Identifiable {
        public var id: String
        public var title: String
        public var section: String?
        public var kind: String
    }

    public init(story: String? = nil, segments: [Segment]) {
        self.story = story; self.segments = segments
    }

    init(_ v: JSONValue) {
        story = v["story"]?.string
        segments = v["segments"]?.array?.compactMap { s in
            guard let id = s["id"]?.string, let title = s["title"]?.string else { return nil }
            return Segment(id: id, title: title, section: s["section"]?.string, kind: s["kind"]?.string ?? "")
        } ?? []
    }
}
