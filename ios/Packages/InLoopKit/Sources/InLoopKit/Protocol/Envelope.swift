import Foundation

/// The protocol version this app speaks (`PROTOCOL` in src/phone/protocol.ts).
public let phoneProtocol = 2

/// The one message format between the phone and the Mac (`PhoneEnvelope`, ADR-040). The LAN
/// bridge and Connect carry exactly these; transports only frame or encrypt them.
public struct PhoneEnvelope: Codable, Sendable, Hashable, Identifiable {
    public var v: Int
    /// Unique per message; for a call, the command id the Mac de-duplicates on.
    public var id: String
    /// Milliseconds since the epoch, by the sender's clock.
    public var ts: Int64
    public var from: Sender
    public var body: Body

    public enum Sender: String, Codable, Sendable, Hashable { case mac, phone }

    public init(v: Int = phoneProtocol, id: String = PhoneEnvelope.newId(), ts: Int64 = PhoneEnvelope.now(),
                from: Sender, body: Body) {
        self.v = v; self.id = id; self.ts = ts; self.from = from; self.body = body
    }

    /// A call from this phone: `method` must be one the Mac allows (`PhoneMethod`).
    public static func call(_ method: String, _ args: [JSONValue] = [], id: String = newId(), at date: Date = .now) -> PhoneEnvelope {
        PhoneEnvelope(id: id, ts: Int64(date.timeIntervalSince1970 * 1000), from: .phone,
                      body: .call(Call(method: method, args: args)))
    }

    public static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    /// A fresh id, time-ordered and random, in the Mac's format (`newId` in protocol.ts).
    public static func newId(at date: Date = .now) -> String {
        let ms = String(Int64(date.timeIntervalSince1970 * 1000), radix: 36)
        let padded = String(repeating: "0", count: max(0, 9 - ms.count)) + ms
        var rng = SystemRandomNumberGenerator()
        let rand = (0..<10).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &rng)) }.joined()
        return "\(padded)-\(rand)"
    }

    public var date: Date { Date(timeIntervalSince1970: Double(ts) / 1000) }
}

/// What an envelope carries. A kind this app doesn't know decodes as `.other`.
public enum Body: Codable, Sendable, Hashable {
    case hello(Hello)
    case call(Call)
    case result(CallResult)
    case events(EventBatch)
    case snapshot(Snapshot)
    case other(kind: String)

    private enum K: String, CodingKey { case kind }

