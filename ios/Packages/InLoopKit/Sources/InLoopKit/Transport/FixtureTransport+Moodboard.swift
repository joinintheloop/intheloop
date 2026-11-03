import Foundation

// Track A (ADR-067): the Moodboard tab against the fixtures. The demo set has its own boards
// (`demo/moodboards.json`, `demo/board-<key|account>.json`) and their pictures (`demo/mood/`),
// made by scripts/ios-mood-demo.py from the same drawn stand-ins the Mac's ui-shots use.
extension FixtureTransport {
    /// The demo's moodboards or one of its boards, when it has that one.
    static func demoMoodboard(_ request: SnapshotRequest, in directory: URL) -> Data? {
        let file: String
        switch request {
        case .moodboards: file = "moodboards.json"
        case let .board(key): file = "board-\(key ?? "account").json"
        default: return nil
        }
        return try? Data(contentsOf: directory.appending(path: "demo").appending(path: file))
    }

    /// `phone:pin` answers the demo's picture; adds, changes and "Read again" are taken.
    static func moodboardCall(_ call: Call, id: String, in directory: URL) -> CallResult {
        let a = call.args
        switch call.method {
        case PhoneMethod.pin:
            let pin = a.dropFirst().first?.string ?? ""
            let url = directory.appending(path: "demo/mood").appending(path: "\(pin).jpg")
            guard pin.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
                  let data = try? Data(contentsOf: url) else {
                return CallResult(for: id, ok: false, error: "That pin has no picture.")
            }
            return CallResult(for: id, ok: true, result: ["id": .string(pin), "jpeg": .string("data:image/jpeg;base64," + data.base64EncodedString())])
        case PhoneMethod.moodboardRead:
            return CallResult(for: id, ok: true, result: ["reading": true])
        default:
            return CallResult(for: id, ok: true, result: .null)
        }
    }
}
