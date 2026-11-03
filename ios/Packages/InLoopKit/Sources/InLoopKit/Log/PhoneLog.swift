import Foundation
#if canImport(OSLog)
import OSLog
#endif

/// The iPhone's own log, for debugging meetings after the fact (ADR-086). Every line goes to a
/// rolling file in the app's container (about 2 MB: four files of 512 KB) and to the system log,
/// and, while the Mac is connected, to the Mac (`LogShipper`, `log:append`), where it lands in
/// `phone.log` beside the Mac's `shell.log`.
///
/// Privacy: lines hold no transcript and none of Claude's words, only lengths, ids and timing.
/// `PhoneLog.said(_:)` is how a line mentions something said: "42 chars", or, with Detailed
/// meeting logs on (You › Developer), the words too. Logs stay on the phone and the person's own
/// Mac; through Connect they travel sealed like every command.

public enum LogLevel: String, Codable, Sendable, CaseIterable {
    case debug, info, warn, error
}

/// What a line is about. Names are the Mac's `--category` filter.
public enum LogCategory: String, Codable, Sendable, CaseIterable {
    case voice, audio, recognizer, transport, meeting, stage, ui, pip, connect, app, screen
}

/// One line, as kept on the phone and sent to the Mac (`PhoneLogLine` in protocol.ts).
public struct LogLine: Codable, Sendable, Hashable {
    /// Up by one per line for the life of the install (it survives relaunches).
    public var seq: Int
    /// Milliseconds since the epoch, by the phone's clock.
    public var t: Int64
    public var level: String
    public var cat: String
    public var msg: String
    /// The loop of the meeting this phone was in, and its own id for that meeting.
    public var loop: String?
    public var mtg: String?

    public init(seq: Int, t: Int64, level: LogLevel, cat: LogCategory, msg: String, loop: String? = nil, mtg: String? = nil) {
        self.seq = seq; self.t = t; self.level = level.rawValue; self.cat = cat.rawValue; self.msg = msg
        self.loop = loop; self.mtg = mtg
    }
}

/// The lines on disk and the ones the Mac hasn't acknowledged yet. Thread-safe: logging is a
/// lock, an append to memory and a write queued on a background queue, so a log call never waits
/// on the disk (the meeting's audio and captions are on the main actor).
public final class LogStore: @unchecked Sendable {
    /// Where the files are; nil keeps everything in memory (fixture runs, the demo).
    public let directory: URL?
    public let maxFileBytes: Int
    public let keepFiles: Int
    /// The most unsent lines held for the Mac; past it, the oldest wait only on disk.
    public let memoryLimit: Int

    private let lock = NSLock()
    private let queue = DispatchQueue(label: "com.intheloop.log", qos: .utility)
    private var seq = 0
    private var acked = 0
    private var pending: [LogLine] = []
    private var currentBytes = 0
    private var handle: FileHandle?
    /// Random per install of the app: a reinstall's seq 1 isn't taken for a line the Mac has.
    public let install: String

    struct State: Codable { var install: String; var acked: Int }

    public init(directory: URL?, maxFileBytes: Int = 512 * 1024, keepFiles: Int = 4, memoryLimit: Int = 4000) {
        self.directory = directory
        self.maxFileBytes = maxFileBytes
        self.keepFiles = max(2, keepFiles)
        self.memoryLimit = memoryLimit
        var install = UUID().uuidString
        var acked = 0
        if let directory {
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            if let data = try? Data(contentsOf: directory.appending(path: "state.json")),
               let s = try? JSONDecoder().decode(State.self, from: data) {
                install = s.install
                acked = s.acked
            }
            // Pick up where the last launch left off: the seq goes on, and lines the Mac never
            // acknowledged are sent after all.
            let lines = Self.read(files: Self.files(in: directory, keep: max(2, keepFiles)))
            seq = max(lines.last?.seq ?? 0, acked)
            pending = Array(lines.filter { $0.seq > acked }.suffix(memoryLimit))
            currentBytes = (try? FileManager.default.attributesOfItem(atPath: Self.current(directory).path)[.size] as? Int) ?? 0
        }
        self.acked = acked
        self.install = install
        if directory != nil { saveState() }
    }

