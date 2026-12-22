import Foundation

/// Setting up Claude Code without Terminal (B35, ADR-139): the app runs Anthropic's own installer
/// and Claude Code's own browser sign-in, so nobody has to paste a command. The app still never
/// implements a login flow or touches Claude Code's credentials (ADR-002): `claude auth login`
/// opens the browser, takes the answer on its own localhost callback, and saves the login itself.
enum ClaudeSetup {
  /// The same line the window shows as the Terminal fallback (`CLAUDE_CODE_INSTALL`).
  static let installLine = "curl -fsSL https://claude.ai/install.sh | bash"

  private static let lock = NSLock()

  /// Runs the official installer. `done` gets nil once Claude Code is where the app looks for it,
  /// or a line to show. On the main queue.
  static func install(done: @escaping (String?) -> Void) {
    lock.lock()
    let busy = Box.shared.installing?.isRunning == true
    lock.unlock()
    if busy { return DispatchQueue.main.async { done("Claude Code is already installing.") } }
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/bash")
    // pipefail: a failed download must fail the run, not hand bash an empty script.
    p.arguments = ["-c", "set -o pipefail; /usr/bin/curl -fsSL https://claude.ai/install.sh | /bin/bash"]
    var env = ProcessInfo.processInfo.environment
    env["HOME"] = home
    env["PATH"] = "\(home)/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    p.environment = env
    run(p, slot: \.installing, limit: 300, label: "install") { code, tail in
      if code == 0, Account.claudeCode() != nil {
        // An update that left an older copy first in line would loop on "needs an update".
        return DispatchQueue.global(qos: .userInitiated).async {
          let old = Account.outdatedClaudeCode()
          DispatchQueue.main.async {
            done(old.map { "Claude Code is still version \($0) on this Mac. Update it from Terminal (below)." })
          }
        }
      }
      if code == nil { return done("Installing Claude Code took too long. Check your connection and try again.") }
      done(
        tail.localizedCaseInsensitiveContains("could not resolve")
          || tail.localizedCaseInsensitiveContains("curl:")
          ? "Couldn't download Claude Code. Are you online?"
          : "Claude Code didn't install. Try again, or install it from Terminal (below).")
    }
  }

  /// Claude Code's own sign-in: it opens the browser on claude.ai and waits for the person to
  /// finish there (up to ten minutes). `done` gets nil once Claude Code says it's signed in.
  static func signIn(done: @escaping (String?) -> Void) {
    guard let bin = Account.claudeCode() else {
      return DispatchQueue.main.async { done("Install Claude Code first.") }
    }
    cancelSignIn()  // a second click starts over and opens the browser again
    let p = Process()
    p.executableURL = URL(fileURLWithPath: bin)
    p.arguments = ["auth", "login", "--claudeai"]
    p.environment = Account.toolEnv()
    run(p, slot: \.signingIn, limit: 600, label: "sign-in") { code, _ in
      if code == nil { return done("Signing in took too long. Try again.") }
      DispatchQueue.global(qos: .userInitiated).async {
        let ok = code == 0 && Account.claudeCodeSignedIn()
        DispatchQueue.main.async {
          // A cancel ends the process too; the window already knows, so this is only a line.
          done(ok ? nil : "Claude Code didn't finish signing in. Try again.")
        }
      }
    }
  }

  /// Stops a sign-in that's waiting on the browser (the person closed the tab, or chose a key).
  static func cancelSignIn() {
    lock.lock()
    let p = Box.shared.signingIn
    Box.shared.signingIn = nil
    lock.unlock()
    if let p, p.isRunning { p.terminate() }
  }

  /// Starts `p` with no terminal, logs the last of its output, and gives up after `limit`
  /// seconds. `done` gets the exit code (nil on time-out) and the output's tail, on the main queue.
  private static func run(
    _ p: Process, slot: ReferenceWritableKeyPath<Box, Process?>, limit: Double, label: String,
    done: @escaping (Int32?, String) -> Void
  ) {
    let out = Pipe()
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = out
    p.standardError = out
    // Read as it comes, not to end of file: a child the installer leaves running could hold the
    // pipe open and the reply would never come.
    let buffer = Buffer()
    out.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil } else { buffer.append(d) }
    }
    var timedOut = false
    p.terminationHandler = { proc in
      out.fileHandleForReading.readabilityHandler = nil
      lock.lock()
      if Box.shared[keyPath: slot] === proc { Box.shared[keyPath: slot] = nil }
      lock.unlock()
      // The output holds a sign-in URL or download progress, never a secret; the tail is enough.
      let tail = String(decoding: buffer.tail(600), as: UTF8.self)
      Log.write("[setup] \(label) exited \(proc.terminationStatus)\(timedOut ? " (timed out)" : ""): \(tail.replacingOccurrences(of: "\n", with: " ⏎ "))")
      DispatchQueue.main.async { done(timedOut ? nil : proc.terminationStatus, tail) }
    }
    do {
      try p.run()
    } catch {
      Log.write("[setup] \(label) didn't start: \(error.localizedDescription)")
      try? out.fileHandleForWriting.close()
      return DispatchQueue.main.async { done(-1, "") }
    }
    try? out.fileHandleForWriting.close()
    lock.lock()
    Box.shared[keyPath: slot] = p
    lock.unlock()
    Log.write("[setup] \(label) started")
    DispatchQueue.global().asyncAfter(deadline: .now() + limit) {
      if p.isRunning {
        timedOut = true
        p.terminate()
      }
    }
  }

  /// A process's output so far, appended on the pipe's queue and read once it exits.
  final class Buffer {
    private let lock = NSLock()
    private var data = Data()
    func append(_ d: Data) {
      lock.lock()
      data.append(d)
      if data.count > 64_000 { data = data.suffix(8_000) }
      lock.unlock()
    }
    func tail(_ n: Int) -> Data {
      lock.lock()
      defer { lock.unlock() }
      return data.suffix(n)
    }
  }

  /// Holds the running processes so a key path can name either one.
  final class Box {
    static let shared = Box()
    var installing: Process?
    var signingIn: Process?
  }
}
