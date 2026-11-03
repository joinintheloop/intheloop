import InLoopKit
import SwiftUI

/// The You tab's icons, drawn with the Mac Settings sidebar's pen (`PaneGlyph`, glyphs.tsx): a
/// 24-unit grid, round ends, one stroke weight for the set, sage for the thing, and the amber dot
/// only where it means you. On iOS each sits in a soft sage tile, as System Settings' rows do.
enum SettingsGlyph {
    case me, remembers, voice, mac, connect, phone, about, fonts, privacy, loops
    /// ADR-076: who hosts meetings, Claude's o at the head of the table.
    case host
    /// ADR-069: a brain dump, and where its pieces go (a pin, a note to a loop, a new loop).
    case dump, pin, note, newLoop
    /// ADR-075: the call's sounds.
    case sounds
    /// ADR-081: your screen shown to Claude (a phone with Claude's loop on it), and the meeting
    /// in a small window over another app.
    case screen, pip
}

struct GlyphView: View {
    let glyph: SettingsGlyph
    var size: CGFloat = 18
    var tint: Color = Theme.pine
    var you: Color = Theme.amber

    private static let pen: CGFloat = 2.2

    var body: some View {
        Canvas { ctx, box in
            let k = min(box.width, box.height) / 24
            let line = StrokeStyle(lineWidth: Self.pen * k, lineCap: .round, lineJoin: .round)
            func stroke(_ p: Path, _ c: Color? = nil) {
                ctx.stroke(p.applying(CGAffineTransform(scaleX: k, y: k)), with: .color(c ?? tint), style: line)
            }
            func fill(_ p: Path, _ c: Color) { ctx.fill(p.applying(CGAffineTransform(scaleX: k, y: k)), with: .color(c)) }
            /// The brand's o, at pen weight: an arc with the break at half past one.
            func loop(_ cx: CGFloat, _ cy: CGFloat, _ d: CGFloat, open: Double = 52, _ c: Color? = nil) {
                var p = Path()
                p.addArc(center: CGPoint(x: cx, y: cy), radius: d / 2,
                         startAngle: .degrees(45 + open - 90), endAngle: .degrees(45 - open + 360 - 90), clockwise: false)
                stroke(p, c)
            }
            func ring(_ cx: CGFloat, _ cy: CGFloat, _ d: CGFloat, _ c: Color? = nil) {
                stroke(Path(ellipseIn: CGRect(x: cx - d / 2, y: cy - d / 2, width: d, height: d)), c)
            }
            switch glyph {
            case .me:
                // You: the dot, with shoulders.
                var p = Path()
                p.move(to: CGPoint(x: 4.6, y: 20.6))
                p.addCurve(to: CGPoint(x: 12, y: 13.9), control1: CGPoint(x: 4.6, y: 16.5), control2: CGPoint(x: 7.9, y: 13.9))
                p.addCurve(to: CGPoint(x: 19.4, y: 20.6), control1: CGPoint(x: 16.1, y: 13.9), control2: CGPoint(x: 19.4, y: 16.5))
                stroke(p)
                fill(Path(ellipseIn: CGRect(x: 8, y: 3.4, width: 8, height: 8)), you)
            case .remembers:
                // What Claude keeps: two lines held inside its loop.
                loop(12, 12, 18)
                var p = Path()
                p.move(to: CGPoint(x: 8.6, y: 10.2)); p.addLine(to: CGPoint(x: 14.2, y: 10.2))
                p.move(to: CGPoint(x: 8.6, y: 14.2)); p.addLine(to: CGPoint(x: 12.4, y: 14.2))
                stroke(p)
            case .voice:
                // Levels, as the pre-join's meter draws a voice.
                var p = Path()
                for (x, top, bottom) in [(4.5, 9.5, 14.5), (9.5, 6.0, 18.0), (14.5, 3.5, 20.5), (19.5, 8.0, 16.0)] as [(CGFloat, CGFloat, CGFloat)] {
                    p.move(to: CGPoint(x: x, y: top)); p.addLine(to: CGPoint(x: x, y: bottom))
                }
                stroke(p)
            case .host:
                // Who hosts: Claude's o at the head of the table.
                loop(12, 9.5, 11)
                var p = Path()
                p.move(to: CGPoint(x: 4, y: 19.5)); p.addLine(to: CGPoint(x: 20, y: 19.5))
                stroke(p)
            case .mac:
                // A Mac: the screen, and the desk it stands on.
                stroke(Path(roundedRect: CGRect(x: 3.5, y: 4, width: 17, height: 12), cornerRadius: 2.4))
                var p = Path()
                p.move(to: CGPoint(x: 9, y: 20)); p.addLine(to: CGPoint(x: 15, y: 20))
                p.move(to: CGPoint(x: 12, y: 16.4)); p.addLine(to: CGPoint(x: 12, y: 19.6))
                stroke(p)
            case .connect:
                // Two o's linked: this iPhone and the Mac, from anywhere. The back one paler.
                ring(14.6, 9.4, 11.5, tint.opacity(0.45))
                ring(9.4, 14.6, 11.5)
            case .phone:
                // A phone. No dot: it's the device, and amber is kept for you.
                stroke(Path(roundedRect: CGRect(x: 6, y: 3, width: 12, height: 18), cornerRadius: 3.2))
                var p = Path()
                p.move(to: CGPoint(x: 10.6, y: 17.4)); p.addLine(to: CGPoint(x: 13.4, y: 17.4))
                stroke(p)
            case .screen:
                // Your phone, with Claude's loop round something on it.
                stroke(Path(roundedRect: CGRect(x: 6, y: 3, width: 12, height: 18), cornerRadius: 3.2))
                loop(12, 11, 6.4, tint.opacity(0.55))
                fill(Path(ellipseIn: CGRect(x: 14.2, y: 6.6, width: 2.6, height: 2.6)), you)
            case .pip:
                // A screen, and the call in a small window in its corner.
                stroke(Path(roundedRect: CGRect(x: 3, y: 5, width: 18, height: 14), cornerRadius: 2.6))
                stroke(Path(roundedRect: CGRect(x: 11.4, y: 11.4, width: 6.6, height: 4.8), cornerRadius: 1.4), tint.opacity(0.55))
            case .about:
                // The Open O: In the Loop itself, in the same pen, with its dot in the break.
                loop(12, 12, 18, open: 46)
                let a = 45.0 * .pi / 180
                let c = CGPoint(x: 12 + 9 * sin(a), y: 12 - 9 * cos(a))
                fill(Path(ellipseIn: CGRect(x: c.x - 2.6, y: c.y - 2.6, width: 5.2, height: 5.2)), you)
            case .fonts:
                // Type: a serif capital's stem and bowl, plainly.
                var p = Path()
                p.move(to: CGPoint(x: 4, y: 20)); p.addLine(to: CGPoint(x: 10, y: 4)); p.addLine(to: CGPoint(x: 16, y: 20))
                p.move(to: CGPoint(x: 6.4, y: 14)); p.addLine(to: CGPoint(x: 13.6, y: 14))
                stroke(p)
                ring(18.2, 17, 5.6)
            case .privacy:
                // A lock whose shackle is an o's top half.
                stroke(Path(roundedRect: CGRect(x: 5, y: 11, width: 14, height: 10), cornerRadius: 2.6))
                var p = Path()
                p.move(to: CGPoint(x: 8.2, y: 11))
                p.addLine(to: CGPoint(x: 8.2, y: 8))
                p.addArc(center: CGPoint(x: 12, y: 8), radius: 3.8, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                p.addLine(to: CGPoint(x: 15.8, y: 11))
                stroke(p)
            case .loops:
                // A loop kept to itself: an o, and a second, paler, apart from it.
                loop(9, 12, 12)
                ring(18.5, 12, 6, tint.opacity(0.45))
            case .dump:
                // Words, said at once, running into the loop that sorts them.
                var p = Path()
                p.move(to: CGPoint(x: 2.6, y: 7.2)); p.addLine(to: CGPoint(x: 8.4, y: 7.2))
                p.move(to: CGPoint(x: 2.6, y: 12)); p.addLine(to: CGPoint(x: 6.4, y: 12))
                p.move(to: CGPoint(x: 2.6, y: 16.8)); p.addLine(to: CGPoint(x: 7.6, y: 16.8))
                stroke(p, tint.opacity(0.55))
                loop(15.6, 12, 11.4)
                fill(Path(ellipseIn: CGRect(x: 18.2, y: 5.2, width: 3.6, height: 3.6)), you)
            case .pin:
                // A card on the board, with your pin through its top.
                stroke(Path(roundedRect: CGRect(x: 5, y: 7, width: 14, height: 14), cornerRadius: 2.6))
                var p = Path()
                p.move(to: CGPoint(x: 8.6, y: 15.4)); p.addLine(to: CGPoint(x: 15.4, y: 15.4))
                stroke(p, tint.opacity(0.55))
                fill(Path(ellipseIn: CGRect(x: 9.4, y: 3.4, width: 5.2, height: 5.2)), you)
            case .note:
                // A word between meetings: a speech bubble with a line in it.
                var b = Path(roundedRect: CGRect(x: 3.4, y: 4.4, width: 17.2, height: 12.4), cornerRadius: 3.4)
                b.move(to: CGPoint(x: 8.4, y: 16.8)); b.addLine(to: CGPoint(x: 7.4, y: 20.6)); b.addLine(to: CGPoint(x: 12.4, y: 16.8))
                stroke(b)
                var p = Path()
                p.move(to: CGPoint(x: 7.6, y: 10.6)); p.addLine(to: CGPoint(x: 16.4, y: 10.6))
                stroke(p, tint.opacity(0.55))
            case .sounds:
                // A struck bar and the two rings it sends out: the call's soft sounds.
                var p = Path()
                p.move(to: CGPoint(x: 5, y: 8)); p.addLine(to: CGPoint(x: 5, y: 16))
                stroke(p)
                var r = Path()
                r.addArc(center: CGPoint(x: 6, y: 12), radius: 6.2, startAngle: .degrees(-40), endAngle: .degrees(40), clockwise: false)
                stroke(r)
                var r2 = Path()
                r2.addArc(center: CGPoint(x: 6, y: 12), radius: 12, startAngle: .degrees(-38), endAngle: .degrees(38), clockwise: false)
                stroke(r2, tint.opacity(0.45))
            case .newLoop:
                // A new loop: the o, and a plus beside it.
                loop(10.4, 13.4, 13.6)
                var p = Path()
                p.move(to: CGPoint(x: 19.4, y: 2.6)); p.addLine(to: CGPoint(x: 19.4, y: 8.6))
                p.move(to: CGPoint(x: 16.4, y: 5.6)); p.addLine(to: CGPoint(x: 22.4, y: 5.6))
                stroke(p)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A row's icon: the glyph in a soft sage tile, sized with the text.
struct GlyphTile: View {
    let glyph: SettingsGlyph
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 30

    init(_ glyph: SettingsGlyph) { self.glyph = glyph }

    var body: some View {
        RoundedRectangle(cornerRadius: side * 0.27, style: .continuous)
            .fill(Theme.pineSoft)
            .frame(width: side, height: side)
            .overlay(GlyphView(glyph: glyph, size: side * 0.6))
    }
}

/// One row of the You tab: tile, title, an optional line under it, and a value at the end.
struct SettingsRow: View {
    let glyph: SettingsGlyph
    let title: String
    var subtitle: String? = nil
    var value: String? = nil
    /// An edit made here hasn't reached the Mac yet.
    var waiting = false

    var body: some View {
        HStack(spacing: 14) {
            GlyphTile(glyph)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body).foregroundStyle(Theme.ink)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.subheadline).foregroundStyle(Theme.ink3).lineLimit(2)
                }
            }
            Spacer(minLength: 8)
            if waiting { WaitingMark() }
            if let value {
                Text(value).font(.body).foregroundStyle(Theme.ink3).lineLimit(1)
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}

/// "Waiting for your Mac": an edit kept on this iPhone until the Mac answers.
struct WaitingMark: View {
    var label = true

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "clock").font(.caption2.weight(.semibold))
            if label { Text("Waiting for your Mac").font(.caption.weight(.semibold)) }
        }
        .foregroundStyle(Theme.amberInk)
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(Theme.amberSoft, in: .capsule)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Waiting for your Mac")
    }
}

/// The tab's paper, with a soft sage field at the top: a place, not a blank page.
struct YouBackground: View {
    var body: some View {
        ZStack(alignment: .top) {
            Theme.paper
            RadialGradient(colors: [Theme.pineSoft.opacity(0.85), Theme.pineSoft.opacity(0)],
                           center: UnitPoint(x: 0.85, y: 0), startRadius: 10, endRadius: 520)
                .frame(height: 560)
        }
        .ignoresSafeArea()
    }
}

/// A list section's header, in the app's small capitals.
struct YouSectionHeader: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased())
            .font(.caption.weight(.semibold)).tracking(0.8)
            .foregroundStyle(Theme.pine)
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// The You tab's grouped list look: cards on the sage-washed paper.
    func youList() -> some View {
        listStyle(.insetGrouped)
            .contentMargins(.top, 8, for: .scrollContent)
            .listSectionSpacing(22)
            .scrollContentBackground(.hidden)
            .background(YouBackground())
            .listRowSeparatorTint(Theme.line)
    }

    /// A row's card in the You tab's lists.
    func youRow() -> some View { listRowBackground(Theme.card) }
}
