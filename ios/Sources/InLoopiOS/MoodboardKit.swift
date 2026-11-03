import InLoopKit
import SwiftUI
import UIKit

// The Moodboard tab's shared pieces (ADR-067, docs/phone/PARITY.md phase A): the filters, the
// calls, the pictures, and the cork the boards are pinned on.

/// Where the Moodboard tab goes: a board (nil key: "Everything you like") or the Inbox.
enum MoodRoute: Hashable {
    case board(String?)
    case inbox

    /// Screenshots: `INLOOP_MOOD=inbox|board:<key>|pin:<key>:<pin>|add:<key>:<kind>` (`account`
    /// for "Everything you like") opens that, with `INLOOP_TAB=moodboard`.
    static var launch: [String] {
        let raw = ProcessInfo.processInfo.environment["INLOOP_MOOD"] ?? UserDefaults.standard.string(forKey: "INLOOP_MOOD") ?? ""
        return raw.split(separator: ":").map(String.init)
    }

    static var atLaunch: [MoodRoute] {
        let l = launch
        guard let first = l.first else { return [] }
        if first == "inbox" { return [.inbox] }
        guard l.count > 1 else { return [] }
        return [.board(l[1] == "account" ? nil : l[1])]
    }
}

// MARK: - The filters (src/app/shared/mood-filter.ts, the same chips in the same order)

enum MoodFilter: String, CaseIterable, Identifiable {
    case all, photos, articles, news, videos, products, places, sites, notes, colors, files
    var id: String { rawValue }
    var label: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }

    /// The one chip besides All a pin is under. A link nobody could tell the kind of is a Site.
    static func of(_ p: PhonePin) -> MoodFilter {
        switch p.kind {
        case "image": .photos
        case "link":
            switch p.linkKind ?? "page" {
            case "article": .articles
            case "news": .news
            case "video": .videos
            case "product": .products
            case "place": .places
            default: .sites
            }
        case "note", "quote": .notes
        case "color": .colors
        default: .files
        }
    }

    /// All and each kind that's there, with counts; none while the board holds only one kind.
    static func chips(_ pins: [PhonePin]) -> [(filter: MoodFilter, count: Int)] {
        var counts: [MoodFilter: Int] = [:]
        for p in pins { counts[of(p), default: 0] += 1 }
        guard counts.count >= 2 else { return [] }
        return allCases.compactMap { f in f == .all ? (f, pins.count) : counts[f].map { (f, $0) } }
    }

    /// The chip this board had last time (the Mac remembers its own the same way).
    static func remembered(_ key: String?) -> MoodFilter {
        MoodFilter(rawValue: UserDefaults.standard.string(forKey: storageKey(key)) ?? "") ?? .all
    }

    static func remember(_ f: MoodFilter, for key: String?) {
        UserDefaults.standard.set(f.rawValue, forKey: storageKey(key))
    }

    private static func storageKey(_ key: String?) -> String { "inloop.moodFilter.\(key ?? "@account")" }
}

// MARK: - Calls to the Mac

extension AppModel {
    /// The Mac serves moodboards to a phone (its hello's capabilities). nil: an older Mac, or
    /// one that hasn't said yet; a board already here still shows.
    var macServesMoodboards: Bool? { state.capabilities.map { $0.contains("moodboards") } }

    /// What a board saves to (`moodboard:save`'s target): a sub-loop's goes through its loop.
    func saveTarget(for key: String?) -> MoodboardSave.Target {
        guard let key else { return .account }
        if let b = state.moodboards?.value.boards.first(where: { $0.key == key }), b.level == "sub", let parent = b.parent {
            return .loop(parent, sub: key)
        }
        return .loop(key, sub: nil)
    }

    /// A board's title from the list, for links and Move menus.
    func boardTitle(_ key: String?) -> String {
        state.moodboards?.value.boards.first { $0.key == key }?.title
            ?? state.board(key)?.title
            ?? (key == nil ? "Everything you like" : "this moodboard")
    }

