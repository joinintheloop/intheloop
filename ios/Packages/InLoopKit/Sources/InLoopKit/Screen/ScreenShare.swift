import Foundation

/// "Show Claude my screen" (ADR-081): one screenshot, sent into the live meeting because the
/// person chose to, never captured on its own. The rules are here, pure and tested; the app's
/// intent, share sheet and meeting menu only call them.
///
///     meeting:screen [ScreenPart]   { id, part, of, data, width?, height?, from, note? }
///
/// Over the Wi-Fi the picture goes whole, in one call. Through Connect a sealed command is at
/// most 64 KB (firestore.rules), so the same JPEG goes in parts that each fit one, and the Mac
/// puts them back together. Either way it's sealed like every other command.
public enum ScreenSource: String, Codable, Sendable, Hashable {
    /// The App Intent: the Shortcut after "Take Screenshot" (the Action button, Back Tap).
    case shortcut
    /// The share sheet, after a normal screenshot.
    case share
    /// The meeting's own ⋯ menu: a screenshot picked from Photos.
    case meeting
    /// A frame from a live share (ADR-088): only to a Mac whose hello lists `screen-live`.
    case live
}

public enum ScreenLimits {
    /// The longest side kept: enough for Claude to read a phone's text, small enough to send.
    public static let pixels = 1600
    /// The whole JPEG over the Wi-Fi (the Mac refuses more than 1.6 MB).
    public static let lanBytes = 1_200_000
    /// At most this many parts through Connect, so a screenshot is a handful of writes.
    public static let relayParts = 8
    /// One part's picture bytes, so its envelope seals within one command (64 KB, base64).
    public static let relayPartBytes = 34_000
    /// The whole JPEG through Connect.
    public static var relayBytes: Int { relayParts * relayPartBytes }
    /// A screenshot older than this isn't sent: the meeting has moved on (and the Mac refuses
    /// a `meeting:screen` that waited more than two minutes).
    public static let freshFor: TimeInterval = 120
    /// What the person adds in words, if anything.
    public static let note = 500
}

/// One call's worth of a screenshot.
public struct ScreenPart: Codable, Sendable, Hashable {
    public var id: String
    public var part: Int
    public var of: Int
    /// This part's bytes, base64.
    public var data: String
    public var width: Int?
    public var height: Int?
    public var from: ScreenSource
    public var note: String?
    /// A live frame (ADR-088): why it was picked.
    public var why: LiveWhy?
    /// A live frame that goes with the person's next line, sent right after it: no turn of its own.
    public var hold: Bool?
    /// A live frame Claude asked for: the id of the Mac's `screen-wanted`.
    public var ask: String?

    public init(id: String, part: Int, of: Int, data: String, width: Int? = nil, height: Int? = nil, from: ScreenSource,
                note: String? = nil, why: LiveWhy? = nil, hold: Bool? = nil, ask: String? = nil) {
        self.id = id; self.part = part; self.of = of; self.data = data
        self.width = width; self.height = height; self.from = from; self.note = note
        self.why = why; self.hold = hold; self.ask = ask
    }
}

/// A screenshot made ready to send: the JPEG and its size in pixels.
public struct ScreenShot: Sendable, Hashable {
    public var id: String
    public var jpeg: Data
    public var width: Int
    public var height: Int

    public init(id: String = ScreenSend.newId(), jpeg: Data, width: Int, height: Int) {
        self.id = id; self.jpeg = jpeg; self.width = width; self.height = height
    }

    /// Any picture (PNG from the screenshot, HEIC from Photos) as a JPEG of at most
    /// `ScreenLimits.pixels` on its longest side, within `maxBytes`, upright, no metadata.
    public static func prepare(_ data: Data, maxBytes: Int, id: String = ScreenSend.newId()) -> ScreenShot? {
        guard let jpeg = SaveImage.jpeg(from: data, maxBytes: maxBytes, maxPixel: ScreenLimits.pixels),
              let (w, h) = SaveImage.pixelSize(of: jpeg) else { return nil }
        return ScreenShot(id: id, jpeg: jpeg, width: w, height: h)
    }
}

public enum ScreenSend {
    /// The route decides the size: the whole thing over the Wi-Fi, parts through Connect.
    public enum Route: Sendable, Hashable { case lan, relay }

