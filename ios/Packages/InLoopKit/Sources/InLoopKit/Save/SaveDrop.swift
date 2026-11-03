import Foundation

/// The app and its share extension share one folder (the App Group, ADR-057). The extension
/// can't wait for a Mac, so a save made in the share sheet is written here at once, and the app
/// picks it up the next time it runs and puts it in its save outbox, which delivers it.
///
///     <group>/saves/<id>.json    a `PendingSave`, written last and atomically
///     <group>/saves/<id>.jpg     its picture, if any, written first
///     <group>/loops.json         `SharedLoops`: what the extension's picker offers
public enum AppGroup {
    /// From Info.plist's `InLoopAppGroup`, which Config/Base.xcconfig sets (`INLOOP_APP_GROUP`),
    /// so a change of bundle id is one line there.
    public static var id: String {
        (Bundle.main.object(forInfoDictionaryKey: "InLoopAppGroup") as? String).flatMap { $0.isEmpty || $0.hasPrefix("$(") ? nil : $0 }
            ?? "group.com.intheloop.ios"
    }

    /// The shared folder, or nil when this build has no App Group (a Swift test on the Mac).
    public static func directory(_ id: String = AppGroup.id) -> URL? {
        if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) { return url }
        #if targetEnvironment(simulator)
        // Simulator builds are unsigned (ADR-052), so they carry no entitlements and get no
        // group container. The app and its extension share a folder of the simulated device
        // instead; simulator processes aren't sandboxed from it. Never on a real iPhone.
        if let device = ProcessInfo.processInfo.environment["SIMULATOR_SHARED_RESOURCES_DIRECTORY"] {
            return URL(fileURLWithPath: device).appending(path: "Library/InLoopAppGroup/\(id)")
        }
        #endif
        return nil
    }
}

/// A save waiting in the shared folder for the app.
public struct PendingSave: Codable, Sendable, Hashable, Identifiable {
    /// The command id it will travel with, chosen when it was saved, so a pick-up that's
    /// interrupted and repeated still sends it once.
    public var id: String
    public var savedAt: Date
    public var save: MoodboardSave
    /// The picture's file beside it (`<id>.jpg`), for an image.
    public var imageFile: String?

    public init(id: String = PhoneEnvelope.newId(), savedAt: Date = .now, save: MoodboardSave, imageFile: String? = nil) {
        self.id = id; self.savedAt = savedAt; self.save = save; self.imageFile = imageFile
    }
}

public struct SaveDrop: Sendable {
    public let directory: URL

    public init(directory: URL) { self.directory = directory }

    /// `<group>/saves`, or nil without an App Group.
    public static func shared() -> SaveDrop? {
        AppGroup.directory().map { SaveDrop(directory: $0.appending(path: "saves")) }
    }

    /// Writes a save (and its picture) for the app to pick up. The picture goes first, so the
    /// app never sees a save whose picture isn't there yet.
    @discardableResult
    public func put(_ save: MoodboardSave, image: Data? = nil, id: String = PhoneEnvelope.newId(), at now: Date = .now) throws -> PendingSave {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var pending = PendingSave(id: id, savedAt: now, save: save)
        if let image {
            let name = "\(Self.safe(id)).jpg"
            try image.write(to: directory.appending(path: name), options: [.atomic])
            pending.imageFile = name
        }
        try Wire.encoder().encode(pending).write(to: file(id), options: [.atomic])
        return pending
    }

    /// Everything waiting, oldest first.
    public func pending() -> [PendingSave] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }
            .compactMap { try? Data(contentsOf: $0) }
            .compactMap { try? Wire.decoder.decode(PendingSave.self, from: $0) }
            .sorted { $0.savedAt < $1.savedAt }
    }

    public func image(_ p: PendingSave) -> Data? {
        p.imageFile.flatMap { try? Data(contentsOf: directory.appending(path: $0)) }
    }

    /// Done with one (it's in the app's outbox now).
    public func remove(_ p: PendingSave) {
        try? FileManager.default.removeItem(at: file(p.id))
        if let f = p.imageFile { try? FileManager.default.removeItem(at: directory.appending(path: f)) }
    }

    /// Everything gone (unpairing).
    public func clear() { try? FileManager.default.removeItem(at: directory) }

    private func file(_ id: String) -> URL { directory.appending(path: "\(Self.safe(id)).json") }

    static func safe(_ id: String) -> String {
        String(id.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" })
    }
}

/// What the share extension shows: is this iPhone paired, with which Mac, and its loops (from
/// the last Today the app saw).
public struct SharedLoops: Codable, Sendable, Hashable {
    public struct Loop: Codable, Sendable, Hashable, Identifiable {
        public var name: String
        public var title: String
        public var id: String { name }
        public init(name: String, title: String) { self.name = name; self.title = title }
    }

    public var mac: String?
    public var loops: [Loop]
    /// False when the Mac said it can't take saves yet (an older In the Loop).
    public var takesSaves: Bool?
    public var updatedAt: Date

    public init(mac: String?, loops: [Loop], takesSaves: Bool? = nil, updatedAt: Date = .now) {
        self.mac = mac; self.loops = loops; self.takesSaves = takesSaves; self.updatedAt = updatedAt
    }

    public static func load(from directory: URL? = AppGroup.directory()) -> SharedLoops? {
        guard let url = directory?.appending(path: "loops.json"), let data = try? Data(contentsOf: url) else { return nil }
        return try? Wire.decoder.decode(SharedLoops.self, from: data)
    }

    public func save(to directory: URL? = AppGroup.directory()) {
        guard let directory else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? Wire.encoder().encode(self).write(to: directory.appending(path: "loops.json"), options: [.atomic])
    }

    public static func remove(from directory: URL? = AppGroup.directory()) {
        guard let url = directory?.appending(path: "loops.json") else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
