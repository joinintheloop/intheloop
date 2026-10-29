import Foundation

/// The app's logic runs in Node (`src/service/stdio.ts`), because the Claude Agent SDK is
/// TypeScript. This spawns it and speaks its newline-delimited JSON-RPC: requests and results,
/// `event` notifications for the window, and `shell` requests (speech to play).
final class Service {
  private let proc = Process()
  private let input = Pipe()
  private let output = Pipe()
  private var buffer = Data()
  private var nextId = 0
  private var waiting: [Int: (Result<Any, Error>) -> Void] = [:]
  private let lock = NSLock()

  var onEvent: (([String: Any]) -> Void)?
  var onShell: (([String: Any]) -> Void)?
  var onReady: (() -> Void)?
  var onExit: ((Int32) -> Void)?

  struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  /// How to run the service: the bundled Node and service in the packaged app, or the repo's
  /// TypeScript through tsx in development.
  struct Launch {
    let node: URL
    let args: [String]
    let cwd: URL
    var env: [String: String] = [:]

    static func packaged() -> Launch? {
      guard let res = Bundle.main.resourceURL else { return nil }
      let entry = res.appendingPathComponent("service/dist/service/stdio.mjs")
      let node = res.appendingPathComponent("node/node")
      guard FileManager.default.fileExists(atPath: entry.path),
        FileManager.default.isExecutableFile(atPath: node.path)
      else { return nil }
      #if arch(arm64)
        let arch = "arm64"
      #else
        let arch = "x64"
      #endif
      let claude = res.appendingPathComponent(
        "service/node_modules/@anthropic-ai/claude-agent-sdk-darwin-\(arch)/claude")
      return Launch(
        node: node, args: [entry.path], cwd: res.appendingPathComponent("service"),
        env: ["INLOOP_CLAUDE_BIN": claude.path, "NODE_ENV": "production"])
    }

    static func dev(repo: URL) throws -> Launch {
      Launch(node: try Service.findNode(), args: ["--import", "tsx", "src/service/stdio.ts"], cwd: repo)
    }
  }

  init(_ launch: Launch) throws {
    proc.executableURL = launch.node
    proc.arguments = launch.args
    proc.currentDirectoryURL = launch.cwd
    var env = ProcessInfo.processInfo.environment
    env.merge(launch.env) { _, new in new }
    env["INLOOP_SHELL_TTS"] = "1"
    env["INLOOP_SHELL_SCREENSHOTS"] = "1"
    // Auth chosen in the app (ADR-002); never inherit a stray key from the launching shell.
    env.removeValue(forKey: "ANTHROPIC_API_KEY")
    env.removeValue(forKey: "INLOOP_AUTH")
    env.merge(Account.serviceEnv()) { _, new in new }
    // Apps launched from Finder get a minimal PATH; git lives in /usr/bin, dev tools in Homebrew.
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
    proc.environment = env
    proc.standardInput = input
    proc.standardOutput = output
    // The service's logs go to the same file as the shell's.
    proc.standardError = Log.handle ?? FileHandle.standardError
    output.fileHandleForReading.readabilityHandler = { [weak self] h in
      self?.receive(h.availableData)
    }
    proc.terminationHandler = { [weak self] p in
      DispatchQueue.main.async { self?.onExit?(p.terminationStatus) }
    }
    try proc.run()
  }

  static func findNode() throws -> URL {
    let candidates = [
      ProcessInfo.processInfo.environment["INLOOP_NODE"],
      "/opt/homebrew/bin/node", "/usr/local/bin/node",
    ].compactMap { $0 }
    for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
      return URL(fileURLWithPath: c)
    }
    throw Failure(message: "Node.js not found (set INLOOP_NODE)")
  }

  func call(_ method: String, _ params: [Any] = [], done: @escaping (Result<Any, Error>) -> Void) {
    lock.lock()
    nextId += 1
    let id = nextId
    waiting[id] = done
    lock.unlock()
    send(["id": id, "method": method, "params": params])
  }

  /// Fire and forget (e.g. `tts:done`).
  func notify(_ method: String, _ params: [Any] = []) {
    call(method, params) { _ in }
  }

  func stop() {
    try? input.fileHandleForWriting.close()
  }

  private func send(_ msg: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: msg) else { return }
    data.append(0x0A)
    input.fileHandleForWriting.write(data)
  }

  private func receive(_ chunk: Data) {
    guard !chunk.isEmpty else { return }
    buffer.append(chunk)
    while let nl = buffer.firstIndex(of: 0x0A) {
      let line = buffer[buffer.startIndex..<nl]
      buffer.removeSubrange(buffer.startIndex...nl)
      guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
        continue
      }
      DispatchQueue.main.async { self.dispatch(obj) }
    }
  }

  private func dispatch(_ msg: [String: Any]) {
    if let event = msg["event"] as? [String: Any] {
      onEvent?(event)
    } else if let shell = msg["shell"] as? [String: Any] {
      onShell?(shell)
    } else if msg["ready"] != nil {
      onReady?()
    } else if let id = msg["id"] as? Int {
      lock.lock()
      let done = waiting.removeValue(forKey: id)
      lock.unlock()
      if let err = msg["error"] as? [String: Any] {
        done?(.failure(Failure(message: err["message"] as? String ?? "error")))
      } else {
        done?(.success(msg["result"] ?? NSNull()))
      }
    }
  }
}
