import Foundation

/// A folder of small JSON files in Application Support: written atomically (a crash never
/// leaves half a file), protected until first unlock, and kept out of iCloud and iTunes
/// backups (a backup restored to another phone shouldn't carry this Mac's loops).
public struct FileStore: Sendable {
    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// `Application Support/InLoop/<name>` for this app.
    public static func appSupport(_ name: String) -> FileStore {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return FileStore(directory: base.appending(path: "InLoop").appending(path: name))
    }

    public func url(_ key: String) -> URL {
        let safe = key.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" }
        return directory.appending(path: String(safe) + ".json")
    }

    public func write<T: Encodable>(_ value: T, to key: String) throws {
        try prepare()
        let data = try Wire.encoder().encode(value)
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtectionUntilFirstUserAuthentication)
        #endif
        let file = url(key)
        try data.write(to: file, options: options)
        var u = file
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? u.setResourceValues(values)
    }

    public func read<T: Decodable>(_ type: T.Type, from key: String) -> T? {
        guard let data = try? Data(contentsOf: url(key)) else { return nil }
        return try? Wire.decoder.decode(T.self, from: data)
    }

    public func remove(_ key: String) {
        try? FileManager.default.removeItem(at: url(key))
    }

    /// A file of raw bytes beside the JSON (a saved picture), under `files/`.
    public func dataURL(_ name: String) -> URL {
        let safe = name.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "." ? $0 : "_" }
        return directory.appending(path: "files").appending(path: String(safe))
    }

    public func writeData(_ data: Data, to name: String) throws {
        try prepare()
        let file = dataURL(name)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtectionUntilFirstUserAuthentication)
        #endif
        try data.write(to: file, options: options)
    }

    public func readData(_ name: String) -> Data? { try? Data(contentsOf: dataURL(name)) }

    public func removeData(_ name: String) { try? FileManager.default.removeItem(at: dataURL(name)) }

    /// Everything here, gone (unpairing).
    public func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func prepare() throws {
        guard !FileManager.default.fileExists(atPath: directory.path) else { return }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var d = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? d.setResourceValues(values)
    }
}
