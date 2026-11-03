import SwiftUI

/// The new-loop flow's small pictures, drawn as the Mac draws them (glyphs.tsx, ADR-055's Oct 31
/// addendum): every one from the Open O's pen on a 96-point square, sage for Claude and the
/// amber dot for you. A role is a little scene of the two; a template is the thing it makes.
struct LoopGlyph: View {
    enum Kind { case role, template }

    let kind: Kind
    let id: String
    var size: CGFloat = 48
    var ink: GlyphInk? = nil

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let inks = ink ?? GlyphInk.standard(scheme)
        Canvas { ctx, canvas in
            var c = ctx
            let s = min(canvas.width, canvas.height) / 96
            c.scaleBy(x: s, y: s)
            Pen(ctx: c, ink: inks).draw(kind == .role ? GlyphArt.role(id) : GlyphArt.template(id))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Who's who in a glyph: Claude's line, your dot, the quiet lines, and the paper a card sits on.
struct GlyphInk {
    var claude: Color
    var you: Color
    var soft: Color
    var paper: Color

    static func standard(_ scheme: ColorScheme) -> GlyphInk {
        scheme == .dark
            ? GlyphInk(claude: .rgb(0x67b8a4), you: .rgb(0xe8b03a), soft: .rgb(0x3d6b5f), paper: .rgb(0x1b2321))
            : GlyphInk(claude: .rgb(0x2f6f62), you: .rgb(0xe0a422), soft: .rgb(0x9fc5b8), paper: .rgb(0xfffdf9))
    }

    /// On the pine field: Claude in near-white, the quiet lines see-through.
    static let onField = GlyphInk(claude: .rgb(0xe6f2ed), you: .rgb(0xe8b03a), soft: .white.opacity(0.32), paper: .rgb(0x2a6559))
}

/// One stroke of a glyph, in the 96-unit square.
enum GlyphMark {
    /// An open o: the arc with the brand's break at half past one, and the dot in it.
    case loop(cx: Double, cy: Double, d: Double, bare: Bool = false, sw: Double? = nil)
    /// A whole o, one of Claude's people.
    case ring(cx: Double, cy: Double, d: Double, soft: Bool = false, sw: Double? = nil)
    /// You: the amber dot, as big as the brand makes it next to a stroke of `sw`.
    case you(cx: Double, cy: Double, sw: Double = 5)
    case path(Path, soft: Bool, width: Double)
    case rect(CGRect, radius: Double, soft: Bool, width: Double, rotate: Double = 0, paper: Bool = false)
    /// A quiet dot (a day on the calendar).
    case dot(cx: Double, cy: Double, r: Double)
}

/// The art, from glyphs.tsx: the same coordinates, so a phone's card and the Mac's match.
enum GlyphArt {
    private static func p(_ build: (inout Path) -> Void) -> Path { var path = Path(); build(&path); return path }

    static func role(_ id: String) -> [GlyphMark] {
        switch id {
        case "ceo":
            // You're the board: you at the head of the table, and Claude's one big lap, done.
            return [.you(cx: 48, cy: 16, sw: 9),
                    .path(p { $0.move(to: .init(x: 24, y: 31)); $0.addLine(to: .init(x: 72, y: 31)) }, soft: true, width: 5),
                    .loop(cx: 48, cy: 64, d: 48, bare: true, sw: 6),
                    .path(p { $0.move(to: .init(x: 38, y: 64)); $0.addLine(to: .init(x: 45, y: 71)); $0.addLine(to: .init(x: 59, y: 57)) }, soft: false, width: 5)]
        case "board":
            // The advisory panel:
            // three o's across a table, and you in front of them, presenting.
            return [.ring(cx: 22, cy: 36, d: 22), .ring(cx: 48, cy: 28, d: 22), .ring(cx: 74, cy: 36, d: 22),
                    .path(p { $0.move(to: .init(x: 14, y: 58)); $0.addLine(to: .init(x: 82, y: 58)) }, soft: true, width: 5),
                    .you(cx: 48, cy: 76, sw: 8)]
        case "manager":
            // The steps Claude set with you; you on the first, and the next one marked out.
            return [.path(p {
                $0.move(to: .init(x: 12, y: 80)); $0.addLine(to: .init(x: 34, y: 80)); $0.addLine(to: .init(x: 34, y: 62))
                $0.addLine(to: .init(x: 54, y: 62)); $0.addLine(to: .init(x: 54, y: 44)); $0.addLine(to: .init(x: 74, y: 44))
            }, soft: false, width: 5),
                    .ring(cx: 74, cy: 24, d: 24), .you(cx: 23, cy: 70, sw: 8)]
        case "collaborator":
            // Two o's side by side, overlapping; you in the middle, where it's decided.
            return [.ring(cx: 34, cy: 48, d: 48, sw: 6), .ring(cx: 62, cy: 48, d: 48, sw: 6), .you(cx: 48, cy: 48, sw: 7)]
        case "employee":
            // Claude goes the whole loop and comes back with proof; you close it.
            return [.loop(cx: 48, cy: 48, d: 64, sw: 7),
                    .path(p { $0.move(to: .init(x: 37, y: 49)); $0.addLine(to: .init(x: 45, y: 57)); $0.addLine(to: .init(x: 60, y: 41)) }, soft: false, width: 6)]
        case "intern":
            // A small o, and a check-in with you at every short step.
            return [.ring(cx: 16, cy: 60, d: 20),
                    .path(p {
                        $0.move(to: .init(x: 30, y: 56)); $0.addLine(to: .init(x: 36, y: 52))
                        $0.move(to: .init(x: 50, y: 46)); $0.addLine(to: .init(x: 56, y: 42))
                        $0.move(to: .init(x: 70, y: 36)); $0.addLine(to: .init(x: 76, y: 32))
                    }, soft: false, width: 5),
                    .you(cx: 43, cy: 48, sw: 7), .you(cx: 63, cy: 38, sw: 7), .you(cx: 83, cy: 28, sw: 7)]
        default:
            return template("open")
        }
    }

    static func template(_ id: String) -> [GlyphMark] {
        switch id {
        case "page":
            // Someone's own loop: a page of their notes, with the dot where they left off.
            return [.rect(CGRect(x: 22, y: 14, width: 52, height: 68), radius: 9, soft: false, width: 5),
                    .path(p {
                        $0.move(to: .init(x: 34, y: 34)); $0.addLine(to: .init(x: 62, y: 34))
                        $0.move(to: .init(x: 34, y: 46)); $0.addLine(to: .init(x: 62, y: 46))
                        $0.move(to: .init(x: 34, y: 58)); $0.addLine(to: .init(x: 50, y: 58))
                    }, soft: true, width: 4),
                    .you(cx: 60, cy: 58, sw: 6)]
        case "starting-point":
            // Someone else's work behind, your own copy laid over it, and you on it (ADR-065).
            return [.rect(CGRect(x: 12, y: 10, width: 46, height: 58), radius: 9, soft: true, width: 5),
                    .rect(CGRect(x: 36, y: 28, width: 46, height: 58), radius: 9, soft: false, width: 5, paper: true),
                    .path(p {
                        $0.move(to: .init(x: 47, y: 47)); $0.addLine(to: .init(x: 71, y: 47))
                        $0.move(to: .init(x: 47, y: 59)); $0.addLine(to: .init(x: 65, y: 59))
                    }, soft: true, width: 4),
                    .you(cx: 70, cy: 73, sw: 6)]
        case "website":
            // A page in a window, and you at its button.
            return [.rect(CGRect(x: 14, y: 20, width: 68, height: 56), radius: 9, soft: false, width: 5),
                    .path(p { $0.move(to: .init(x: 14, y: 34)); $0.addLine(to: .init(x: 82, y: 34)) }, soft: false, width: 4),
                    .path(p {
                        $0.move(to: .init(x: 26, y: 48)); $0.addLine(to: .init(x: 58, y: 48))
                        $0.move(to: .init(x: 26, y: 58)); $0.addLine(to: .init(x: 48, y: 58))
                    }, soft: true, width: 4),
                    .you(cx: 66, cy: 64, sw: 5.6)]
        case "brand":
            // A mark on a card, tilted the way a sample sits on a desk.
            return [.rect(CGRect(x: 18, y: 22, width: 60, height: 52), radius: 8, soft: true, width: 4, rotate: -8),
                    .loop(cx: 48, cy: 48, d: 34)]
        case "event":
            // A month, and the day.
            return [.rect(CGRect(x: 18, y: 24, width: 60, height: 54), radius: 9, soft: false, width: 5),
                    .path(p {
                        $0.move(to: .init(x: 34, y: 16)); $0.addLine(to: .init(x: 34, y: 28))
                        $0.move(to: .init(x: 62, y: 16)); $0.addLine(to: .init(x: 62, y: 28))
                    }, soft: false, width: 5),
                    .dot(cx: 32, cy: 46, r: 3), .dot(cx: 48, cy: 46, r: 3), .dot(cx: 64, cy: 46, r: 3),
                    .dot(cx: 32, cy: 62, r: 3), .dot(cx: 64, cy: 62, r: 3),
                    .you(cx: 48, cy: 62, sw: 6)]
        case "business":
            // From a small idea to the whole loop.
            return [.ring(cx: 20, cy: 70, d: 14), .ring(cx: 40, cy: 60, d: 22), .loop(cx: 68, cy: 42, d: 36)]
        case "financial-model":
            // Three columns, rising, and you on top of the last.
            return [.path(p { $0.move(to: .init(x: 14, y: 80)); $0.addLine(to: .init(x: 82, y: 80)) }, soft: true, width: 4),
                    .path(p {
                        $0.move(to: .init(x: 28, y: 70)); $0.addLine(to: .init(x: 28, y: 56))
                        $0.move(to: .init(x: 48, y: 70)); $0.addLine(to: .init(x: 48, y: 44))
                        $0.move(to: .init(x: 68, y: 70)); $0.addLine(to: .init(x: 68, y: 32))
                    }, soft: false, width: 9),
                    .you(cx: 68, cy: 17, sw: 6)]
        case "coaching":
            // A winding road to the goal.
            return [.path(p {
                $0.move(to: .init(x: 14, y: 78))
                $0.addCurve(to: .init(x: 50, y: 52), control1: .init(x: 40, y: 78), control2: .init(x: 26, y: 52))
                $0.addCurve(to: .init(x: 70, y: 30), control1: .init(x: 74, y: 52), control2: .init(x: 62, y: 34))
            }, soft: true, width: 5),
                    .loop(cx: 74, cy: 24, d: 26), .ring(cx: 16, cy: 78, d: 14)]
        case "board":
            return role("board")
        case "hobby":
            // Rings that grow, each a lap of practice.
            return [.loop(cx: 48, cy: 48, d: 72, sw: 7), .loop(cx: 48, cy: 48, d: 50, bare: true, sw: 7),
                    .loop(cx: 48, cy: 48, d: 28, bare: true, sw: 7)]
        case "open":
            return [.loop(cx: 48, cy: 48, d: 60)]
        default:
            // A role's id stands in for a template of the same name (the board); else the open loop.
            return ["manager", "collaborator", "employee", "intern"].contains(id) ? role(id) : [.loop(cx: 48, cy: 48, d: 60)]
        }
    }
}

/// Draws marks into a canvas already scaled to the 96-unit square.
private struct Pen {
    let ctx: GraphicsContext
    let ink: GlyphInk

    func draw(_ marks: [GlyphMark]) { for m in marks { draw(m) } }

    private func stroke(_ path: Path, _ color: Color, _ width: Double) {
        ctx.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    private func draw(_ mark: GlyphMark) {
        switch mark {
        case let .loop(cx, cy, d, bare, sw):
            let g = OpenOGeom(d: d, clear: d <= 32 ? OpenO.clearSmall : OpenO.clear, sw: sw)
            var arc = Path()
            arc.addArc(center: CGPoint(x: cx, y: cy), radius: g.rc,
                       startAngle: .degrees(OpenO.theta + g.half - 90), endAngle: .degrees(OpenO.theta - g.half + 270), clockwise: false)
            stroke(arc, ink.claude, g.sw)
            if !bare {
                let c = clockPoint(OpenO.theta, g.rc, cx, cy)
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - g.rd, y: c.y - g.rd, width: g.rd * 2, height: g.rd * 2)), with: .color(ink.you))
            }
        case let .ring(cx, cy, d, soft, sw):
            let w = sw ?? OpenO.stroke * d
            let r = (d - w) / 2
            stroke(Path(ellipseIn: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)), soft ? ink.soft : ink.claude, w)
        case let .you(cx, cy, sw):
            let r = OpenO.dot * sw / 2
            ctx.fill(Path(ellipseIn: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)), with: .color(ink.you))
        case let .path(path, soft, width):
            stroke(path, soft ? ink.soft : ink.claude, width)
        case let .rect(r, radius, soft, width, rotate, paper):
            var shape = Path(roundedRect: r, cornerRadius: radius, style: .continuous)
            if rotate != 0 {
                shape = shape.applying(CGAffineTransform(translationX: -48, y: -48)
                    .concatenating(CGAffineTransform(rotationAngle: rotate * .pi / 180))
                    .concatenating(CGAffineTransform(translationX: 48, y: 48)))
            }
            if paper { ctx.fill(shape, with: .color(ink.paper)) }
            stroke(shape, soft ? ink.soft : ink.claude, width)
        case let .dot(cx, cy, r):
            ctx.fill(Path(ellipseIn: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)), with: .color(ink.soft))
        }
    }
}

