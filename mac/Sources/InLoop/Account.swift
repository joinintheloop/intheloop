import Foundation
import Security

/// How the app reaches Claude (ADR-002): the person's own Anthropic API key, kept in the macOS
/// Keychain (the default), or, if they choose it, their own Claude Code login on this Mac. The
/// key never touches disk or the window; it reaches the service only in its environment.
enum Account {
  private static let service = "dev.intheloop.mac"
  private static let keyAccount = "anthropic-api-key"

  enum Mode: String { case apiKey = "api-key", login = "inherit-local-cli", none }

  static var mode: Mode {
    get {
      if let m = UserDefaults.standard.string(forKey: "authMode"), let mode = Mode(rawValue: m) {
        return mode
      }
      return apiKey() == nil ? .none : .apiKey
    }
    set { UserDefaults.standard.set(newValue.rawValue, forKey: "authMode") }
  }

  /// The environment the service starts with. Nothing when no choice was made (dev builds then
  /// fall back to the config file).
  static func serviceEnv() -> [String: String] {
    switch mode {
    case .apiKey:
      guard let key = apiKey() else { return [:] }
      return ["INLOOP_AUTH": "api-key", "ANTHROPIC_API_KEY": key]
    case .login:
      return ["INLOOP_AUTH": "inherit-local-cli"]
    case .none:
      // Nothing chosen yet: the packaged app doesn't quietly use a Claude login it finds on this Mac
      // (ADR-002). With no key to go with it, Claude isn't started.
      return Service.Launch.packaged() == nil ? [:] : ["INLOOP_AUTH": "api-key"]
    }
  }

  /// The environment for running the person's Claude Code from here. Apps opened from Finder get a
  /// minimal PATH, and a Claude Code installed with npm is a script that needs `node` on it.
  static func toolEnv() -> [String: String] {
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
    return env
  }

  static func status() -> [String: Any] {
    let key = apiKey()
    var s: [String: Any] = [
      "mode": mode == .none ? "none" : mode == .apiKey ? "api-key" : "login",
      "keyHint": key.map { "…" + $0.suffix(4) } ?? "",
      // A hint only: the app never reads Claude Code's credentials; Claude Code says itself.
      "loginLikely": claudeCodeSignedIn(),
      // Every mode runs the person's own Claude Code (ADR-021); dev builds use the SDK's copy.
      "claudeCode": Service.Launch.packaged() == nil || claudeCode() != nil,
    ]
    if Service.Launch.packaged() != nil, let old = outdatedClaudeCode() { s["outdated"] = old }
    return s
  }

  /// The oldest Claude Code the app works on (ADR-148). Keep in step with `OLDEST_CLAUDE_CODE` in
  /// src/core/runtime/claude-bin.ts.
  static let oldestClaudeCode = "2.1.280"