    /// Pins a note, quote, color or link (`moodboard:add`); nil once it's there, else why not.
    func moodAdd(_ key: String?, _ add: [String: JSONValue]) async -> String? {
        await moodWrite(PhoneMethod.moodboardAdd, key, .object(add))
    }

    /// Edits, removes or moves a pin (`moodboard:change`); nil once done, else why not.
    func moodChange(_ key: String?, _ change: [String: JSONValue]) async -> String? {
        await moodWrite(PhoneMethod.moodboardChange, key, .object(change))
    }

    /// "Read again": Claude reads the board now, on the Mac (a little plan). Live only.
    func moodRead(_ key: String?) async -> String? {
        switch await ask(PhoneMethod.moodboardRead, [key.map(JSONValue.string) ?? .null]) {
        case .success:
            await refresh(.board(key))
            return nil
        case let .failure(e): return Self.moodWords(e)
        }
    }

    /// A pin's picture from the Mac (`phone:pin`), "thumb" or "full".
    func pinPicture(_ key: String?, _ pin: String, full: Bool) async -> UIImage? {
        let args: [JSONValue] = [key.map(JSONValue.string) ?? .null, .string(pin), .string(full ? "full" : "thumb")]
        guard case let .success(p) = await ask(PhoneMethod.pin, args, as: PinPicture.self), let data = p.data else { return nil }
        return UIImage(data: data)
    }

    private func moodWrite(_ method: String, _ key: String?, _ arg: JSONValue) async -> String? {
        let args = [key.map(JSONValue.string) ?? .null, arg]
        // The same pin sent again after an answer was lost goes with the same command id, so the
        // Mac's ledger keeps one pin, not two (preview v5, Codex).
        let sig = MoodRetry.signature(method, args)
        let id = MoodRetry.ids[sig] ?? PhoneEnvelope.newId()
        switch await ask(method, args, id: id) {
        case .success:
            MoodRetry.ids[sig] = nil
            await refresh(.board(key))
            await refresh(.moodboards)
            return nil
        case let .failure(e):
            if case .notDelivered = e { MoodRetry.ids[sig] = id } else { MoodRetry.ids[sig] = nil }
            return Self.moodWords(e)
        }
    }

    private static func moodWords(_ e: ParityError) -> String {
        switch e {
        case let .refused(m): m
        case .notDelivered: "That didn\u{2019}t reach your Mac. It may be asleep; try again once it\u{2019}s awake."
        }
    }

    /// The honest line for a moodboard shown from what the Mac last sent, or nil when it's live.
    func moodAwayLine(since: Date?) -> String? {
        guard !online else { return nil }
        let when = since.map { "You\u{2019}re seeing what it sent \(Words.ago($0, now: now))." } ?? "You\u{2019}re seeing what it sent last."
        switch state.connection {
        case .connecting: return "Reaching your Mac\u{2026} \(when)"
        case .offline(_, .asleep): return "Your Mac is asleep. \(when)"
        default: return "Your Mac isn\u{2019}t answering. \(when)"
        }
    }
}

// MARK: - Pictures

/// Pins' pictures: the thumbs that came with a board, decoded once, and the ones asked for
/// (`phone:pin`), kept while the tab is open.
@MainActor @Observable
final class MoodPictures {
    private(set) var images: [String: UIImage] = [:]
    @ObservationIgnored private var asked: Set<String> = []

    func thumb(_ pin: PhonePin) -> UIImage? {
        if let hit = images["\(pin.id)|thumb"] ?? images["\(pin.id)|full"] { return hit }
        guard let data = pin.thumbData, let img = UIImage(data: data) else { return nil }
        // Decoding is cheap enough to do once per pin; storing it isn't observed until next time.
        Task { @MainActor in self.images["\(pin.id)|thumb"] = img }
        return img
    }

    func full(_ pin: PhonePin) -> UIImage? { images["\(pin.id)|full"] }