/// The Open O's construction for any diameter (open-o.ts's `openOGeom`).
struct OpenOGeom {
    let sw: Double
    let rc: Double
    let rd: Double
    let half: Double

    init(d: Double, clear: Double = OpenO.clear, sw: Double? = nil) {
        let w = sw ?? OpenO.stroke * d
        self.sw = w
        rc = (d - w) / 2
        rd = OpenO.dot * w / 2
        let gap = rd + w / 2 + clear * w
        half = 2 * asin(min(1, gap / (2 * rc))) * 180 / .pi
    }
}

/// A point at clock angle `a` (0 is twelve o'clock, clockwise) on a circle.
func clockPoint(_ a: Double, _ r: Double, _ cx: Double, _ cy: Double) -> CGPoint {
    let t = a * .pi / 180
    return CGPoint(x: cx + r * sin(t), y: cy - r * cos(t))
}

// MARK: - The role card's small charts

/// How often Claude checks in, as dots along a line: one for the board, five for the intern.
struct RhythmDots: View {
    let n: Int
    var color: Color = Theme.pine
    var line: Color = Theme.pineSoft

    var body: some View {
        Canvas { ctx, size in
            let w = size.width, h = size.height
            var road = Path()
            road.move(to: CGPoint(x: 2, y: h / 2)); road.addLine(to: CGPoint(x: w - 2, y: h / 2))
            ctx.stroke(road, with: .color(line), style: StrokeStyle(lineWidth: 2, lineCap: .round))
            let r = h / 2
            for i in 0..<max(1, n) {
                let x = n <= 1 ? w - r - 1 : r + 1 + Double(i) * (w - 2 * r - 2) / Double(n - 1)
                ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: 0, width: r * 2, height: h)), with: .color(color))
            }
        }
        .frame(width: 52, height: 7)
        .accessibilityHidden(true)
    }
}