    public init(from decoder: Decoder) throws {
        let kind = try decoder.container(keyedBy: K.self).decode(String.self, forKey: .kind)
        switch kind {
        case "hello": self = .hello(try Hello(from: decoder))
        case "call": self = .call(try Call(from: decoder))
        case "result": self = .result(try CallResult(from: decoder))
        case "events": self = .events(try EventBatch(from: decoder))
        case "snapshot": self = .snapshot(try Snapshot(from: decoder))
        default: self = .other(kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        switch self {
        case let .hello(h): try c.encode("hello", forKey: .kind); try h.encode(to: encoder)
        case let .call(x): try c.encode("call", forKey: .kind); try x.encode(to: encoder)
        case let .result(r): try c.encode("result", forKey: .kind); try r.encode(to: encoder)
        case let .events(e): try c.encode("events", forKey: .kind); try e.encode(to: encoder)
        case let .snapshot(s): try c.encode("snapshot", forKey: .kind); try s.encode(to: encoder)
        case let .other(kind): try c.encode(kind, forKey: .kind)
        }
    }
}

/// The Mac says who it is and what it can do.
public struct Hello: Codable, Sendable, Hashable {
    public var mac: String
    public var `protocol`: Int
    public var capabilities: [String]

    public init(mac: String, protocol: Int = phoneProtocol, capabilities: [String] = []) {
        self.mac = mac; self.protocol = `protocol`; self.capabilities = capabilities
    }
}

public struct Call: Codable, Sendable, Hashable {
    public var method: String
    public var args: [JSONValue]

    public init(method: String, args: [JSONValue]) { self.method = method; self.args = args }
}

/// The Mac's answer to a call. `repeat` means it had already applied this command id.
public struct CallResult: Codable, Sendable, Hashable {
    public var `for`: String
    public var ok: Bool
    public var result: JSONValue?
    public var error: ErrorInfo?
    public var `repeat`: Bool?

    public struct ErrorInfo: Codable, Sendable, Hashable { public var message: String }

    public init(for id: String, ok: Bool, result: JSONValue? = nil, error: String? = nil, repeat: Bool? = nil) {
        self.for = id; self.ok = ok; self.result = result
        self.error = error.map(ErrorInfo.init(message:)); self.repeat = `repeat`
    }
}

/// A batch of meeting events. `seq` goes up by one per batch within one `boot` of the Mac's
/// service, so a reconnect can tell it missed some.
public struct EventBatch: Codable, Sendable, Hashable {
    public var seq: Int
    public var boot: String
    public var events: [PhoneEvent]

    public init(seq: Int, boot: String, events: [PhoneEvent]) {
        self.seq = seq; self.boot = boot; self.events = events
    }
}

/// The Mac's current picture of Today, one loop, or (ADR-067) the moodboards, one board, the
/// catalog, or settings.
public struct Snapshot: Codable, Sendable, Hashable {
    public var name: String
    public var rev: Int
    public var project: String?
    /// A board snapshot's board: the loop's name, nil for the account's.
    public var board: String?
    public var content: Content

    public enum Content: Sendable, Hashable {
        case home(HomeSnapshot)
        case loop(LoopSnapshot)
        case moodboards(MoodboardsSnapshot)
        case board(BoardSnapshot)
        case catalog(CatalogSnapshot)
        case settings(SettingsSnapshot)
        case other
    }

    private enum K: String, CodingKey { case name, rev, project, board, data }

    /// What a cache or a request calls it.
    public var request: SnapshotRequest? {
        switch name {
        case "home": .home
        case "loop": .loop(project ?? "")
        case "moodboards": .moodboards
        case "board": .board(board)
        case "catalog": .catalog
        case "settings": .settings
        default: nil
        }
    }

    public init(home: HomeSnapshot, rev: Int) {
        name = "home"; self.rev = rev; project = nil; content = .home(home)
    }

    public init(loop: LoopSnapshot, rev: Int) {
        name = "loop"; self.rev = rev; project = loop.loop.name; content = .loop(loop)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        name = try c.decode(String.self, forKey: .name)
        rev = try c.decode(Int.self, forKey: .rev)
        project = try c.decodeIfPresent(String.self, forKey: .project)
        board = try c.decodeIfPresent(String.self, forKey: .board)
        switch name {
        case "home": content = .home(try c.decode(HomeSnapshot.self, forKey: .data))
        case "loop": content = .loop(try c.decode(LoopSnapshot.self, forKey: .data))
        case "moodboards": content = .moodboards(try c.decode(MoodboardsSnapshot.self, forKey: .data))
        case "board": content = .board(try c.decode(BoardSnapshot.self, forKey: .data))
        case "catalog": content = .catalog(try c.decode(CatalogSnapshot.self, forKey: .data))
        case "settings": content = .settings(try c.decode(SettingsSnapshot.self, forKey: .data))
        default: content = .other
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        try c.encode(name, forKey: .name)
        try c.encode(rev, forKey: .rev)
        try c.encodeIfPresent(project, forKey: .project)
        if name == "board" { try c.encode(board, forKey: .board) }
        switch content {
        case let .home(h): try c.encode(h, forKey: .data)
        case let .loop(l): try c.encode(l, forKey: .data)
        case let .moodboards(m): try c.encode(m, forKey: .data)
        case let .board(b): try c.encode(b, forKey: .data)
        case let .catalog(x): try c.encode(x, forKey: .data)
        case let .settings(x): try c.encode(x, forKey: .data)
        case .other: break
        }
    }
}

/// The service methods a phone may call (`PHONE_METHODS`).
public enum PhoneMethod {
    public static let home = "phone:home"
    public static let loop = "phone:loop"
    public static let workNote = "work:note"
    public static let answerQuestion = "questions:answer"
    public static let joinInfo = "join:info"
    public static let meetingStart = "meeting:start"
    public static let meetingSay = "meeting:say"
    public static let meetingAnswer = "meeting:answer"
    public static let meetingNext = "meeting:next"
    /// args `[{ how: "jump", to: segmentId }]`: the meeting goes to that section of its plan, as
    /// the Mac's agenda does. The Mac lists `jump` in its capabilities when it takes it.
    public static let meetingGo = "meeting:go"
    /// Where this phone cut Claude off (ADR-079): `[{ text, said, unsaid }]`. An older Mac
    /// refuses it, and nothing else changes.
    public static let meetingCut = "meeting:cut"
    public static let meetingLeave = "meeting:leave"
    /// args `[Bool]`: you left the app (true) or came back and resumed (false), ADR-083. The Mac
    /// stops Claude and holds the agenda, and ends the meeting after ten minutes away. Only to a
    /// Mac whose hello lists `away`.
    public static let meetingAway = "meeting:away"
    /// A tap on the stage picture: the Mac finds the element there and answers its anchor.
    public static let stagePoint = "stage:point"
    /// This phone is unpairing itself: the Mac forgets it (`Unpairing`).
    public static let leave = "phone:leave"
    /// Something saved for a moodboard (`MoodboardSave`, ADR-057): the Mac writes it to its
    /// save inbox once, and files it.
    public static let moodboardSave = "moodboard:save"
    /// args `[ScreenPart]`: one screenshot the person chose to send into the live meeting
    /// (ADR-081), in one part over the Wi-Fi or several through Connect. Only to a Mac whose
    /// hello lists `screen`. Live only: a screenshot is about now.
    public static let meetingScreen = "meeting:screen"
    /// args `[{ on: Bool }]`: a live share of this phone's screen started or stopped (ADR-088).
    /// Only to a Mac whose hello lists `screen-live`. Live only.
    public static let meetingSharing = "meeting:sharing"
    // ADR-095: background jobs in a meeting. Only to a Mac whose hello (or Today) lists `jobs`.
    /// args `[{ id, action, rev? }]`, action `tell`, `cancel`, `seen` (with the event's `rev`) or
    /// `heard` (the job's line played to the end here): `{ ok: true, job? }`.
    public static let meetingJob = "meeting:job"
    /// No args: `{ jobs: [PhoneJob] }`, every job of the meeting on now (after reconnecting).
    public static let meetingJobs = "meeting:jobs"
    /// args `[{ floor }]`: `hearing` while the person talks, `listening` when they've finished.
    public static let meetingFloor = "meeting:floor"

    // ADR-067: everything the Mac window does (docs/phone/PARITY.md).
    // Reads, each answering what its snapshot carries (through Connect: a `SnapshotPointer`).
    public static let moodboards = "phone:moodboards"
    /// args `[key or null]`.
    public static let board = "phone:board"
    /// args `[key or null, pinId, "thumb" | "full"]`: `PinPicture`.
    public static let pin = "phone:pin"
    public static let catalog = "phone:catalog"
    public static let settings = "phone:settings"
    /// args `[PhoneIntro]`: `PhoneWelcome`. After each connect and when the nickname changes.
    public static let hello = "phone:hello"
    // Writes, each a command the Mac applies once.
    /// args `[name, { title?, loop?, parent?, description?, lengthMinutes?, frequency? }]`.
    public static let createLoop = "projects:create"
    /// args `[{ featured } or { link }]`: `PhoneStartingReview`. Slow (fetches and reads).
    public static let startingReview = "starting:review"
    /// args `[reviewId, { name, title? }]`: `LoopSummary`.
    public static let startingStart = "starting:start"
    public static let startingCancel = "starting:cancel"
    /// args `[project, { parts?, role?, step?, involve? }]`: `PhoneCharter`.
    public static let charterSet = "charter:set"
    /// args `[key or null, { kind: note|quote|color|link, title?, why?, text?, url?, color? }]`.
    public static let moodboardAdd = "moodboard:add"
    /// args `[key or null, { op: edit|remove|move, id, … }]`.
    public static let moodboardChange = "moodboard:change"
    /// args `[key or null]`: Claude reads it again (the board follows when done).
    public static let moodboardRead = "moodboard:read"
    /// args `[text, aboutMeRev]`.
    public static let aboutMeSet = "brain:set"
    /// args `[{ op: edit|forget|restore|leave-out, … }]`.
    public static let memoryChange = "brain:change"
    /// args `[{ listening?, speak?, talk?, claude? }]`.
    public static let voiceSet = "voice:set"
    /// args `[{ option, kind: mac|iphone|personal, name, rating 1…5, firstMs?, chosen? }]`: a
    /// Voice lab score, kept on the Mac (ADR-073). Only to a Mac that says `voice-lab`.
    public static let voiceRate = "voice:rate"
    /// args `[project, workPath]`: `PhoneExport`. Slow (Claude makes the copy).
    public static let workExport = "work:export"
    /// args `[project]`.
    public static let buildRetry = "build:retry"
    // Phase C: the work at phone width outside a meeting. Reads, live only: never queued.
    /// args `[project, workPath, { page?, part? }]`: `WorkView`.
    public static let workView = "work:view"
    /// args `[project, workPath, version, page, x, y]`: `WorkPoint`.
    public static let workPoint = "work:point"
    /// ADR-084: args `[{ query?, project?, kinds? }]`: `WorkLibraryResult`, the work library
    /// searched on the Mac (titles, kinds, loops, the words inside). Only to a Mac that says
    /// `work-search`; a read, never queued.
    public static let workLibrary = "work:library"
    // ADR-069: the Outer Loop. A brain dump is sorted on the Mac; its review works from either.
    /// The Outer Loop's page: `PhoneOuterView`.
    public static let outerView = "outer:view"
    /// args `[text]` (1…12,000 characters): `{ id }`. Kept word for word, then sorted by Claude
    /// in the background (poll `outer:view` until that dump isn't `sorting`).
    public static let outerDump = "outer:dump"
    /// args `[dumpId, itemId, OuterDecision]`: the `PhoneOuterDump` after.
    public static let outerDecide = "outer:decide"
    /// args `[dumpId]`: sort a failed dump again. `{ id }`.
    public static let outerRetry = "outer:retry"

    // ADR-080: a loop's picture. Only to a Mac that says `visual`.
    /// args `[project]`: `LoopVisualView`.
    public static let visualGet = "visual:get"
    /// args `[project, LoopVisualChange.json]`: `LoopVisualView` after. A redo answers at once,
    /// with `current.drawing`; the picture follows in Today's snapshot.
    public static let visualSet = "visual:set"

    /// ADR-086: args `[{ install, app?, detailed?, lines: [LogLine] }]`, the phone's new log
    /// lines: `{ through, kept }`. Not a command (the Mac drops lines it has by seq), never
    /// queued (they wait in `LogStore`). Only to a Mac that says `logs`.
    public static let logAppend = "log:append"

    /// ADR-091: args `[project]`: the "done on Sam's Mac" card was dismissed, `{ ok: true }`. A
    /// catch-up meeting is `meeting:start` with `[project, null, { channel, kind: "catch-up" }]`.
    /// Only to a Mac whose hello (or Today's capabilities) lists `shared`.
    public static let sharingSeen = "sharing:seen"

    /// Commands the Mac refuses after two minutes (they only make sense now): never queue them.
    public static let liveOnly: Set<String> = [createLoop, startingReview, startingStart, startingCancel,
                                               moodboardRead, workExport, buildRetry, outerDecide, outerRetry,
                                               meetingScreen, meetingSharing]
    /// Calls that take longer than the usual answer (the Mac fetches, or Claude works): give
    /// them about two minutes. A retry with the same id waits for the first.
    public static let slow: Set<String> = [startingReview, workExport, createLoop, startingStart]
    /// Writes that may wait for a sleeping Mac, as notes do: settings and moodboard edits. They
    /// go in their own outbox (`SettingsEdits`), not the notes'.
    public static let parityQueueable: Set<String> = [charterSet, moodboardAdd, moodboardChange, aboutMeSet,
                                                      memoryChange, voiceSet, hello]
    /// How long to wait for a `slow` call's answer, on either route.
    public static let slowWait: TimeInterval = 150

    /// Written offline, safe to deliver later: the Mac applies each id once. Everything else is
    /// live, and is never replayed after a gap (a meeting may have ended, an ask been answered).
    public static let queueable: Set<String> = [workNote, answerQuestion, moodboardSave]
    /// Calls that may wait in Connect's relay for a sleeping Mac: the queueable ones, the
    /// settings and moodboard edits, and leaving (the Mac forgets the phone when it wakes).
    public static let durable: Set<String> = queueable.union(parityQueueable).union([leave])
}

extension PhoneEnvelope {
    public var call: Call? { if case let .call(c) = body { return c }; return nil }
    public var result: CallResult? { if case let .result(r) = body { return r }; return nil }
    public var snapshot: Snapshot? { if case let .snapshot(s) = body { return s }; return nil }
    public var events: EventBatch? { if case let .events(e) = body { return e }; return nil }
    public var hello: Hello? { if case let .hello(h) = body { return h }; return nil }
}

public enum Wire {
    public static let decoder = JSONDecoder()
    public static func encoder() -> JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return e
    }

    /// Decodes an envelope, or nil: anything malformed from the wire is dropped, never a crash.
    public static func envelope(_ data: Data) -> PhoneEnvelope? {
        guard let e = try? decoder.decode(PhoneEnvelope.self, from: data), e.v == phoneProtocol else { return nil }
        return e
    }
}
