import Foundation

/// The last snapshot of each kind the Mac sent, so the phone has something true to show when
/// the Mac is asleep ("showing what you saw 12 min ago"). One file per kind: `home`,
/// `loop-<name>`. Plain JSON for now; Connect may wrap it in encryption later.
public struct SnapshotCache: Sendable {
    public let store: FileStore

    public init(store: FileStore = .appSupport("cache")) {
        self.store = store
    }

    /// A snapshot as it was saved, with when the phone received it.
    public struct Entry: Codable, Sendable, Hashable {
        public var envelope: PhoneEnvelope
        public var receivedAt: Date

        public init(envelope: PhoneEnvelope, receivedAt: Date) {
            self.envelope = envelope; self.receivedAt = receivedAt
        }
    }

    public func save(_ envelope: PhoneEnvelope, receivedAt: Date = .now) throws {
        guard let snap = envelope.snapshot else { return }
        try store.write(Entry(envelope: envelope, receivedAt: receivedAt), to: Self.key(snap))
    }

    public func load(_ request: SnapshotRequest) -> Entry? {
        store.read(Entry.self, from: request.key)
    }

    /// Every cached loop and Today, for a cold start.
    public func loadAll() -> [Entry] {
        let files = (try? FileManager.default.contentsOfDirectory(at: store.directory, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }.compactMap {
            store.read(Entry.self, from: $0.deletingPathExtension().lastPathComponent)
        }
    }

    public func clear() { store.removeAll() }

    static func key(_ s: Snapshot) -> String {
        s.request?.key ?? s.name
    }
}
