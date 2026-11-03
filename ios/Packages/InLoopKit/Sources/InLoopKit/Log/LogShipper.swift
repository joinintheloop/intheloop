import Foundation

/// Sends the phone's new log lines to the Mac (ADR-086): `log:append` with the lines after the
/// last one the Mac acknowledged, in batches small enough for Connect's 64 KB sealed command.
/// The Mac answers with the last seq it kept; those are let go here. A batch that fails stays,
/// and goes again after the next connect: lines carry their seq, so the Mac never keeps one twice.
///
/// Throttled so it never shows in a meeting: a batch every few seconds on the Mac's Wi-Fi, once a
/// minute through Connect (each call there is a relay write), and at the meeting's end or when
/// the app leaves the foreground. Only to a Mac whose capabilities list `logs`.
public actor LogShipper {
    public typealias Send = @Sendable (PhoneEnvelope) async throws -> CallResult

    /// The Mac's way of saying it kept lines (`PhoneLogAck`).
    public struct Ack: Codable, Sendable, Equatable {
        public var through: Int
        public var kept: Int
    }

    /// One batch's lines, as JSON, at most this many bytes: a sealed Connect command holds 64 KB
    /// of base64 (~48 KB of envelope), so this leaves room to spare.
    public static let maxBatchBytes = 24_000
    public static let maxBatchLines = 400

    private let store: LogStore
    private let app: String?
    private var sending = false
    private var lastSent = Date.distantPast

    public init(store: LogStore, app: String? = nil) {
        self.store = store
        self.app = app
    }

    /// How often lines go, by route: often on the Wi-Fi (free), rarely through Connect.
    public static func interval(_ route: AppState.Route?) -> TimeInterval {
        route == .cloud ? 60 : 5
    }

    /// Lines from the front of `lines` that fit one batch.
    public static func batch(_ lines: [LogLine], maxBytes: Int = maxBatchBytes, maxLines: Int = maxBatchLines) -> [LogLine] {
        var out: [LogLine] = []
        var bytes = 0
        let encoder = JSONEncoder()
        for l in lines.prefix(maxLines) {
            let size = ((try? encoder.encode(l))?.count ?? 0) + 1
            if !out.isEmpty, bytes + size > maxBytes { break }
            out.append(l)
            bytes += size
        }
        return out
    }

    /// The `log:append` call for these lines.
    public func envelope(_ lines: [LogLine], detailed: Bool) -> PhoneEnvelope {
        let batch = Batch(install: store.install, app: app.map { String($0.prefix(20)) }, detailed: detailed ? true : nil,
                          lines: lines)
        return .call(PhoneMethod.logAppend, [(try? JSONValue.from(batch)) ?? .null])
    }

    /// `PhoneLogBatch` in protocol.ts.
    struct Batch: Codable {
        var install: String
        var app: String?
        var detailed: Bool?
        var lines: [LogLine]
    }

    /// Is a batch due? `force` at a meeting's end and on leaving the app.
    public func due(route: AppState.Route?, now: Date = Date(), force: Bool = false) -> Bool {
        guard !sending, store.unsentCount > 0 else { return false }
        return force || now.timeIntervalSince(lastSent) >= Self.interval(route)
    }

    /// Sends what's waiting, a batch at a time, until it's all acknowledged or a call fails.
    /// Returns how many lines the Mac acknowledged.
    @discardableResult
    public func ship(route: AppState.Route?, detailed: Bool, force: Bool = false, now: Date = Date(),
                     via send: Send) async -> Int {
        guard due(route: route, now: now, force: force) else { return 0 }
        sending = true
        lastSent = now
        defer { sending = false }
        var acked = 0
        // A few batches at most per turn: a long backlog through Connect goes over several minutes.
        for _ in 0..<(route == .cloud ? 2 : 8) {
            let lines = Self.batch(store.unsent())
            guard let last = lines.last else { break }
            let env = envelope(lines, detailed: detailed)
            guard let result = try? await send(env), result.ok,
                  let ack = result.result.flatMap({ try? $0.decode(Ack.self) }) else { break }
            store.acknowledge(through: max(ack.through, 0))
            acked += lines.count
            // A Mac that kept less than asked (it says through an earlier seq) gets them next time.
            if ack.through < last.seq { break }
        }
        return acked
    }
}