    func load(_ pin: PhonePin, board: String?, full: Bool, model: AppModel) async {
        let id = "\(pin.id)|\(full ? "full" : "thumb")"
        guard pin.hasPicture, images[id] == nil, !asked.contains(id) else { return }
        asked.insert(id)
        if let img = await model.pinPicture(board, pin.id, full: full) {
            images[id] = img
        } else {
            asked.remove(id) // asked again next time it shows
        }
    }
}

// MARK: - The cork

enum Cork {
    /// The board's surface: the Mac's warm cork in light; a deep walnut at night, so a phone
    /// in the dark isn't a light box. Pins stay paper on both.
    static let surface = Color(light: .rgb(0xe8e2d6), dark: .rgb(0x1e1b17))
    static let grain = Color(light: .rgb(0x785c34).opacity(0.09), dark: .white.opacity(0.05))
    static let edge = Color(light: .rgb(0xd9d1c2), dark: .rgb(0x2e2a24))
    /// Paper under a low lamp at night: still paper, but not the brightest thing on the phone.
    static let paper = Color(light: .rgb(0xfffdf9), dark: .rgb(0xe4ded2))
    static let notePaper = Color(light: .rgb(0xfff7e3), dark: .rgb(0xe8dbb6))
    static let paperInk = Color.rgb(0x17201d)
    /// Pine on paper: the light-mode pine in both modes, since the paper stays light.
    static let pine = Color.rgb(0x2f6f62)
    static let paperInk2 = Color.rgb(0x4a5752)
    static let paperInk3 = Color.rgb(0x636f6a)
    static let shadow = Color(light: .rgb(0x382812).opacity(0.22), dark: .black.opacity(0.55))

    /// A pin's slight tilt, the same every time for the same pin.
    static func tilt(_ id: String) -> Double {
        var h: UInt32 = 2_166_136_261
        for b in id.utf8 { h = (h ^ UInt32(b)) &* 16_777_619 }
        return Double(Int(h % 15) - 7) / 7 * 0.9
    }
}

/// The cork itself: the surface with a fine grain, like the Mac's board.
struct CorkBackground: View {
    /// The whole screen's cork runs under the bars; a cover's stays in its frame.
    var fullScreen = false
    var body: some View {
        Canvas { ctx, size in
            let step: CGFloat = 9
            var y: CGFloat = 0
            var row = 0
            while y < size.height {
                var x: CGFloat = row % 2 == 0 ? 0 : step / 2
                while x < size.width {
                    ctx.fill(Path(ellipseIn: CGRect(x: x, y: y, width: 1.6, height: 1.6)), with: .color(Cork.grain))
                    x += step
                }
                y += step * 0.86
                row += 1
            }
        }
        .background(Cork.surface)
        .ignoresSafeArea(edges: fullScreen ? .all : [])
        .accessibilityHidden(true)
    }
}

/// The pine pushpin at the top of a pinned card.
struct Pushpin: View {
    var size: CGFloat = 16
    var color: Color = Theme.pine
    var body: some View {
        Circle()
            .fill(RadialGradient(colors: [.rgb(0x7fb5a7), color, color.opacity(0.85)], center: UnitPoint(x: 0.35, y: 0.3), startRadius: 0, endRadius: size * 0.7))
            .frame(width: size, height: size)
            .shadow(color: .black.opacity(0.35), radius: 1.5, y: 2)
            .accessibilityHidden(true)
    }
}

/// Colors written as `#rrggbb`.
extension Color {
    init?(hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let v = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self = .rgb(v)
    }

    /// `#rrggbb` for a picked color.
    var hexString: String {
        let c = UIColor(self).resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        func h(_ x: CGFloat) -> String { String(format: "%02x", Int((min(max(x, 0), 1) * 255).rounded())) }
        return "#" + h(r) + h(g) + h(b)
    }

