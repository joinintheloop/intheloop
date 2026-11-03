import CryptoKit
import Foundation

/// Connect's end-to-end encryption, the phone side (ADR-041). Byte-for-byte the same as the
/// Mac's `src/phone/crypto.ts`: AES-256-GCM with a fresh random 96-bit nonce per seal, HKDF-SHA256
/// subkeys with fixed versioned labels, and the document path plus the plaintext header as the
/// additional data. `ios/Fixtures/crypto/*.json` are the shared vectors; `CryptoVectorTests`
/// opens them. Fails closed: anything off throws, and callers drop the blob.
public enum SealPurpose: String, Codable, Sendable, CaseIterable {
    case claim, wrap, command, receipt, snapshot, history, meeting, events, label
}

/// A sealed blob as stored in a Firestore document's `sealed` field.
public struct Sealed: Codable, Equatable, Sendable {
    public var v: Int
    public var p: String
    /// Key epoch.
    public var e: Int
    /// Revision or sequence; readers reject one lower than they've already accepted.
    public var r: Int
    /// Expiry in milliseconds since 1970, 0 for none.
    public var x: Int
    /// Nonce, base64 (12 bytes).
    public var n: String
    /// Ciphertext followed by the 16-byte tag, base64.
    public var c: String

    public init(v: Int, p: String, e: Int, r: Int, x: Int, n: String, c: String) {
        self.v = v; self.p = p; self.e = e; self.r = r; self.x = x; self.n = n; self.c = c
    }
}

public enum SealError: Error, Equatable, Sendable {
    case malformed
    case wrongPurpose
    case wrongEpoch
    case rolledBack
    case expired
    case authenticationFailed
    case badKey
    case badContext
    case badPath
}

/// What the reader expects of a blob before it will open it.
public struct OpenExpectation: Sendable {
    public var purpose: SealPurpose
    public var epoch: Int?
    /// The highest revision already accepted for this path.
    public var minRev: Int?
    /// Now in milliseconds since 1970, to reject an expired blob; nil skips the check.
    public var now: Int?

    public init(purpose: SealPurpose, epoch: Int? = nil, minRev: Int? = nil, now: Int? = nil) {
        self.purpose = purpose; self.epoch = epoch; self.minRev = minRev; self.now = now
    }
}

public enum EnvelopeCrypto {
    public static let version = 1
    static let keyBytes = 32
    static let nonceBytes = 12
    static let tagBytes = 16

    private static func isPart(_ s: String) -> Bool {
        guard (1...128).contains(s.utf8.count) else { return false }
        return s.utf8.allSatisfy { b in
            (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)
                || b == 0x2D || b == 0x5F
        }
    }

    /// `inloop/connect/v1/<purpose>|<context joined by |>`.
    public static func info(_ purpose: SealPurpose, _ context: [String]) throws -> String {
        guard context.allSatisfy(isPart) else { throw SealError.badContext }
        return "inloop/connect/v\(version)/\(purpose.rawValue)|" + context.joined(separator: "|")
    }

    /// A 256-bit subkey of `root` for one purpose and context (HKDF-SHA256, empty salt).
    public static func deriveKey(root: SymmetricKey, purpose: SealPurpose, context: [String]) throws
        -> SymmetricKey
    {
        guard root.bitCount == keyBytes * 8 else { throw SealError.badKey }
        return HKDF<SHA256>.deriveKey(
            inputKeyMaterial: root,
            salt: Data(),
            info: Data(try info(purpose, context).utf8),
            outputByteCount: keyBytes
        )
    }

    /// The additional data: the path and the header, one per line.
    public static func aad(path: String, purpose: String, e: Int, r: Int, x: Int) throws -> Data {
        let segs = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard segs.count >= 2, segs.allSatisfy(isPart) else { throw SealError.badPath }
        guard e >= 0, r >= 0, x >= 0 else { throw SealError.malformed }
        return Data("inloop/seal/v\(version)\n\(path)\n\(purpose)\n\(e)\n\(r)\n\(x)".utf8)
    }

    /// Encrypts `plaintext` for the document at `path`. Leave `nonce` nil (a fresh random one);
    /// a fixed nonce is for test vectors only.
    public static func seal(
        key: SymmetricKey, path: String, purpose: SealPurpose, epoch: Int = 0, rev: Int = 0,
        expires: Int = 0, plaintext: Data, nonce: AES.GCM.Nonce? = nil
    ) throws -> Sealed {
        guard key.bitCount == keyBytes * 8 else { throw SealError.badKey }
        let ad = try aad(path: path, purpose: purpose.rawValue, e: epoch, r: rev, x: expires)
        let box = try AES.GCM.seal(plaintext, using: key, nonce: nonce ?? AES.GCM.Nonce(), authenticating: ad)
        return Sealed(
            v: version, p: purpose.rawValue, e: epoch, r: rev, x: expires,
            n: Data(box.nonce).base64EncodedString(),
            c: (box.ciphertext + box.tag).base64EncodedString()
        )
    }

    /// Opens a sealed blob. Throws on anything unexpected; never returns partial data.
    public static func open(key: SymmetricKey, path: String, sealed s: Sealed, expect: OpenExpectation)
        throws -> Data
    {
        guard key.bitCount == keyBytes * 8 else { throw SealError.badKey }
        guard s.v == version, SealPurpose(rawValue: s.p) != nil, s.e >= 0, s.r >= 0, s.x >= 0,
            s.n.count == 16, s.c.count >= 24, s.c.count % 4 == 0,
            let nonceData = Data(base64Encoded: s.n), nonceData.count == nonceBytes,
            let all = Data(base64Encoded: s.c), all.count >= tagBytes
        else { throw SealError.malformed }
        guard s.p == expect.purpose.rawValue else { throw SealError.wrongPurpose }
        if let e = expect.epoch, s.e != e { throw SealError.wrongEpoch }
        if let m = expect.minRev, s.r < m { throw SealError.rolledBack }
        if let now = expect.now, s.x != 0, now > s.x { throw SealError.expired }
        let ad = try aad(path: path, purpose: s.p, e: s.e, r: s.r, x: s.x)
        do {
            let box = try AES.GCM.SealedBox(
                nonce: AES.GCM.Nonce(data: nonceData),
                ciphertext: all.prefix(all.count - tagBytes),
                tag: all.suffix(tagBytes)
            )
            return try AES.GCM.open(box, using: key, authenticating: ad)
        } catch {
            throw SealError.authenticationFailed
        }
    }

    /// Opens and decodes JSON.
    public static func open<T: Decodable>(
        _ type: T.Type, key: SymmetricKey, path: String, sealed: Sealed, expect: OpenExpectation
    ) throws -> T {
        let data = try open(key: key, path: path, sealed: sealed, expect: expect)
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw SealError.malformed }
    }
}
