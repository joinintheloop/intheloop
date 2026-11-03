import Foundation

/// The share sheet's way into a live meeting (ADR-081). The share extension can't reach the
/// Mac, so it hands the screenshot to the app through the App Group, the way saves go
/// (ADR-057), and rings the app with a Darwin notification; during a call the app is running
/// (the call's audio keeps it alive) and sends it at once.
///
///     <group>/meeting.json          `LiveMeetingMark`: a meeting is on, so the share sheet offers it
///                                   (and a live share may run, ADR-088)
///     <group>/screens/<id>.jpg      the screenshot, written first
///     <group>/screens/<id>.json     `PendingScreen`, written last and atomically
public struct LiveMeetingMark: Codable, Sendable, Hashable {
    public var project: String
    public var title: String?
    public var since: Date
    /// The Mac's hello listed `screen`; false: it's too old to take one.
    public var takesScreens: Bool?
    /// The meeting is paused (ADR-083): a live share stops (ADR-088). Absent in older marks.
    public var paused: Bool?
    /// The Mac's hello listed `screen-live`; false: it can't take a live share (ADR-088).
    public var takesLive: Bool?

    public init(project: String, title: String?, since: Date = .now, takesScreens: Bool?, paused: Bool? = nil, takesLive: Bool? = nil) {
        self.project = project; self.title = title; self.since = since; self.takesScreens = takesScreens
        self.paused = paused; self.takesLive = takesLive
    }

    /// A mark left by an app that was killed mid-meeting doesn't count for long: a meeting
    /// lasts an hour or two at most.
    public static let staleAfter: TimeInterval = 4 * 3600

    public func isCurrent(at now: Date = .now) -> Bool { now.timeIntervalSince(since) < Self.staleAfter }

    public static func load(from directory: URL? = AppGroup.directory(), at now: Date = .now) -> LiveMeetingMark? {
        guard let url = directory?.appending(path: "meeting.json"), let data = try? Data(contentsOf: url),
              let mark = try? Wire.decoder.decode(LiveMeetingMark.self, from: data), mark.isCurrent(at: now) else { return nil }
        return mark
    }

    public func save(to directory: URL? = AppGroup.directory()) {
        guard let directory else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? Wire.encoder().encode(self).write(to: directory.appending(path: "meeting.json"), options: [.atomic])
    }

    public static func remove(from directory: URL? = AppGroup.directory()) {
        guard let url = directory?.appending(path: "meeting.json") else { return }
        try? FileManager.default.removeItem(at: url)
    }
}

/// A screenshot waiting in the shared folder for the app to send.
public struct PendingScreen: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var at: Date
    public var from: ScreenSource
    public var note: String?

    public init(id: String = ScreenSend.newId(), at: Date = .now, from: ScreenSource = .share, note: String? = nil) {
        self.id = id; self.at = at; self.from = from; self.note = note
    }
}

public struct ScreenDrop: Sendable {
    public let directory: URL

    /// The Darwin notification the share extension posts after a drop.
    public static let notification = "com.intheloop.ios.screen"

    public init(directory: URL) { self.directory = directory }

    public static func shared() -> ScreenDrop? {
        AppGroup.directory().map { ScreenDrop(directory: $0.appending(path: "screens")) }
    }

    @discardableResult
    public func put(_ image: Data, _ pending: PendingScreen = PendingScreen()) throws -> PendingScreen {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let name = SaveDrop.safe(pending.id)
        try image.write(to: directory.appending(path: "\(name).jpg"), options: [.atomic])
        try Wire.encoder().encode(pending).write(to: directory.appending(path: "\(name).json"), options: [.atomic])
        return pending
    }

    /// What's waiting, oldest first, and what's too old to send (a screenshot is about now).
    public func pending(at now: Date = .now) -> (fresh: [PendingScreen], stale: [PendingScreen]) {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        let all = files.filter { $0.pathExtension == "json" }
            .compactMap { try? Data(contentsOf: $0) }
            .compactMap { try? Wire.decoder.decode(PendingScreen.self, from: $0) }
            .sorted { $0.at < $1.at }
        let fresh = all.filter { now.timeIntervalSince($0.at) <= ScreenLimits.freshFor }
        return (fresh, all.filter { now.timeIntervalSince($0.at) > ScreenLimits.freshFor })
    }

    public func image(_ p: PendingScreen) -> Data? {
        try? Data(contentsOf: directory.appending(path: "\(SaveDrop.safe(p.id)).jpg"))
    }

    public func remove(_ p: PendingScreen) {
        let name = SaveDrop.safe(p.id)
        try? FileManager.default.removeItem(at: directory.appending(path: "\(name).json"))
        try? FileManager.default.removeItem(at: directory.appending(path: "\(name).jpg"))
    }

    public func clear() { try? FileManager.default.removeItem(at: directory) }
}
