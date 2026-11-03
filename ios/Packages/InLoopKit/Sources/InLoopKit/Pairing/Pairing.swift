import Foundation
import Security

/// The paired Mac: what it's called, where it was, and which pairing this is. The secret that
/// goes with it is in the Keychain, never in this struct's file.
public struct Pairing: Codable, Sendable, Hashable {
    public var mac: String
    public var hosts: [String]
    public var port: Int
    public var id: String
    /// Fields of the link this version doesn't know, kept as given. Never Connect's: its pairing
    /// key belongs in the Keychain, not in this struct's file (see `Link.invite`).
    public var extra: [String: String]

    public init(mac: String, hosts: [String] = [], port: Int = Pairing.defaultPort, id: String, extra: [String: String] = [:]) {
        self.mac = mac; self.hosts = hosts; self.port = port; self.id = id; self.extra = extra
    }

    public static let defaultPort = 47_930

    /// A pairing link the Mac showed: `inloop://pair?mac=…&hosts=…&port=…&id=…&secret=…`, and,
    /// when Connect is on there, `&cu=…&cm=…&ci=…&ck=…&cx=…` (the invite; ADR-041, 046).
    public struct Link: Sendable, Hashable {
        public var pairing: Pairing
        public var secret: String
        /// Connect's invite, when the link carries a whole, well-formed one.
        public var invite: ConnectInvite?
    }

    /// The link fields that belong to Connect's invite.
    public static let connectFields: Set<String> = ["cu", "cm", "ci", "ck", "cx"]

    /// Reads a pairing link, scanned, opened or pasted. Tolerates whitespace around it and a
    /// link wrapped in other text (a message that says "here's the link: inloop://…").
    public static func parse(_ text: String) -> Link? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate: String
        if let r = trimmed.range(of: "inloop://pair") {
            candidate = String(trimmed[r.lowerBound...].prefix { !$0.isWhitespace && $0 != "\"" && $0 != ">" })
        } else {
            candidate = trimmed
        }
        guard let comps = URLComponents(string: candidate),
              comps.scheme?.lowercased() == "inloop", comps.host?.lowercased() == "pair",
              let items = comps.percentEncodedQueryItems
        else { return nil }
        // The Mac writes the query with URLSearchParams, which spells a space "+" (form
        // encoding); URLComponents alone would show "Jack's+Mac+mini". No value here has a
        // literal "+" (the secrets and keys are base64url), so "+" is always a space.
        var q: [String: String] = [:]
        for item in items {
            guard let raw = item.value, let v = raw.replacingOccurrences(of: "+", with: " ").removingPercentEncoding,
                  let name = item.name.removingPercentEncoding else { continue }
            q[name] = v
        }
        guard let secret = q["secret"], secret.count >= 16, secret.count <= 200,
              let id = q["id"], !id.isEmpty, id.count <= 80
        else { return nil }
        let hosts = (q["hosts"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let port = q["port"].flatMap(Int.init).flatMap { (1...65_535).contains($0) ? $0 : nil } ?? defaultPort
        let known: Set<String> = ["mac", "hosts", "port", "id", "secret"]
        let extra = q.filter { !known.contains($0.key) && !connectFields.contains($0.key) }
        let mac = (q["mac"]?.isEmpty == false ? q["mac"]! : "your Mac")
        return Link(pairing: Pairing(mac: String(mac.prefix(80)), hosts: Array(hosts.prefix(8)), port: port, id: id, extra: extra),
                    secret: secret, invite: ConnectInvite(fields: q))
    }
}

/// The pairing secret, in the Keychain: this device only, readable after first unlock (so a
/// background refresh can use it), never in a backup.
public enum Keychain {
    public static let service = "com.intheloop.ios.pairing"

    @discardableResult
    public static func save(_ secret: String, account: String) -> Bool {
        let base = query(account)
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = Data(secret.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        #if targetEnvironment(simulator)
        // An unsigned simulator build (scripts/ios-shots.sh builds with signing off) has no
        // keychain entitlement. Simulator only: keep it in the app's protected files instead.
        if status == errSecMissingEntitlement {
            return (try? simulatorStore.write([account: secret], to: account)) != nil
        }
        #endif
        return status == errSecSuccess
    }

    public static func load(account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else {
            #if targetEnvironment(simulator)
            return simulatorStore.read([String: String].self, from: account)?[account]
            #else
            return nil
            #endif
        }
        return String(data: d, encoding: .utf8)
    }

    public static func delete(account: String) {
        SecItemDelete(query(account) as CFDictionary)
        #if targetEnvironment(simulator)
        simulatorStore.remove(account)
        #endif
    }

    #if targetEnvironment(simulator)
    private static var simulatorStore: FileStore { .appSupport("simulator-keychain") }
    #endif

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }
}
