import Foundation

/// What this iPhone calls itself on the Mac (ADR-067): a short nickname the person can set,
/// "iPhone" until they do (iOS no longer tells apps the device's own name). Sent in the pairing
/// request and in `phone:hello`; `rev` goes up with each change, so a hello that waited in
/// Connect's mailbox never undoes a newer name. The Mac may rename the phone on its side too;
/// that name shows on the Mac, this one on the phone.
public struct DeviceNickname: Codable, Sendable, Equatable {
    public static let fallback = "iPhone"
    public static let maxLength = 40
    private static let key = "nickname"

    public var name: String
    public var rev: Int

    public init(name: String = DeviceNickname.fallback, rev: Int = 0) {
        self.name = DeviceNickname.clean(name) ?? DeviceNickname.fallback
        self.rev = rev
    }

    /// One line, no control characters, at most 40 characters; nil if nothing is left.
    public static func clean(_ raw: String) -> String? {
        let one = raw.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let words = String(String.UnicodeScalarView(one)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return words.isEmpty ? nil : String(words.prefix(maxLength))
    }

    /// A new nickname, one revision on. Empty goes back to "iPhone".
    public func renamed(_ raw: String) -> DeviceNickname {
        DeviceNickname(name: DeviceNickname.clean(raw) ?? DeviceNickname.fallback, rev: rev + 1)
    }

    /// `phone:hello`'s argument.
    public func intro(model: String? = nil, app: String? = nil) -> PhoneIntro {
        PhoneIntro(name: name, model: model, app: app, rev: rev)
    }

    public static func load(from store: FileStore) -> DeviceNickname {
        store.read(DeviceNickname.self, from: key) ?? DeviceNickname()
    }

    public func save(to store: FileStore) throws {
        try store.write(self, to: DeviceNickname.key)
    }
}
