import Foundation

/// How the phone reaches the Mac. The LAN bridge is one; Connect (`CloudTransport`, the
/// encrypted relay) is another; `Session` picks between them; fixtures are a fourth, for tests
/// and screenshots. All of them move the same envelopes.
public protocol MacTransport: Sendable {
    /// Finds the Mac and asks who it is. Throws `TransportError.unreachable` when it isn't there.
    func hello() async throws -> Hello
    /// Sends one call and returns the Mac's answer to it. A transport error means "unknown":
    /// the Mac may or may not have applied it, so a retry must reuse the same envelope.
    func call(_ envelope: PhoneEnvelope) async throws -> CallResult
    /// The Mac's live events, as envelopes. Ends (or throws) when the connection drops.
    func events() -> AsyncThrowingStream<PhoneEnvelope, Error>
    /// The Mac's current picture of Today or one loop, as a snapshot envelope.
    func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope
    /// One part of the stage's picture (`stage-image`), as JPEG bytes.
    func stageImage(key: String, part: String) async throws -> Data
    /// One sentence of Claude's reply in the Mac's own voice, as a WAV (ADR-070): the Wi-Fi
    /// only, during a meeting on the phone, from a Mac whose hello says `phone-voice`.
    func speech(_ sentence: String) async throws -> Data
    /// One line in a voice the Mac offers, made fresh, for the Voice lab (ADR-073): the Wi-Fi
    /// only, outside a meeting, from a Mac that says `voice-lab`. The WAV and how long the Mac
    /// took to make it.
    func labSpeech(_ line: String, voice: String) async throws -> Data
}

extension MacTransport {
    /// A transport that can't carry pictures (yet): the phone draws a summary of the stage.
    public func stageImage(key: String, part: String) async throws -> Data {
        throw TransportError.badResponse("This connection doesn't carry pictures of the stage.")
    }

    /// A transport that can't carry the Mac's voice: the phone speaks with its own.
    public func speech(_ sentence: String) async throws -> Data {
        throw TransportError.badResponse("This connection doesn't carry Claude's voice.")
    }

    /// A transport that can't carry the Mac's voices: the Voice lab offers this iPhone's own.
    public func labSpeech(_ line: String, voice: String) async throws -> Data {
        throw TransportError.badResponse("Your Mac's voices play here on its Wi-Fi.")
    }
}

/// The Mac's voice as it comes over the Wi-Fi: a RIFF/WAVE file.
public enum SpeechAudio {
    public static func isWAV(_ data: Data) -> Bool {
        data.count > 44 && data.prefix(4) == Data("RIFF".utf8) && data.dropFirst(8).prefix(4) == Data("WAVE".utf8)
    }

    /// A 16-bit PCM WAV's samples as floats (first channel), and its sample rate: what the call's
    /// line plays, so its echo canceller hears Claude's voice (ADR-082). Nil for anything else.
    public static func samples(_ data: Data) -> (rate: Double, samples: [Float])? {
        guard isWAV(data) else { return nil }
        let bytes = [UInt8](data)
        func u16(_ i: Int) -> Int { Int(bytes[i]) | Int(bytes[i + 1]) << 8 }
        func u32(_ i: Int) -> Int { u16(i) | u16(i + 2) << 16 }
        var i = 12
        var rate = 0, channels = 0, bits = 0, format = 0
        while i + 8 <= bytes.count {
            let id = String(decoding: bytes[i..<i + 4], as: UTF8.self)
            let size = u32(i + 4)
            let body = i + 8
            if id == "fmt ", body + 16 <= bytes.count {
                format = u16(body); channels = u16(body + 2); rate = u32(body + 4); bits = u16(body + 14)
            } else if id == "data" {
                guard format == 1, bits == 16, channels >= 1, rate > 0 else { return nil }
                let end = min(bytes.count, body + size)
                let frame = 2 * channels
                var out: [Float] = []
                out.reserveCapacity((end - body) / frame)
                var p = body
                while p + 1 < end {
                    out.append(Float(Int16(bitPattern: UInt16(u16(p)))) / 32768)
                    p += frame
                }
                return (Double(rate), out)
            }
            i = body + size + (size & 1)
        }
        return nil
    }

    /// A silent 16-bit mono WAV that long (the fixture Mac's voice).
    public static func silence(seconds: Double, rate: Int = 24_000) -> Data {
        let samples = max(1, Int(seconds * Double(rate)))
        var d = Data()
        func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: Int) { withUnsafeBytes(of: UInt16(v).littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + samples * 2); d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(samples * 2)
        d.append(Data(count: samples * 2))
        return d
    }
}

public enum SnapshotRequest: Sendable, Hashable {
    case home
    case loop(String)
    // ADR-067
    case moodboards
    /// A board: a loop's name, or nil for the account's.
    case board(String?)
    case catalog
    case settings

    /// "Everything you like" in a key or a path: outside loop names (`[a-z0-9-]`), so a loop
    /// called "account" keeps its own board.
    public static let accountBoard = "_account"

    /// The cache's key for it.
    public var key: String {
        switch self {
        case .home: "home"
        case let .loop(name): "loop-\(name)"
        case .moodboards: "moodboards"
        case let .board(key): "board-\(key ?? SnapshotRequest.accountBoard)"
        case .catalog: "catalog"
        case .settings: "settings"
        }
    }

    /// Its path under the bridge's `/v2/snapshot/`.
    public var bridgePath: String {
        switch self {
        case .home: "home"
        case let .loop(name): "loop/\(name)"
        case .moodboards: "moodboards"
        case let .board(key): "board/\(key ?? SnapshotRequest.accountBoard)"
        case .catalog: "catalog"
        case .settings: "settings"
        }
    }
}

public enum TransportError: Error, Sendable, Equatable, LocalizedError {
    /// No answer: asleep, off, another network. The words are for the connection line.
    case unreachable(String)
    /// The Mac doesn't know this phone any more.
    case unpaired
    /// The Mac answered with something this app can't read.
    case badResponse(String)
    /// Connect answers but the Mac is asleep (not awake, or silent for 25 minutes): what it last
    /// published can be read, and notes wait in the relay for it.
    case asleep(since: Date?)
    /// Connect no longer lets this phone in: the Mac removed it, or turned Connect off.
    case removed
    /// A durable call reached the relay; the Mac will answer when it wakes. Not a failure.
    case relayed
    /// A better way to the Mac turned up (back on its Wi-Fi): reconnect, nothing is lost.
    case betterRoute
    /// Too big for this way to the Mac (a picture over Connect, ADR-057): it waits for the
    /// Mac's Wi-Fi. Nothing was sent.
    case tooLarge

    public var errorDescription: String? {
        switch self {
        case let .unreachable(m): m
        case .unpaired: "This phone isn't paired with that Mac anymore. Pair again."
        case let .badResponse(m): m
        case .asleep: "Your Mac is asleep. It gets this when it wakes."
        case .removed: "This iPhone isn't in Connect anymore. Pair again on your Mac's Wi-Fi."
        case .relayed: "Waiting for your Mac."
        case .betterRoute: "Your Mac is on this Wi-Fi."
        case .tooLarge: "Pictures go to your Mac over its Wi-Fi."
        }
    }
}