    /// The app's own: Application Support/InLoop/logs, kept out of backups.
    public static func appSupport() -> LogStore {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        var dir = base.appending(path: "InLoop").appending(path: "logs")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return LogStore(directory: dir)
    }

    /// Adds a line: numbered, kept for the Mac, written to the file soon after.
    @discardableResult
    public func append(_ level: LogLevel, _ cat: LogCategory, _ msg: String, loop: String? = nil, mtg: String? = nil,
                       at date: Date = Date()) -> LogLine {
        let line: LogLine = lock.withLock {
            seq += 1
            let l = LogLine(seq: seq, t: Int64((date.timeIntervalSince1970 * 1000).rounded()), level: level, cat: cat,
                            msg: String(msg.prefix(2000)), loop: loop, mtg: mtg)
            pending.append(l)
            if pending.count > memoryLimit { pending.removeFirst(pending.count - memoryLimit) }
            return l
        }
        if directory != nil, let data = try? JSONEncoder().encode(line) {
            queue.async { [self] in write(data + Data([0x0A])) }
        }
        return line
    }

    /// The last line's seq.
    public var lastSeq: Int { lock.withLock { seq } }
    /// The last seq the Mac said it kept.
    public var ackedSeq: Int { lock.withLock { acked } }
    /// How many lines wait for the Mac.
    public var unsentCount: Int { lock.withLock { pending.count } }

    /// Lines the Mac hasn't acknowledged, oldest first.
    public func unsent() -> [LogLine] { lock.withLock { pending } }

    /// The Mac kept every line up to `through`: they're let go here (still in the file).
    public func acknowledge(through: Int) {
        let changed: Bool = lock.withLock {
            guard through > acked else { return false }
            acked = min(through, seq)
            pending.removeAll { $0.seq <= acked }
            return true
        }
        if changed, directory != nil { saveState() }
    }

    /// Every line still on disk, oldest first (for tests, and a future "share log").
    public func linesOnDisk() -> [LogLine] {
        flush()
        guard let directory else { return [] }
        return Self.read(files: Self.files(in: directory, keep: keepFiles))
    }

    /// Waits for queued writes (tests; going to the background).
    public func flush() {
        queue.sync { try? handle?.synchronize() }
    }

    /// The log files, oldest first.
    public var files: [URL] {
        guard let directory else { return [] }
        return Self.files(in: directory, keep: keepFiles)
    }

    // MARK: Files

    static func current(_ dir: URL) -> URL { dir.appending(path: "phone.jsonl") }
    static func rotated(_ dir: URL, _ n: Int) -> URL { dir.appending(path: "phone.\(n).jsonl") }

    static func files(in dir: URL, keep: Int) -> [URL] {
        let fm = FileManager.default
        return ((1..<keep).reversed().map { rotated(dir, $0) } + [current(dir)]).filter { fm.fileExists(atPath: $0.path) }
    }

    static func read(files: [URL]) -> [LogLine] {
        var out: [LogLine] = []
        for f in files {
            guard let data = try? Data(contentsOf: f) else { continue }
            for chunk in data.split(separator: 0x0A) where !chunk.isEmpty {
                if let l = try? JSONDecoder().decode(LogLine.self, from: Data(chunk)) { out.append(l) }
            }
        }
        return out
    }

    /// On the log queue only.
    private func write(_ data: Data) {
        guard let directory else { return }
        if currentBytes > 0, currentBytes + data.count > maxFileBytes { rotate(directory) }
        if handle == nil {
            let url = Self.current(directory)
            if !FileManager.default.fileExists(atPath: url.path) {
                var attrs: [FileAttributeKey: Any] = [:]
                #if os(iOS)
                attrs[.protectionKey] = FileProtectionType.completeUntilFirstUserAuthentication
                #endif
                FileManager.default.createFile(atPath: url.path, contents: nil, attributes: attrs)
            }
            handle = try? FileHandle(forWritingTo: url)
            _ = try? handle?.seekToEnd()
        }
        try? handle?.write(contentsOf: data)
        currentBytes += data.count
    }

