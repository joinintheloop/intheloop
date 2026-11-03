import CryptoKit
import Foundation

/// Connect's shape in Firestore, the phone's half of `src/phone/cloud-model.ts` (ADR-041):
///
///     users/{U}/macs/{M}                          the Mac: epoch, awake, lastSeen
///     users/{U}/macs/{M}/devices/{P}              this phone's membership (active or revoked)
///     users/{U}/macs/{M}/devices/{P}/keys/{e}     the space key for epoch e, wrapped for it
///     users/{U}/macs/{M}/snapshots/{home|loop-…}  sealed snapshot envelopes
///     users/{U}/macs/{M}/mailbox/{P}/commands/{C} what the phone asked
///     users/{U}/macs/{M}/mailbox/{P}/receipts/{C} the Mac's answer
///     users/{U}/macs/{M}/meetings/{S}(/events/n)  a live meeting and its event batches
///     pairings/{I}(/claims/{P})                   a ten-minute invite and this phone's claim
///
/// U is the Mac's anonymous uid, M a random Mac id, P this phone's own anonymous uid.
public enum ConnectPaths {
    public static func mac(_ U: String, _ M: String) -> String { "users/\(U)/macs/\(M)" }
    public static func device(_ U: String, _ M: String, _ P: String) -> String { "\(mac(U, M))/devices/\(P)" }
    public static func wrap(_ U: String, _ M: String, _ P: String, _ e: Int) -> String { "\(device(U, M, P))/keys/\(e)" }
    public static func snapshot(_ U: String, _ M: String, _ S: String) -> String { "\(mac(U, M))/snapshots/\(S)" }
    public static func commands(_ U: String, _ M: String, _ P: String) -> String { "\(mac(U, M))/mailbox/\(P)/commands" }
    public static func command(_ U: String, _ M: String, _ P: String, _ C: String) -> String { "\(commands(U, M, P))/\(C)" }
    public static func receipt(_ U: String, _ M: String, _ P: String, _ C: String) -> String { "\(mac(U, M))/mailbox/\(P)/receipts/\(C)" }
    public static func meetings(_ U: String, _ M: String) -> String { "\(mac(U, M))/meetings" }
    public static func meeting(_ U: String, _ M: String, _ S: String) -> String { "\(meetings(U, M))/\(S)" }
    public static func events(_ U: String, _ M: String, _ S: String) -> String { "\(meeting(U, M, S))/events" }
    public static func pairing(_ I: String) -> String { "pairings/\(I)" }
    public static func claim(_ I: String, _ P: String) -> String { "pairings/\(I)/claims/\(P)" }
}

/// The key schedule (`keys` in cloud-model.ts): the pairing key (one per invite, so per phone)
/// keys everything between this phone and the Mac alone; the space key (one per epoch) keys
/// what every paired phone reads.
public enum ConnectKeys {
    public static func claim(_ pair: SymmetricKey, _ U: String, _ M: String, _ I: String) throws -> SymmetricKey {
        try EnvelopeCrypto.deriveKey(root: pair, purpose: .claim, context: [U, M, I])
    }
    public static func wrap(_ pair: SymmetricKey, _ U: String, _ M: String, _ P: String) throws -> SymmetricKey {
        try EnvelopeCrypto.deriveKey(root: pair, purpose: .wrap, context: [U, M, P])
    }
    public static func command(_ pair: SymmetricKey, _ U: String, _ M: String, _ P: String) throws -> SymmetricKey {
        try EnvelopeCrypto.deriveKey(root: pair, purpose: .command, context: [U, M, P])
    }
    public static func receipt(_ pair: SymmetricKey, _ U: String, _ M: String, _ P: String) throws -> SymmetricKey {
        try EnvelopeCrypto.deriveKey(root: pair, purpose: .receipt, context: [U, M, P])
    }
    public static func content(_ purpose: SealPurpose, _ space: SymmetricKey, _ U: String, _ M: String, _ e: Int) throws -> SymmetricKey {
        try EnvelopeCrypto.deriveKey(root: space, purpose: purpose, context: [U, M, String(e)])
    }
}

/// How long things live (cloud-model.ts).
public enum ConnectTTL {
    /// A meeting call is useless a minute later; the rules allow up to two.
    public static let live: TimeInterval = 2 * 60
    /// Notes and answers wait this long for a sleeping Mac.
    public static let durable: TimeInterval = 30 * 86_400
    /// An awake Mac says so every ten minutes; the phone calls it asleep after 2.5 of those.
    public static let asleepAfter: TimeInterval = 25 * 60
}

/// The Connect part of a pairing link: `cu` (U), `cm` (M), `ci` (invite id), `ck` (the pairing
/// key, base64url), `cx` (expiry, ms). The rest of the link is the LAN pairing.
public struct ConnectInvite: Sendable, Hashable, Codable {
    public var owner: String
    public var mac: String
    public var invite: String
    /// The 32-byte pairing key, base64url without padding.
    public var pairKey: String
    public var expiresAt: Date

    public init(owner: String, mac: String, invite: String, pairKey: String, expiresAt: Date) {
        self.owner = owner; self.mac = mac; self.invite = invite; self.pairKey = pairKey; self.expiresAt = expiresAt
    }

    /// From the fields a pairing link carried beyond the LAN ones (`Pairing.extra`); nil when
    /// there's no invite or it's malformed, never a partial one.
    public init?(fields q: [String: String]) {
        guard let owner = q["cu"], let mac = q["cm"], let invite = q["ci"], let k = q["ck"],
              let x = q["cx"], let ms = Int64(x), ms > 0,
              [owner, mac, invite].allSatisfy(Self.isId), Base64URL.decode(k)?.count == 32
        else { return nil }
        self.init(owner: owner, mac: mac, invite: invite, pairKey: k,
                  expiresAt: Date(timeIntervalSince1970: Double(ms) / 1000))
    }

    public var key: SymmetricKey? { Base64URL.decode(pairKey).map { SymmetricKey(data: $0) } }

    static func isId(_ s: String) -> Bool {
        (1...128).contains(s.utf8.count) && s.utf8.allSatisfy {
            ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2D || $0 == 0x5F
        }
    }
}

/// What the phone puts in its claim (sealed with the claim key).
struct ClaimPayload: Codable {
    var uid: String
    var owner: String
    var mac: String
    var invite: String
    var challenge: String
    var label: String
    var at: Int64
}

/// What the Mac writes for an approved phone (sealed with its wrap key).
struct WrapPayload: Codable {
    var epoch: Int
    var key: String
    var challenge: String
    var mac: String
}

/// base64url without padding, strict (a key that doesn't round-trip is refused).
public enum Base64URL {
    public static func encode(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ s: String) -> Data? {
        guard s.allSatisfy({ $0.isLetter && $0.isASCII || $0.isNumber && $0.isASCII || $0 == "-" || $0 == "_" }) else { return nil }
        var b = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b.count % 4 != 0 { b += "=" }
        guard let d = Data(base64Encoded: b), encode(d) == s else { return nil }
        return d
    }

    public static func random(_ bytes: Int) -> String {
        var g = SystemRandomNumberGenerator()
        return encode(Data((0..<bytes).map { _ in UInt8.random(in: 0...255, using: &g) }))
    }
}