    public static func maxBytes(_ route: Route) -> Int {
        route == .lan ? ScreenLimits.lanBytes : ScreenLimits.relayBytes
    }

    /// Ids the Mac accepts (`/^[A-Za-z0-9_-]{8,40}$/`).
    public static func newId() -> String {
        "scr_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
    }

    /// The calls that carry `shot`, in order. One over the Wi-Fi; through Connect as many as
    /// it takes at `ScreenLimits.relayPartBytes` each (never more than `relayParts`: `prepare`
    /// made it small enough). The size and the note travel on every part, so any one of them
    /// arriving first is enough for the Mac.
    public static func parts(_ shot: ScreenShot, route: Route, from: ScreenSource, note: String? = nil,
                             why: LiveWhy? = nil, hold: Bool? = nil, ask: String? = nil) -> [ScreenPart] {
        let size = route == .lan ? max(shot.jpeg.count, 1) : ScreenLimits.relayPartBytes
        let chunks = stride(from: 0, to: max(shot.jpeg.count, 1), by: size).map { start in
            shot.jpeg.subdata(in: start..<min(start + size, shot.jpeg.count))
        }
        let words = note.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(ScreenLimits.note)) }.flatMap { $0.isEmpty ? nil : $0 }
        return chunks.enumerated().map { i, chunk in
            ScreenPart(id: shot.id, part: i + 1, of: chunks.count, data: chunk.base64EncodedString(),
                       width: shot.width, height: shot.height, from: from, note: words, why: why, hold: hold, ask: ask)
        }
    }

    /// Whether this Mac can take a screenshot (its hello lists `screen`); nil: not known yet.
    public static func macTakesScreens(_ capabilities: Set<String>?) -> Bool? {
        capabilities.map { $0.contains("screen") }
    }

    /// Whether this Mac can take a live share (its hello lists `screen-live`, ADR-088).
    public static func macTakesLive(_ capabilities: Set<String>?) -> Bool? {
        capabilities.map { $0.contains("screen-live") }
    }

    /// What the person is told when a screenshot can't go, or nil when it can.
    public static func blocked(live: Bool, reachable: Bool, macTakes: Bool?) -> ScreenProblem? {
        if !live { return .noMeeting }
        if !reachable { return .macAway }
        if macTakes == false { return .macTooOld }
        return nil
    }
}

/// Why a screenshot didn't go, in the words the intent, the share sheet and the meeting use.
public enum ScreenProblem: Error, Sendable, Hashable, LocalizedError {
    case noMeeting, macAway, macTooOld, notAPicture, notDelivered(String)

    public var errorDescription: String? {
        switch self {
        case .noMeeting: "There's no meeting on right now. Start one, then send your screen."
        case .macAway: "Your Mac isn't answering, so Claude can't see it yet."
        case .macTooOld: "Your Mac needs the newest In the Loop to see your screen."
        case .notAPicture: "That isn't a picture In the Loop can read."
        case let .notDelivered(m): m
        }
    }
}

/// Where Claude points on a screenshot, from the stage item's box (fractions of the picture),
/// in the picture's own points; nil when there's no box or it makes no sense.
public func screenTarget(_ box: Box?, width: Double, height: Double) -> Box? {
    guard let b = box, width > 0, height > 0 else { return nil }
    let x = min(max(b.x, 0), 1), y = min(max(b.y, 0), 1)
    let w = min(max(b.w, 0), 1 - x), h = min(max(b.h, 0), 1 - y)
    guard w > 0, h > 0 else { return nil }
    return Box(x: x * width, y: y * height, w: w * width, h: h * height)
}

/// A tap on your own screenshot on stage, as words for `meeting:say`'s target: no Mac call is
/// needed, the picture is this phone's.
public func screenPointWords(x: Double, y: Double, width: Double, height: Double) -> String {
    guard width > 0, height > 0 else { return "a spot on my screenshot" }
    let across = Int((min(max(x / width, 0), 1) * 100).rounded())
    let down = Int((min(max(y / height, 0), 1) * 100).rounded())
    return "a spot on my screenshot, about \(across)% across and \(down)% down"
}
