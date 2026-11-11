import Foundation

/// Diagnostics for the spike: ~/Library/Logs/In the Loop/shell.log (and stderr). Apps opened
/// from Finder or `open` have no visible stderr, so without this a silent mic leaves no trace.
/// `INLOOP_LOG_DIR` puts it elsewhere: the smoke and timing scripts point it at their throwaway
/// home, so the owner's log holds only his own app.
enum Log {
  static let url: URL = {
    let custom = ProcessInfo.processInfo.environment["INLOOP_LOG_DIR"].flatMap { $0.isEmpty ? nil : $0 }
    let dir = custom.map { URL(fileURLWithPath: $0, isDirectory: true) }
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/In the Loop")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("shell.log")
  }()
  static let handle: FileHandle? = {
    if !FileManager.default.fileExists(atPath: url.path) {
      FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    let h = try? FileHandle(forWritingTo: url)
    h?.seekToEndOfFile()
    return h
  }()
  private static let lock = NSLock()
  // Milliseconds, so speech latency (join → first sound, end of speech → reply) can be read
  // straight from the log.
  private static let time: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()

  /// At launch: a log past 5 MB becomes shell.log.1 (one old file is kept), so it can't grow
  /// without end on a Mac that runs the app for months. Called before the first write.
  static func rotate() {
    let fm = FileManager.default
    guard let size = (try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int, size > 5_000_000 else { return }
    let old = url.appendingPathExtension("1")
    try? fm.removeItem(at: old)
    try? fm.moveItem(at: url, to: old)
  }

  static func write(_ msg: String) {
    let line = "\(time.string(from: Date())) \(msg)\n"
    lock.lock()
    defer { lock.unlock() }
    if let d = line.data(using: .utf8) {
      // Several copies of the app (a smoke run beside the owner's) share this file: each write
      // goes at the end as it is now, not where this copy last wrote, which overwrote the other
      // copy's lines mid-line ("[voic2026-11-02T01:45:42…", 2026-11-01).
      handle?.seekToEndOfFile()
      handle?.write(d)
      FileHandle.standardError.write(d)
    }
  }
}
