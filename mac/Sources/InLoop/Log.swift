import Foundation

/// Diagnostics for the spike: ~/Library/Logs/In the Loop/shell.log (and stderr). Apps opened
/// from Finder or `open` have no visible stderr, so without this a silent mic leaves no trace.
enum Log {
  static let url: URL = {
    let dir = FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Logs/In the Loop")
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

  static func write(_ msg: String) {
    let line = "\(time.string(from: Date())) \(msg)\n"
    lock.lock()
    defer { lock.unlock() }
    if let d = line.data(using: .utf8) {
      handle?.write(d)
      FileHandle.standardError.write(d)
    }
  }
}