    /// Dark text reads on it (a light swatch).
    static func isLight(_ hex: String?) -> Bool {
        guard let hex, hex.count == 7, let v = UInt32(hex.dropFirst(), radix: 16) else { return true }
        let r = Double((v >> 16) & 0xff), g = Double((v >> 8) & 0xff), b = Double(v & 0xff)
        return (0.299 * r + 0.587 * g + 0.114 * b) > 150
    }
}

/// A link card's shape (ADR-068).
enum LinkShape { case wide, own, icon, none }

extension PhonePin {
    var host: String? {
        guard let url, let h = URL(string: url)?.host() else { return nil }
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }

    /// What it's called when it has no title.
    var label: String {
        if let title, !title.isEmpty { return title }
        switch kind {
        case "image": return "A picture"
        case "link": return host ?? "A link"
        case "note": return text.map { String($0.prefix(40)) } ?? "A note"
        case "quote": return text.map { String($0.prefix(40)) } ?? "A quote"
        case "color": return color ?? "A color"
        default: return name ?? "A file"
        }
    }

    /// How a link's card is shaped (ADR-068), as on the Mac (src/app/shared/link-card.ts): a
    /// landscape picture (or one of unknown size) wide at 1.91:1; a square or tall one at its own
    /// shape, no taller than 4:5; only a small one (an icon) on a tile; no picture, the tile.
    var linkShape: LinkShape {
        guard hasPicture else { return .none }
        guard let w = preview?.w, let h = preview?.h, w > 0, h > 0 else { return .wide }
        if max(w, h) < 300 { return .icon }
        return Double(w) / Double(h) >= 1.3 ? .wide : .own
    }

    /// The width over height a link's picture is shown at.
    var linkRatio: CGFloat {
        guard linkShape == .own, let w = preview?.w, let h = preview?.h else { return 1.91 }
        return max(CGFloat(w) / CGFloat(h), 0.8)
    }

    /// One of four tints for a site's tile, the same as the Mac's for the same host.
    static func tileTint(_ host: String) -> Int {
        var h: Int32 = 0
        for c in host.utf16 { h = h &* 31 &+ Int32(c) }
        return Int(UInt32(bitPattern: h) % 4)
    }

    /// The letter on a site's tile: the first of its own name (maps.apple.com is Apple's).
    static func tileLetter(_ host: String) -> String {
        let labels = host.lowercased().split(separator: ".").map(String.init)
        let n = labels.count
        let seconds: Set<String> = ["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or"]
        let second = n >= 2 && seconds.contains(labels[n - 2])
        let name = n <= 1 ? (labels.first ?? "") : labels[n - (second && n > 2 ? 3 : 2)]
        return name.first(where: { $0.isLetter || $0.isNumber }).map { String($0).uppercased() } ?? "\u{00b7}"
    }

    var linkWord: String? {
        switch linkKind {
        case "article": "Article"
        case "news": "News"
        case "video": "Video"
        case "product": "Product"
        case "place": "Place"
        default: nil
        }
    }

    var linkSymbol: String {
        switch linkKind {
        case "article": "doc.text"
        case "news": "newspaper"
        case "video": "play.rectangle"
        case "product": "bag"
        case "place": "mappin.and.ellipse"
        default: "globe"
        }
    }

    /// Who pinned it and when, in a few words.
    func byline(now: Date) -> String {
        let who = switch addedBy {
        case "claude": "Pinned by Claude"
        case "phone": "Saved from your iPhone"
        default: "Pinned by you"
        }
        guard let at = ISODate.parse(addedAt) else { return who }
        return "\(who), \(Words.ago(at, now: now))"
    }
}

/// The command ids of moodboard writes whose answer didn't arrive, by what they sent: trying the
/// same write again reuses its id. Forgotten once the Mac answers either way.
@MainActor
enum MoodRetry {
    static var ids: [String: String] = [:]

    static func signature(_ method: String, _ args: [JSONValue]) -> String {
        let data = (try? JSONEncoder.sorted.encode(args)) ?? Data()
        return method + ":" + data.base64EncodedString()
    }
}

private extension JSONEncoder {
    static let sorted: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return e
    }()
}
