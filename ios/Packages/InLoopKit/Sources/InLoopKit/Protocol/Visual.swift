import Foundation

/// A loop's picture (ADR-080, `PhoneVisual` in protocol.ts): Claude's drawing for that loop, the
/// person's emoji or photo, made on the Mac as a small square JPEG, or, with none, the loop's
/// colour and the Open O pattern from its name (`LoopPattern`). Older Macs send none.
public struct LoopVisual: Codable, Sendable, Hashable {
    /// Changes whenever the picture does; decoded pictures are cached by it.
    public var version: String
    /// The loop's colour, `#rrggbb`.
    public var color: String
    /// drawn, emoji, photo or pattern; anything newer reads as pattern (`Kind.other`).
    public var kind: String
    /// claude or you.
    public var source: String
    /// Kept as it is: Claude doesn't change it as the work grows.
    public var locked: Bool
    /// Claude is drawing new ones now.
    public var drawing: Bool?
    /// The picture, a JPEG data URL (160 px square). Absent: show the pattern.
    public var jpeg: String?
    /// Claude's line on the idea.
    public var idea: String?
    /// The person's emoji: drawn here on `color` when there's no `jpeg`.
    public var emoji: String?

    public init(version: String, color: String, kind: String, source: String = "claude", locked: Bool = false,
                drawing: Bool? = nil, jpeg: String? = nil, idea: String? = nil, emoji: String? = nil) {
        self.version = version; self.color = color; self.kind = kind; self.source = source
        self.locked = locked; self.drawing = drawing; self.jpeg = jpeg; self.idea = idea; self.emoji = emoji
    }

    public enum Kind: String, Sendable { case drawn, emoji, photo, pattern, other }
    public var pictureKind: Kind { Kind(rawValue: kind) ?? .other }
    public var byYou: Bool { source == "you" }
    public var isDrawing: Bool { drawing == true }

    /// The JPEG's bytes, when there's one that reads.
    public var imageData: Data? { DataURL.bytes(jpeg) }

    /// The loop's colour as 0…1 components, or nil when it isn't `#rrggbb`.
    public var rgb: (r: Double, g: Double, b: Double)? { LoopPattern.rgb(color) }
}

/// The picture sheet (`visual:get`, and `visual:set`'s answer; `PhoneVisualView`).
public struct LoopVisualView: Codable, Sendable, Hashable {
    public var project: String
    public var current: LoopVisual
    public var variants: [Variant]
    public var colors: [Color]
    /// The picture's own colour among `colors`, or "" for Claude's.
    public var colorId: String
    /// Why the last drawing didn't work.
    public var problem: String?
    /// A change the person asked for that waits for Claude.
    public var asked: String?

    public struct Variant: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var idea: String
        public var jpeg: String?
        public var chosen: Bool
        public var imageData: Data? { DataURL.bytes(jpeg) }
        public init(id: String, idea: String, jpeg: String? = nil, chosen: Bool = false) {
            self.id = id; self.idea = idea; self.jpeg = jpeg; self.chosen = chosen
        }
    }

    public struct Color: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var name: String
        public var hex: String
        public init(id: String, name: String, hex: String) { self.id = id; self.name = name; self.hex = hex }
    }

    public init(project: String, current: LoopVisual, variants: [Variant] = [], colors: [Color] = [],
                colorId: String = "", problem: String? = nil, asked: String? = nil) {
        self.project = project; self.current = current; self.variants = variants; self.colors = colors
        self.colorId = colorId; self.problem = problem; self.asked = asked
    }
}

/// A change to the picture (`visual:set`'s second argument).
public enum LoopVisualChange: Sendable, Hashable {
    case pick(String)
    case color(String)
    case emoji(String)
    /// A JPEG, base64.
    case photo(String)
    case lock(Bool)
    case redo(note: String?)
    /// Back to Claude's own.
    case claude

    public var json: JSONValue {
        switch self {
        case let .pick(id): ["op": "pick", "id": .string(id)]
        case let .color(c): ["op": "color", "color": .string(c)]
        case let .emoji(e): ["op": "emoji", "emoji": .string(e)]
        case let .photo(b64): ["op": "photo", "image": .string(b64)]
        case let .lock(on): ["op": "lock", "locked": .bool(on)]
        case let .redo(note):
            if let note, !note.isEmpty { ["op": "redo", "note": .string(note)] } else { ["op": "redo"] }
        case .claude: ["op": "claude"]
        }
    }
}

/// The stand-in until a loop has a picture: the same numbers as `patternFor` in
/// src/core/visual/shared.ts, so a loop looks the same on the Mac and here, even from an older
/// Mac that sends no picture at all.
public struct LoopPattern: Sendable, Hashable {
    /// `#rrggbb`.
    public var color: String
    /// The Open O's break, degrees clockwise from 12 o'clock.
    public var turn: Double
    /// The ring's centre and radius in a 64-point square.
    public var cx: Double
    public var cy: Double
    public var r: Double

    /// Pine, sky, iris, rose, clay, slate (VISUAL_COLORS).
    public static let colors = ["#2f6f62", "#3f6fa8", "#5f50a8", "#a84d6a", "#b0603a", "#4f5d68"]

    /// The window's hash: `h = h * 31 + codePoint`, as an unsigned 32-bit number.
    public static func hash(_ name: String) -> UInt32 {
        var h: UInt32 = 0
        for scalar in name.unicodeScalars { h = h &* 31 &+ scalar.value }
        return h
    }

    public static func of(_ name: String) -> LoopPattern {
        let h = hash(name)
        let color = colors[Int(h % UInt32(colors.count))]
        let corner = Int((h >> 7) % 4)
        let cx: Double = corner % 2 == 1 ? 46 : 18
        let cy: Double = corner > 1 ? 46 : 18
        let base: Double = [135, 225, 45, 315][corner]
        let step = Double(Int((h >> 3) % 5) - 2) * 15
        let turn = (base + step + 360).truncatingRemainder(dividingBy: 360)
        let r = 24 + Double((h >> 9) % 3) * 3
        return LoopPattern(color: color, turn: turn, cx: cx, cy: cy, r: r)
    }

    /// `#rrggbb` → 0…1 components.
    public static func rgb(_ hex: String) -> (r: Double, g: Double, b: Double)? {
        guard hex.count == 7, hex.first == "#", let v = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        return (Double((v >> 16) & 0xff) / 255, Double((v >> 8) & 0xff) / 255, Double(v & 0xff) / 255)
    }
}
