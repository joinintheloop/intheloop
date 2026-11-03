import Foundation

/// Where one piece of Connect's state lives: the Keychain for secrets (the pairing key, the space
/// keys, the Firebase refresh token), a protected file for progress (cursors, revisions), or
/// memory in tests. Load and save are synchronous and cheap.
public struct Vault<Value: Codable & Sendable>: Sendable {
    private let loadFn: @Sendable () -> Value?
    private let saveFn: @Sendable (Value?) -> Void

    public init(load: @escaping @Sendable () -> Value?, save: @escaping @Sendable (Value?) -> Void) {
        loadFn = load; saveFn = save
    }

    public func load() -> Value? { loadFn() }
    public func save(_ value: Value?) { saveFn(value) }

    /// A Keychain item (this device only, after first unlock, never backed up), as JSON.
    public static func keychain(_ account: String) -> Vault {
        Vault(load: {
            guard let s = Keychain.load(account: account) else { return nil }
            return try? Wire.decoder.decode(Value.self, from: Data(s.utf8))
        }, save: { value in
            guard let value, let data = try? Wire.encoder().encode(value) else {
                Keychain.delete(account: account)
                return
            }
            Keychain.save(String(decoding: data, as: UTF8.self), account: account)
        })
    }

    /// A file in Application Support (protected, excluded from backups).
    public static func file(_ store: FileStore, _ key: String) -> Vault {
        Vault(load: { store.read(Value.self, from: key) },
              save: { value in if let value { try? store.write(value, to: key) } else { store.remove(key) } })
    }

    /// In memory, for tests and fixture runs.
    public static func memory(_ initial: Value? = nil) -> Vault {
        let box = Box(initial)
        return Vault(load: { box.get() }, save: { box.set($0) })
    }

    private final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var value: Value?
        init(_ v: Value?) { value = v }
        func get() -> Value? { lock.withLock { value } }
        func set(_ v: Value?) { lock.withLock { value = v } }
    }
}

/// This phone's membership of one Mac's Connect space: the invite it came from (with the
/// pairing key), the challenge it claimed with, and the space keys the Mac wrapped for it.
public struct ConnectMembership: Codable, Sendable, Equatable {
    public var invite: ConnectInvite
    public var challenge: String
    /// The name it gave the Mac for itself.
    public var label: String
    public var approved: Bool
    /// Space keys by epoch, base64url.
    public var spaceKeys: [String: String]
    /// The Mac's name, from the key wrap.
    public var macName: String?

    public init(invite: ConnectInvite, challenge: String, label: String, approved: Bool = false,
                spaceKeys: [String: String] = [:], macName: String? = nil) {
        self.invite = invite; self.challenge = challenge; self.label = label; self.approved = approved
        self.spaceKeys = spaceKeys; self.macName = macName
    }
}

/// What the phone has accepted so far (not secret): the highest revision per document (a lower
/// one is a replay), where each meeting's events are, and loop names to their opaque ids.
public struct ConnectProgress: Codable, Sendable, Equatable {
    public var seen: [String: Int] = [:]
    public var cursors: [String: Int] = [:]
    public var loopIds: [String: String] = [:]
    /// Each board's snapshot document, by its key ("" for the account's) (ADR-067). Optional, so
    /// progress saved by an older app still decodes.
    public var boardIds: [String: String]?
    public var lastSync: Date?
    public init() {}
}

/// Everything Connect keeps on the phone, together, so unpairing can wipe it in one place.
public struct ConnectVaults: Sendable {
    public var membership: Vault<ConnectMembership>
    public var identity: Vault<FirebaseIdentity>
    public var progress: Vault<ConnectProgress>

    public init(membership: Vault<ConnectMembership>, identity: Vault<FirebaseIdentity>, progress: Vault<ConnectProgress>) {
        self.membership = membership; self.identity = identity; self.progress = progress
    }

    /// The app's: two Keychain items and a file.
    public static func device() -> ConnectVaults {
        ConnectVaults(membership: .keychain("connect-membership"), identity: .keychain("connect-identity"),
                      progress: .file(.appSupport("connect"), "progress"))
    }

    public static func memory() -> ConnectVaults {
        ConnectVaults(membership: .memory(), identity: .memory(), progress: .memory())
    }

    public func wipe() {
        membership.save(nil)
        identity.save(nil)
        progress.save(nil)
    }
}
