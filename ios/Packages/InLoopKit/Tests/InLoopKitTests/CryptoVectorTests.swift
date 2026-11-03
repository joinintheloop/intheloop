import CryptoKit
import Foundation
import XCTest

@testable import InLoopKit

/// Opens the vectors the Mac writes (`scripts/crypto-vectors.ts` → `ios/Fixtures/crypto/`), so
/// the phone and the Mac can't drift apart on Connect's crypto (ADR-041).
final class CryptoVectorTests: XCTestCase {
    struct HkdfVector: Decodable {
        let root: String, purpose: String, context: [String], info: String, key: String
    }
    struct SealVector: Decodable {
        let name: String, root: String, purpose: String, context: [String], key: String
        let path: String, nonce: String, plaintext: String, aad: String, sealed: Sealed
    }
    struct Expect: Decodable { let p: String; let e: Int?; let minRev: Int?; let now: Int? }
    struct RejectVector: Decodable {
        let name: String, key: String, path: String, sealed: Sealed, expect: Expect, reason: String
    }

    /// Finds ios/Fixtures/crypto by walking up from this file, wherever the package is checked out.
    static func fixtures() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<8 {
            let candidate = dir.appendingPathComponent("Fixtures/crypto")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            dir = dir.deletingLastPathComponent()
        }
        throw XCTSkip("ios/Fixtures/crypto not found")
    }

    func load<T: Decodable>(_ name: String, as: T.Type) throws -> T {
        let url = try Self.fixtures().appendingPathComponent("\(name).json")
        return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
    }

    func hex(_ s: String) -> Data {
        var data = Data()
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            data.append(UInt8(s[i..<j], radix: 16)!)
            i = j
        }
        return data
    }
    func hex(_ k: SymmetricKey) -> String {
        k.withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined()
    }

    func testHkdfMatchesTheMac() throws {
        let vectors = try load("hkdf", as: [HkdfVector].self)
        XCTAssertFalse(vectors.isEmpty)
        for v in vectors {
            let purpose = try XCTUnwrap(SealPurpose(rawValue: v.purpose))
            XCTAssertEqual(try EnvelopeCrypto.info(purpose, v.context), v.info)
            let k = try EnvelopeCrypto.deriveKey(
                root: SymmetricKey(data: hex(v.root)), purpose: purpose, context: v.context)
            XCTAssertEqual(hex(k), v.key, v.info)
        }
    }

    func testOpensWhatTheMacSealed() throws {
        let vectors = try load("seal", as: [SealVector].self)
        XCTAssertFalse(vectors.isEmpty)
        for v in vectors {
            let purpose = try XCTUnwrap(SealPurpose(rawValue: v.purpose))
            let key = try EnvelopeCrypto.deriveKey(
                root: SymmetricKey(data: hex(v.root)), purpose: purpose, context: v.context)
            XCTAssertEqual(hex(key), v.key, v.name)
            let aad = try EnvelopeCrypto.aad(
                path: v.path, purpose: v.sealed.p, e: v.sealed.e, r: v.sealed.r, x: v.sealed.x)
            XCTAssertEqual(String(decoding: aad, as: UTF8.self), v.aad, v.name)
            let plain = try EnvelopeCrypto.open(
                key: key, path: v.path, sealed: v.sealed, expect: OpenExpectation(purpose: purpose))
            XCTAssertEqual(String(decoding: plain, as: UTF8.self), v.plaintext, v.name)
            // Sealing the same bytes with the vector's nonce gives the Mac's exact blob.
            let again = try EnvelopeCrypto.seal(
                key: key, path: v.path, purpose: purpose, epoch: v.sealed.e, rev: v.sealed.r,
                expires: v.sealed.x, plaintext: Data(v.plaintext.utf8),
                nonce: try AES.GCM.Nonce(data: hex(v.nonce)))
            XCTAssertEqual(again, v.sealed, v.name)
        }
    }

    func testRefusesEveryRejectCase() throws {
        let vectors = try load("reject", as: [RejectVector].self)
        XCTAssertFalse(vectors.isEmpty)
        let reasons: [String: SealError] = [
            "authentication failed": .authenticationFailed, "rolled back": .rolledBack,
            "wrong purpose": .wrongPurpose, "wrong epoch": .wrongEpoch, "expired": .expired,
            "malformed": .malformed,
        ]
        for v in vectors {
            let purpose = try XCTUnwrap(SealPurpose(rawValue: v.expect.p))
            let expect = OpenExpectation(
                purpose: purpose, epoch: v.expect.e, minRev: v.expect.minRev, now: v.expect.now)
            XCTAssertThrowsError(
                try EnvelopeCrypto.open(
                    key: SymmetricKey(data: hex(v.key)), path: v.path, sealed: v.sealed, expect: expect),
                v.name
            ) { error in
                XCTAssertEqual(error as? SealError, reasons[v.reason], v.name)
            }
        }
    }

    func testFreshNonceEverySealAndRoundTrip() throws {
        let key = SymmetricKey(size: .bits256)
        let path = "users/U/macs/M/snapshots/home"
        let a = try EnvelopeCrypto.seal(key: key, path: path, purpose: .snapshot, epoch: 1, rev: 2, plaintext: Data("{}".utf8))
        let b = try EnvelopeCrypto.seal(key: key, path: path, purpose: .snapshot, epoch: 1, rev: 2, plaintext: Data("{}".utf8))
        XCTAssertNotEqual(a.n, b.n)
        let out = try EnvelopeCrypto.open(key: key, path: path, sealed: a, expect: OpenExpectation(purpose: .snapshot, epoch: 1, minRev: 2))
        XCTAssertEqual(out, Data("{}".utf8))
        XCTAssertThrowsError(try EnvelopeCrypto.open(key: key, path: path + "x", sealed: a, expect: OpenExpectation(purpose: .snapshot)))
    }
}