  /// The version of the person's Claude Code when it's too old, else nil. Nil too when it won't
  /// say: nobody is stopped on a guess. Runs `claude --version`: call it off the main thread.
  static func outdatedClaudeCode() -> String? {
    guard let bin = claudeCode(), let data = ask(bin, ["--version"]) else { return nil }
    // "2.1.356 (Claude Code)"
    let text = String(decoding: data, as: UTF8.self)
    guard let r = text.range(of: #"^\d+\.\d+\.\d+"#, options: .regularExpression) else { return nil }
    let version = String(text[r])
    return version.compare(oldestClaudeCode, options: .numeric) == .orderedAscending ? version : nil
  }

  /// What `bin args` prints, or nil when it doesn't start or answer in five seconds.
  private static func ask(_ bin: String, _ args: [String]) -> Data? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: bin)
    p.arguments = args
    p.environment = toolEnv()
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    p.terminationHandler = { _ in done.signal() }
    do { try p.run() } catch { return nil }
    if done.wait(timeout: .now() + 5) == .timedOut {
      p.terminate()
      return nil
    }
    return out.fileHandleForReading.readDataToEndOfFile()
  }

  /// Whether the person's Claude Code is signed in, from its own `claude auth status --json`
  /// (`"loggedIn": true|false`). The app never reads Claude Code's credentials itself. If Claude
  /// Code is missing, too old to have the command, or doesn't answer in a few seconds, falls back
  /// to "~/.claude exists", the old hint. Takes about 0.2 s: call it off the main thread.
  static func claudeCodeSignedIn() -> Bool {
    let fallback = FileManager.default.fileExists(
      atPath: FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude").path)
    guard let bin = claudeCode(), let data = ask(bin, ["auth", "status", "--json"]) else {
      return fallback
    }
    // Only a real answer counts; a usage error from an older Claude Code isn't "signed out".
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let loggedIn = json["loggedIn"] as? Bool
    else { return fallback }
    return loggedIn
  }

  /// Where the person's Claude Code is. Keep in step with `claudeCodeCandidates` in
  /// src/core/runtime/claude-bin.ts, which the service uses for every run.
  static func claudeCode() -> String? {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let path = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":")
    let candidates =
      ["\(home)/.local/bin/claude", "\(home)/.claude/local/claude", "/opt/homebrew/bin/claude",
       "/usr/local/bin/claude"] + path.map { "\($0)/claude" }
    return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
  }

  static func apiKey() -> String? {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: keyAccount, kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else {
      return nil
    }
    return String(data: d, encoding: .utf8)
  }

  static func saveKey(_ key: String) throws {
    let base: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: keyAccount,
    ]
    SecItemDelete(base as CFDictionary)
    var add = base
    add[kSecValueData as String] = Data(key.utf8)
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(add as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }

  static func deleteKey() {
    SecItemDelete(
      [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        kSecAttrAccount as String: keyAccount,
      ] as CFDictionary)
  }

  /// Checks a key against the models list, which is free. Returns an error message, or nil.
  static func validate(_ key: String, done: @escaping (String?) -> Void) {
    guard key.hasPrefix("sk-ant-"), key.count > 20 else {
      return done("That doesn't look like an Anthropic API key (they start with sk-ant-).")
    }
    var req = URLRequest(url: URL(string: "https://api.anthropic.com/v1/models?limit=1")!)
    req.setValue(key, forHTTPHeaderField: "x-api-key")
    req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
    req.timeoutInterval = 15
    URLSession.shared.dataTask(with: req) { _, resp, err in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let message: String? =
        err != nil ? "Couldn't reach Anthropic to check the key. Are you online?"
        : code == 200 ? nil
        : code == 401 ? "Anthropic didn't accept that key. Check it was copied in full."
        : code == 403 ? "That key doesn't have access. Check its workspace in the Anthropic Console."
        : "Anthropic answered \(code). Try again in a moment."
      DispatchQueue.main.async { done(message) }
    }.resume()
  }

  /// Whether the key's account is out of credit (B3). The models list answers 200 at a zero
  /// balance, so this asks for one token from the smallest model: a fraction of a thousandth of
  /// a cent when there is credit, and a 400 that says "credit balance" when there isn't. Anything
  /// else (offline, a retired model, an outage) counts as fine: the key already passed `validate`.
  static func outOfCredit(_ key: String, done: @escaping (Bool) -> Void) {
    var req = URLRequest(url: URL(string: "https://api.anthropic.com/v1/messages")!)
    req.httpMethod = "POST"
    req.setValue(key, forHTTPHeaderField: "x-api-key")
    req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    req.timeoutInterval = 15
    req.httpBody = try? JSONSerialization.data(withJSONObject: [
      "model": "claude-haiku-5-5", "max_tokens": 1,
      "messages": [["role": "user", "content": "Hi"]],
    ])
    URLSession.shared.dataTask(with: req) { data, resp, _ in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      let empty = noCredit(status: code, body: body)
      if empty { Log.write("[account] the key's account has no credit") }
      DispatchQueue.main.async { done(empty) }
    }.resume()
  }

  /// Anthropic's answer to a request from an account with no credit (`errors.ts` `billing`).
  static func noCredit(status: Int, body: String) -> Bool {
    status == 400 && body.range(of: "credit balance", options: .caseInsensitive) != nil
  }
}
