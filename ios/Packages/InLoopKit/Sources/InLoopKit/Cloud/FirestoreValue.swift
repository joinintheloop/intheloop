import Foundation

/// A Firestore value as the REST API spells it (`{"stringValue": "…"}`, integers as strings,
/// timestamps as RFC 3339). Only what Connect's documents use.
public indirect enum FirestoreValue: Sendable, Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case timestamp(Date)
    case map([String: FirestoreValue])
    case array([FirestoreValue])

    public var string: String? { if case let .string(s) = self { return s }; return nil }
    public var bool: Bool? { if case let .bool(b) = self { return b }; return nil }
    public var date: Date? { if case let .timestamp(d) = self { return d }; return nil }
    public var map: [String: FirestoreValue]? { if case let .map(m) = self { return m }; return nil }
    /// An integer, also from a double with no fraction (the JS SDK writes safe integers as
    /// integers, but nothing here should depend on it).
    public var int: Int? {
        switch self {
        case let .int(i): i
        case let .double(d) where d.rounded() == d && abs(d) < 9_007_199_254_740_992: Int(d)
        default: nil
        }
    }

    /// The REST encoding.
    public var json: Any {
        switch self {
        case .null: ["nullValue": NSNull()]
        case let .bool(b): ["booleanValue": b]
        case let .int(i): ["integerValue": String(i)]
        case let .double(d): ["doubleValue": d]
        case let .string(s): ["stringValue": s]
        case let .timestamp(d): ["timestampValue": Self.rfc3339(d)]
        case let .map(m): ["mapValue": ["fields": m.mapValues(\.json)]]
        case let .array(a): ["arrayValue": ["values": a.map(\.json)]]
        }
    }

    /// Reads the REST encoding; nil for anything this app doesn't use (bytes, references, geo).
    public init?(json: Any) {
        guard let o = json as? [String: Any] else { return nil }
        if o["nullValue"] != nil { self = .null }
        else if let b = o["booleanValue"] as? Bool { self = .bool(b) }
        else if let s = o["integerValue"] as? String, let i = Int(s) { self = .int(i) }
        else if let n = o["integerValue"] as? NSNumber { self = .int(n.intValue) }
        else if let d = o["doubleValue"] as? Double { self = .double(d) }
        else if let s = o["stringValue"] as? String { self = .string(s) }
        else if let s = o["timestampValue"] as? String, let d = Self.parseTime(s) { self = .timestamp(d) }
        else if let m = o["mapValue"] as? [String: Any] {
            self = .map(Self.fields(m["fields"]))
        } else if let a = o["arrayValue"] as? [String: Any] {
            self = .array(((a["values"] as? [Any]) ?? []).compactMap { FirestoreValue(json: $0) })
        } else { return nil }
    }

    static func fields(_ any: Any?) -> [String: FirestoreValue] {
        guard let f = any as? [String: Any] else { return [:] }
        var out: [String: FirestoreValue] = [:]
        for (k, v) in f { if let value = FirestoreValue(json: v) { out[k] = value } }
        return out
    }

    /// Exactly to the millisecond, from an integer, so a time the rules compare with another
    /// (`expiresAt == sealed.x`) survives the trip: formatting a Double can round the last digit.
    static func rfc3339(_ d: Date) -> String {
        let ms = Int64((d.timeIntervalSince1970 * 1000).rounded())
        let secs = ms >= 0 ? ms / 1000 : (ms - 999) / 1000
        let frac = ms - secs * 1000
        let base = Date(timeIntervalSince1970: TimeInterval(secs)).formatted(Date.ISO8601FormatStyle())
        return String(base.dropLast()) + String(format: ".%03lldZ", frac)
    }

    /// RFC 3339 with any number of fractional digits (Firestore sends up to nine).
    static func parseTime(_ s: String) -> Date? {
        if let d = try? Date(s, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return d }
        if let d = try? Date(s, strategy: Date.ISO8601FormatStyle()) { return d }
        // Nanoseconds: keep milliseconds.
        guard let dot = s.firstIndex(of: "."), let z = s.lastIndex(where: { $0 == "Z" || $0 == "+" || $0 == "-" }), z > dot else { return nil }
        let frac = s[s.index(after: dot)..<z].prefix(3)
        return try? Date(String(s[..<dot]) + "." + frac.padding(toLength: 3, withPad: "0", startingAt: 0) + s[z...],
                         strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}

/// One document as read: its path (relative to `documents/`) and fields.
public struct FirestoreDocument: Sendable, Equatable {
    public var path: String
    public var fields: [String: FirestoreValue]

    public subscript(_ key: String) -> FirestoreValue? { fields[key] }

    /// The `sealed` field as a blob the crypto opens.
    public var sealed: Sealed? { fields["sealed"].flatMap(Sealed.init(firestore:)) }
}

extension Sealed {
    init?(firestore value: FirestoreValue) {
        guard let m = value.map, let v = m["v"]?.int, let p = m["p"]?.string, let e = m["e"]?.int,
              let r = m["r"]?.int, let x = m["x"]?.int, let n = m["n"]?.string, let c = m["c"]?.string
        else { return nil }
        self.init(v: v, p: p, e: e, r: r, x: x, n: n, c: c)
    }

    var firestore: FirestoreValue {
        .map(["v": .int(v), "p": .string(p), "e": .int(e), "r": .int(r), "x": .int(x), "n": .string(n), "c": .string(c)])
    }
}