/// What you decide, as three dots: one for taste and the big calls, three for everything.
struct SayDots: View {
    let n: Int
    var on: Color = Theme.amber
    var off: Color = Theme.line

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<3, id: \.self) { i in
                Circle()
                    .fill(i < n ? on : .clear)
                    .overlay(Circle().strokeBorder(i < n ? .clear : off, lineWidth: 1.5))
                    .frame(width: 9, height: 9)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Where each step size stops along the loop, as a share of one lap (the break is the end).
enum StepStops {
    static let at: [String: Double] = ["small": 0.3, "day": 0.62, "v1": 1]
}

/// The step size as a lap of the loop (glyphs.tsx's `StepLoop`): Claude sets off from the break
/// and goes round; the stops are where it checks in with you, and the dot (you) waits at the one
/// picked. A finished first version is the whole lap. The dot travels on a spring when the pick
/// changes; with Reduce Motion it moves without travelling.
struct StepLap: View {
    let at: String?
    var size: CGFloat = 120
    var road: Color = Theme.pineSoft
    var done: Color = Theme.pine
    var stop: Color = Theme.card
    var you: Color = Theme.amber

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var g: OpenOGeom { OpenOGeom(d: 176, sw: 14) }
    private var t: Double { at.flatMap { StepStops.at[$0] } ?? 0 }

    var body: some View {
        let g = g
        let a0 = OpenO.theta + g.half
        let share = (360 - 2 * g.half) / (360 - g.half)
        let k = size / 200
        ZStack {
            LapArc(half: g.half, rc: g.rc).stroke(road, style: StrokeStyle(lineWidth: g.sw, lineCap: .round))
            LapArc(half: g.half, rc: g.rc).trim(from: 0, to: min(1, t / share))
                .stroke(done, style: StrokeStyle(lineWidth: g.sw, lineCap: .round))
            ForEach(["small", "day"], id: \.self) { id in
                let s = StepStops.at[id] ?? 0
                let p = clockPoint(a0 + (360 - g.half) * s, g.rc, 100, 100)
                Circle().fill(s <= t ? done.opacity(0.35) : stop)
                    .frame(width: g.sw * 0.6, height: g.sw * 0.6)
                    .position(p)
            }
            let start = clockPoint(a0, g.rc, 100, 100)
            Circle().fill(you)
                .frame(width: g.rd * 2, height: g.rd * 2)
                .position(start)
                .frame(width: 200, height: 200)
                .rotationEffect(.degrees((360 - g.half) * t))
        }
        .frame(width: 200, height: 200)
        .scaleEffect(k)
        .frame(width: size, height: size)
        .animation(reduceMotion ? nil : .spring(response: 0.7, dampingFraction: 0.72), value: t)
        .accessibilityHidden(true)
    }
}

/// The lap's road, on a 200-point square: from the break's far side, clockwise, round to its near side.
private struct LapArc: Shape {
    let half: Double
    let rc: Double

    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.addArc(center: CGPoint(x: 100, y: 100), radius: rc,
                 startAngle: .degrees(OpenO.theta + half - 90), endAngle: .degrees(OpenO.theta + 360 - half - 90), clockwise: false)
        return p
    }
}