    /// phone.jsonl → phone.1.jsonl → …; the oldest (phone.<keep-1>) goes.
    private func rotate(_ dir: URL) {
        try? handle?.close()
        handle = nil
        let fm = FileManager.default
        try? fm.removeItem(at: Self.rotated(dir, keepFiles - 1))
        for n in stride(from: keepFiles - 2, through: 1, by: -1) {
            try? fm.moveItem(at: Self.rotated(dir, n), to: Self.rotated(dir, n + 1))
        }
        try? fm.moveItem(at: Self.current(dir), to: Self.rotated(dir, 1))
        currentBytes = 0
    }

    private func saveState() {
        guard let directory else { return }
        let s = lock.withLock { State(install: install, acked: acked) }
        if let data = try? JSONEncoder().encode(s) {
            try? data.write(to: directory.appending(path: "state.json"), options: .atomic)
        }
    }
}

/// The app's one log: where lines go, the meeting they're in, and whether they may hold words.
public final class PhoneLog: @unchecked Sendable {
    public static let shared = PhoneLog()

    private let lock = NSLock()
    private var _store = LogStore(directory: nil)
    private var _loop: String?
    private var _mtg: String?

    /// You › Developer › Detailed meeting logs: lines may hold what was said. Off by default.
    public static let detailedKey = "inloop.log.detailed"

    /// Where lines go: in memory until the app sets its file store at launch.
    public var store: LogStore {
        get { lock.withLock { _store } }
        set { lock.withLock { _store = newValue } }
    }

    public var detailed: Bool {
        get { UserDefaults.standard.bool(forKey: Self.detailedKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.detailedKey) }
    }

    /// The meeting this phone is in now (its loop, and an id made when it joined), for every line
    /// until it leaves. Nil, nil between meetings.
    public func inMeeting(loop: String?, id: String?) {
        lock.withLock { _loop = loop; _mtg = id }
    }

    public var meeting: (loop: String?, id: String?) { lock.withLock { (_loop, _mtg) } }

    /// A short id for a meeting on this phone.
    public static func newMeetingId() -> String {
        "p" + String(UUID().uuidString.prefix(8)).lowercased()
    }

    @discardableResult
    public func log(_ level: LogLevel, _ cat: LogCategory, _ msg: String) -> LogLine {
        let (s, loop, mtg) = lock.withLock { (_store, _loop, _mtg) }
        return s.append(level, cat, msg, loop: loop, mtg: mtg)
    }

    /// Something said (by the person or by Claude), as a line may mention it: its length, or with
    /// Detailed meeting logs on, the words too.
    public static func said(_ text: String, detailed: Bool = PhoneLog.shared.detailed) -> String {
        let n = text.count
        guard detailed else { return "\(n) chars" }
        let clipped = text.count > 300 ? String(text.prefix(300)) + "…" : text
        return "\(n) chars \"\(clipped.replacingOccurrences(of: "\n", with: " "))\""
    }
}

/// A category's logger: `log.info("…")` goes to the phone's log and to the system log. What
/// replaces the app's `os.Logger`s (their messages were all public anyway).
public struct PhoneLogger: Sendable {
    public let category: LogCategory
    #if canImport(OSLog)
    private let os: Logger
    #endif

    public init(_ category: LogCategory) {
        self.category = category
        #if canImport(OSLog)
        os = Logger(subsystem: "com.intheloop.ios", category: category.rawValue)
        #endif
    }

    public func debug(_ msg: String) { write(.debug, msg) }
    public func info(_ msg: String) { write(.info, msg) }
    public func warn(_ msg: String) { write(.warn, msg) }
    public func error(_ msg: String) { write(.error, msg) }

    private func write(_ level: LogLevel, _ msg: String) {
        PhoneLog.shared.log(level, category, msg)
        #if canImport(OSLog)
        switch level {
        case .debug: os.debug("\(msg, privacy: .public)")
        case .info: os.info("\(msg, privacy: .public)")
        case .warn: os.warning("\(msg, privacy: .public)")
        case .error: os.error("\(msg, privacy: .public)")
        }
        #endif
    }
}
