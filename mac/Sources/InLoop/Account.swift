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
      return [:]
    }
  }

  static func status() -> [String: Any] {
    let key = apiKey()
    return [
      "mode": mode == .none ? "none" : mode == .apiKey ? "api-key" : "login",
      "keyHint": key.map { "…" + $0.suffix(4) } ?? "",
      // A hint only: the app never reads Claude Code's credentials.
      "loginLikely": FileManager.default.fileExists(
        atPath: FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude").path),
      // Every mode runs the person's own Claude Code (ADR-021); dev builds use the SDK's copy.
      "claudeCode": Service.Launch.packaged() == nil || claudeCode() != nil,
    ]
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
}
