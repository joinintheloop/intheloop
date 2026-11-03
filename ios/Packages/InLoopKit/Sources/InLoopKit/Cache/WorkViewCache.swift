import CryptoKit
import Foundation

/// The last view of each piece of work the phone opened (`work:view` is live only), so a piece
/// looked at before still shows while the Mac sleeps. Per piece: the version, how many pages,
/// each page's height and parts, and the parts' JPEGs as files. A newer version replaces the
/// older one's pictures; the twelve most recently opened pieces are kept.
public struct WorkViewCache: Sendable {
    public let store: FileStore
    public static let keep = 12

    public init(store: FileStore = .appSupport("work-views")) {
        self.store = store
    }

    /// What's kept of one piece.
    public struct Record: Codable, Sendable, Hashable {
        public var project: String
        public var path: String
        public var kind: String
        public var title: String
        public var version: String
        public var pages: Int
        /// By page (from 1): its height and how many parts it has.
        public var pageInfo: [Int: PageInfo]
        public var savedAt: Date
        public var firstOnly: Bool?

        public struct PageInfo: Codable, Sendable, Hashable {
            public var height: Int
            public var parts: Int
            /// Part index → where it sits (top, height), for those kept.
            public var kept: [Int: [Int]]
        }

        public var isDeck: Bool { kind == "slides" || kind == "deck" }

        /// A page whose every part is here.
        public func complete(_ page: Int) -> Bool {
            guard let info = pageInfo[page] else { return false }
            return info.kept.count == info.parts
        }
    }

    private struct Index: Codable { var pieces: [String] }

    public func record(project: String, path: String) -> Record? {
        store.read(Record.self, from: Self.key(project, path))
    }

    /// Keeps one part the Mac sent.
    @discardableResult
    public func save(_ v: WorkView, project: String, at: Date = .now) -> Record? {
        guard let data = v.part.data else { return nil }
        let key = Self.key(project, v.path)
        var r = record(project: project, path: v.path)
        if r?.version != v.version {
            if let old = r { removeParts(old) }
            r = Record(project: project, path: v.path, kind: v.kind, title: v.title, version: v.version,
                       pages: v.pages, pageInfo: [:], savedAt: at, firstOnly: v.firstOnly)
        }
        guard var rec = r else { return nil }
        var info = rec.pageInfo[v.page] ?? .init(height: v.height, parts: v.parts, kept: [:])
        if info.parts != v.parts || info.height != v.height {
            // The same version cut for another route (Wi-Fi after Connect): start the page again.
            for i in info.kept.keys { store.removeData(Self.file(project, v.path, v.page, i)) }
            info = .init(height: v.height, parts: v.parts, kept: [:])
        }
        do { try store.writeData(data, to: Self.file(project, v.path, v.page, v.part.index)) } catch { return nil }
        info.kept[v.part.index] = [v.part.top, v.part.height]
        rec.pageInfo[v.page] = info
        rec.pages = v.pages
        rec.savedAt = at
        try? store.write(rec, to: key)
        remember(key)
        return rec
    }

    /// A kept part's JPEG.
    public func part(project: String, path: String, page: Int, index: Int) -> Data? {
        store.readData(Self.file(project, path, page, index))
    }

    public func clear() { store.removeAll() }

    // MARK: Internals

    private func remember(_ key: String) {
        var index = store.read(Index.self, from: "index") ?? Index(pieces: [])
        index.pieces.removeAll { $0 == key }
        index.pieces.append(key)
        while index.pieces.count > Self.keep {
            let old = index.pieces.removeFirst()
            if let r = store.read(Record.self, from: old) { removeParts(r) }
            store.remove(old)
        }
        try? store.write(index, to: "index")
    }

    private func removeParts(_ r: Record) {
        for (page, info) in r.pageInfo { for i in info.kept.keys { store.removeData(Self.file(r.project, r.path, page, i)) } }
    }

    /// File names by a hash of the loop and path: `FileStore` turns `/` and punctuation into
    /// `_`, so `docs/story.md` and `docs_story.md` would otherwise share one (Codex review).
    static func key(_ project: String, _ path: String) -> String {
        let digest = SHA256.hash(data: Data("\(project)\u{0}\(path)".utf8))
        return "wv-" + digest.prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    static func file(_ project: String, _ path: String, _ page: Int, _ index: Int) -> String {
        "\(key(project, path))-p\(page)-\(index).jpg"
    }
}
