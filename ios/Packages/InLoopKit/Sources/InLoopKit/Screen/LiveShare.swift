import Foundation

/// Live screen sharing from the iPhone (ADR-088, amending ADR-081). A ReplayKit broadcast
/// extension (`InLoopBroadcast`) sees every frame of the screen while the person shares; it keeps
/// only the latest one, downscaled, in one file in the App Group, with a small status beside it.
/// The app reads that, and `LiveFramePicker` decides which frames Claude sees: when the person
/// talks, when the screen changes a lot and settles, and when Claude asks. Nothing leaves the
/// phone from the extension; the app sends what's chosen through `meeting:screen` (ADR-081's path).
///
///     <group>/live/frame.jpg     the latest frame, overwritten (never more than one on disk)
///     <group>/live/status.json   `LiveStatus`, written after the frame, atomically
///     <group>/live/stop          the app asked the broadcast to stop (its time inside)
public enum LiveLimits {
    /// The kept frame's height at most: a phone's text stays legible, and an image is about
    /// 850 tokens for Claude (540×1170 px).
    public static let pixels = 1170
    /// JPEG quality in the extension: screens are flat colour and text, so this is plenty.
    public static let quality = 0.6
    /// Frames looked at per second at most (the extension's memory limit is about 50 MB, and
    /// nothing needs more for a person testing an app).
    public static let fps = 2.0
    /// The status is rewritten at least this often while the broadcast runs, so the app can
    /// tell a live share from one whose extension died.
    public static let heartbeat: TimeInterval = 2
    /// No heartbeat for this long: the share is over, whatever the status says.
    public static let staleAfter: TimeInterval = 6
    /// The bundle id of the broadcast extension, for the system picker's `preferredExtension`.
    public static let extensionId = "com.intheloop.ios.broadcast"
    /// The Darwin notification the app posts to stop the broadcast now.
    public static let stopNotification = "com.intheloop.ios.live.stop"
}

/// Why a frame went to Claude (`ScreenPart.why`).
public enum LiveWhy: String, Codable, Sendable, Hashable {
    /// The person started talking: what they were looking at as they began.
    case speechStart = "speech-start"
    /// The person finished, and the screen changed a lot while they talked.
    case turnEnd = "turn-end"
    /// The screen changed a lot and settled, between turns.
    case changed
    /// Claude asked to look (`look_at_screen`).
    case asked
}

/// A tiny grey picture of a frame (`cols`×`rows` cells, one byte each), enough to say how much
/// of the screen changed and nothing else: it can't be read back as the screen.
public struct FrameSignature: Codable, Sendable, Hashable {
    public static let cols = 16
    public static let rows = 32
    /// How far a cell's grey must move (of 255) to count as changed.
    public static let cellThreshold = 24

    public var cells: [UInt8]

    public init(cells: [UInt8]) { self.cells = cells }

    /// Averages a grey picture (`width`×`height`, one byte a pixel, rows `rowBytes` apart)
    /// into the grid.
    public init(gray: UnsafeBufferPointer<UInt8>, width: Int, height: Int, rowBytes: Int, bytesPerPixel: Int = 1) {
        let cols = Self.cols, rows = Self.rows
        var sums = [Int](repeating: 0, count: cols * rows)
        var counts = [Int](repeating: 0, count: cols * rows)
        if width > 0, height > 0 {
            for y in 0..<height {
                let row = y * rows / height
                let base = y * rowBytes
                for x in 0..<width {
                    let i = base + x * bytesPerPixel
                    guard i < gray.count else { continue }
                    let c = row * cols + x * cols / width
                    sums[c] += Int(gray[i])
                    counts[c] += 1
                }
            }
        }
        cells = zip(sums, counts).map { $1 == 0 ? 0 : UInt8($0 / $1) }
    }

    /// From RGBA bytes (as Core Image renders them): grey is the usual luma.
    public static func rgba(_ bytes: UnsafeBufferPointer<UInt8>, width: Int, height: Int, rowBytes: Int) -> FrameSignature {
        var gray = [UInt8](repeating: 0, count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let i = y * rowBytes + x * 4
                guard i + 2 < bytes.count else { continue }
                let l = (299 * Int(bytes[i]) + 587 * Int(bytes[i + 1]) + 114 * Int(bytes[i + 2])) / 1000
                gray[y * width + x] = UInt8(l)
            }
        }
        return gray.withUnsafeBufferPointer { FrameSignature(gray: $0, width: width, height: height, rowBytes: width) }
    }

    /// How much of the screen changed between two frames: the share of cells whose grey moved
    /// more than `cellThreshold`, 0…1. A new screen or an alert dimming the app is most of it; a
    /// blinking cursor or a clock ticking is next to nothing.
    public func change(from other: FrameSignature) -> Double {
        guard cells.count == other.cells.count, !cells.isEmpty else { return 1 }
        var moved = 0
        for (a, b) in zip(cells, other.cells) where abs(Int(a) - Int(b)) > Self.cellThreshold { moved += 1 }
        return Double(moved) / Double(cells.count)
    }
}

