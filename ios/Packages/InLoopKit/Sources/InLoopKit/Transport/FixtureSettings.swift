import CryptoKit
import Foundation

/// The fixture Mac's Settings (ADR-067, the You tab): the demo's `settings` snapshot, changed by
/// the phone's calls as the Mac would change it (`src/phone/parity.ts`), so a screenshot or the
/// demo shows an edit landing. About me keeps the Mac's revision check: an edit made from an
/// older revision is refused with the Mac's own words.
struct FixtureSettings: Sendable {
    private(set) var snapshot: SettingsSnapshot
    private(set) var rev: Int
    /// What the fixture Mac calls this phone (a rename on the Mac, as in the demo).
    var macName = "Kitchen phone"

    init?(envelope: PhoneEnvelope) {
        guard let s = envelope.snapshot, case let .settings(x) = s.content else { return nil }
        snapshot = x
        rev = s.rev
    }

    /// The snapshot as the Mac sends it.
    func envelope() throws -> PhoneEnvelope {
        let data = try JSONValue.from(snapshot)
        let env: JSONValue = ["v": .number(Double(phoneProtocol)), "id": .string("fx-snap-settings-\(rev)"),
                              "ts": .number(Double(PhoneEnvelope.now())), "from": "mac",
                              "body": ["kind": "snapshot", "name": "settings", "rev": .number(Double(rev)), "data": data]]
        return try env.decode(PhoneEnvelope.self)
    }

    /// Applies one of the You tab's calls: its result, or the Mac's refusal.
    mutating func apply(_ call: Call) -> Outcome {
        let a = call.args
        switch call.method {
        case PhoneMethod.hello:
            let nickname = a.first?["name"]?.string ?? DeviceNickname.fallback
            return .ok(["id": "3f9a2c1e", "name": .string(macName), "nickname": .string(nickname), "renamedOnMac": true])
        case PhoneMethod.aboutMeSet:
            guard let text = a.first?.string, a.dropFirst().first?.string == snapshot.aboutMeRev else {
                return .refused("About me changed on your Mac since you started. Your words are still on your phone.")
            }
            if let why = snapshot.apply(call) { return .refused(why) }
            snapshot.aboutMeRev = Self.rev(of: text)
            rev += 1
            return .ok(["aboutMeRev": .string(snapshot.aboutMeRev)])
        default:
            if let why = snapshot.apply(call) { return .refused(why) }
            rev += 1
            return .ok(["changed": true])
        }
    }

    enum Outcome { case ok(JSONValue), refused(String) }

    /// The Mac's `aboutMeRev`: a short hash of About me.
    static func rev(of text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// The methods it answers.
    static let methods: Set<String> = [PhoneMethod.hello, PhoneMethod.aboutMeSet, PhoneMethod.memoryChange, PhoneMethod.voiceSet]
}