/// What the broadcast extension says about the share, beside the latest frame.
public struct LiveStatus: Codable, Sendable, Hashable {
    /// The broadcast is running (false once it finished, whatever the reason).
    public var on: Bool
    /// When the broadcast started.
    public var since: Date
    /// The last time the extension wrote this: a heartbeat at least every `LiveLimits.heartbeat`.
    public var alive: Date
    /// The latest frame on disk: its number (from 1), when it was taken, its size.
    public var seq: Int
    public var at: Date?
    public var width: Int?
    public var height: Int?
    public var bytes: Int?
    /// The latest frame's signature, base64 of `FrameSignature.cells`.
    public var sig: String?
    /// The last time a frame moved much from the one before it (the screen not settled yet).
    public var movedAt: Date?
    /// iOS warned the extension about memory this many times in this broadcast.
    public var memoryWarnings: Int
    /// Why it finished, when it did ("the meeting ended", "you stopped it", "iOS stopped it").
    public var ended: String?

    public init(on: Bool, since: Date, alive: Date = .now, seq: Int = 0, at: Date? = nil, width: Int? = nil, height: Int? = nil,
                bytes: Int? = nil, sig: String? = nil, movedAt: Date? = nil, memoryWarnings: Int = 0, ended: String? = nil) {
        self.on = on; self.since = since; self.alive = alive; self.seq = seq; self.at = at
        self.width = width; self.height = height; self.bytes = bytes; self.sig = sig
        self.movedAt = movedAt; self.memoryWarnings = memoryWarnings; self.ended = ended
    }

    public var signature: FrameSignature? {
        sig.flatMap { Data(base64Encoded: $0) }.map { FrameSignature(cells: [UInt8]($0)) }
    }

    /// Sharing now: on, and the extension wrote within `LiveLimits.staleAfter`.
    public func isLive(at now: Date = .now) -> Bool { on && now.timeIntervalSince(alive) < LiveLimits.staleAfter }

    /// The latest frame as the picker sees it, if there is one.
    public var frame: LiveFrame? {
        guard seq > 0, let at, let signature else { return nil }
        return LiveFrame(seq: seq, at: at, width: width ?? 0, height: height ?? 0, sig: signature, movedAt: movedAt ?? at)
    }
}

/// One frame as the picker reasons about it (the bytes stay on disk until one is chosen).
public struct LiveFrame: Sendable, Hashable {
    public var seq: Int
    public var at: Date
    public var width: Int
    public var height: Int
    public var sig: FrameSignature
    /// The last time the screen moved before this was read: settled means long enough ago.
    public var movedAt: Date

    public init(seq: Int, at: Date, width: Int, height: Int, sig: FrameSignature, movedAt: Date) {
        self.seq = seq; self.at = at; self.width = width; self.height = height; self.sig = sig; self.movedAt = movedAt
    }
}

/// The shared folder both sides use. The extension writes the frame and the status; the app
/// reads them and asks for a stop.
public struct LiveShareFolder: Sendable {
    public let directory: URL

    public init(directory: URL) { self.directory = directory }

    public static func shared() -> LiveShareFolder? {
        AppGroup.directory().map { LiveShareFolder(directory: $0.appending(path: "live")) }
    }

    var frameURL: URL { directory.appending(path: "frame.jpg") }
    var statusURL: URL { directory.appending(path: "status.json") }
    var stopURL: URL { directory.appending(path: "stop") }

    // MARK: The extension's side

    /// The latest frame, replacing the one before (there's only ever one on disk).
    public func writeFrame(_ jpeg: Data) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try jpeg.write(to: frameURL, options: [.atomic])
    }

    public func writeStatus(_ s: LiveStatus) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Wire.encoder().encode(s).write(to: statusURL, options: [.atomic])
    }

    /// The broadcast is over: the frame goes, and the status says why.
    public func finish(_ s: LiveStatus) {
        try? FileManager.default.removeItem(at: frameURL)
        try? writeStatus(s)
    }

    /// When the app last asked for a stop, if it did.
    public func stopRequested() -> Date? {
        guard let data = try? Data(contentsOf: stopURL), let t = Double(String(decoding: data, as: UTF8.self)) else { return nil }
        return Date(timeIntervalSince1970: t)
    }

    // MARK: The app's side

    public func status() -> LiveStatus? {
        guard let data = try? Data(contentsOf: statusURL) else { return nil }
        return try? Wire.decoder.decode(LiveStatus.self, from: data)
    }

    public func frame() -> Data? { try? Data(contentsOf: frameURL) }

    /// Asks the broadcast to stop: a file it checks with every frame, and a Darwin notification
    /// for a screen that isn't changing (no frames come then).
    public func requestStop(at now: Date = .now) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? Data(String(now.timeIntervalSince1970).utf8).write(to: stopURL, options: [.atomic])
    }

    /// Everything gone: after a meeting, or in tests.
    public func clear() { try? FileManager.default.removeItem(at: directory) }
}

/// Whether the broadcast extension may keep writing frames: a meeting is live on this phone (the
/// App Group mark of ADR-081), not paused (ADR-083), and the app hasn't asked it to stop since
/// it started. Answers why not, in the words iOS shows when the broadcast ends.
public func liveShareMayRun(mark: LiveMeetingMark?, stopAsked: Date?, startedAt: Date, now: Date = .now) -> String? {
    if let stopAsked, stopAsked >= startedAt.addingTimeInterval(-1) { return "You stopped sharing from the meeting." }
    guard let mark, mark.isCurrent(at: now) else { return "Sharing works only during a meeting in In the Loop." }
    if mark.paused == true { return "The meeting paused, so sharing stopped." }
    if mark.takesLive == false { return "Your Mac needs the newest In the Loop to watch your screen." }
    return nil
}
