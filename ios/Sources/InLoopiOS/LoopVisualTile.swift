import InLoopKit
import SwiftUI
import UIKit

/// A loop's picture (ADR-080) where its letter used to be: Claude's drawing for that loop, made
/// on the Mac as a small JPEG; the person's emoji on the loop's colour; or, until there's a
/// picture (or from an older Mac), the loop's colour with the Open O pattern from its name, the
/// same as the Mac draws. Never a plain letter.
struct LoopVisualTile: View {
    let name: String
    let visual: LoopVisual?
    var size: CGFloat = 44

    init(loop: LoopSummary, size: CGFloat = 44) {
        name = loop.name; visual = loop.visual; self.size = size
    }

    init(name: String, visual: LoopVisual?, size: CGFloat = 44) {
        self.name = name; self.visual = visual; self.size = size
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathing = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        content
            .frame(width: size, height: size)
            .clipShape(shape)
            .overlay(shape.strokeBorder(.black.opacity(0.08), lineWidth: 1))
            .opacity(visual?.isDrawing == true && !reduceMotion ? (breathing ? 0.62 : 1) : 1)
            .onAppear {
                guard visual?.isDrawing == true, !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.8).repeatForever(autoreverses: true)) { breathing = true }
            }
            .accessibilityHidden(true)
    }

    @ViewBuilder private var content: some View {
        if let image = Self.image(visual) {
            Image(uiImage: image).resizable().interpolation(.high).scaledToFill()
        } else if visual?.pictureKind == .emoji, let emoji = visual?.emoji {
            ZStack {
                field
                Text(emoji).font(.system(size: size * 0.58)).minimumScaleFactor(0.5)
            }
        } else {
            LoopPatternView(name: name, color: visual.map { Color(loopHex: $0.color) })
        }
    }

    private var field: some View {
        LinearGradient(colors: [.white.opacity(0.14), .black.opacity(0.14)], startPoint: .topLeading, endPoint: .bottomTrailing)
            .background(Color(loopHex: visual?.color ?? LoopPattern.of(name).color))
    }

    /// Decoded pictures by version: Today, the Loops tab and the loop's page share them.
    private static let cache = NSCache<NSString, UIImage>()

    static func image(_ v: LoopVisual?) -> UIImage? {
        guard let v, v.jpeg != nil else { return nil }
        let key = v.version as NSString
        if let hit = cache.object(forKey: key) { return hit }
        guard let data = v.imageData, let image = UIImage(data: data) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }

    static func image(jpeg: String?) -> UIImage? {
        DataURL.bytes(jpeg).flatMap(UIImage.init(data:))
    }
}

/// The stand-in: the loop's colour, and the Open O large in a corner with its break turned to
/// the middle, the amber dot in the break, and a fainter ring inside (`patternSvg` on the Mac).
struct LoopPatternView: View {
    let name: String
    /// The loop's colour from the Mac, when it sent one (else the name's).
    var color: Color?

    var body: some View {
        let p = LoopPattern.of(name)
        Canvas { ctx, size in
            let k = size.width / 64
            let rect = CGRect(origin: .zero, size: size)
            ctx.fill(Path(rect), with: .color(color ?? Color(loopHex: p.color)))
            ctx.fill(Path(rect), with: .linearGradient(Gradient(colors: [.white.opacity(0.14), .black.opacity(0.14)]),
                                                       startPoint: .zero, endPoint: CGPoint(x: size.width, y: size.height)))
            let c = CGPoint(x: p.cx * k, y: p.cy * k)
            let r = p.r * k
            // Angles here run clockwise from 3 o'clock; the pattern's run clockwise from 12.
            let gap = 40.0
            var ring = Path()
            ring.addArc(center: c, radius: r, startAngle: .degrees(p.turn + gap / 2 - 90),
                        endAngle: .degrees(p.turn - gap / 2 - 90 + 360), clockwise: false)
            var inner = Path()
            inner.addArc(center: c, radius: r * 0.58, startAngle: .zero, endAngle: .degrees(360), clockwise: false)
            ctx.stroke(inner, with: .color(.white.opacity(0.14)), lineWidth: 3 * k)
            ctx.stroke(ring, with: .color(.white.opacity(0.4)), style: StrokeStyle(lineWidth: 5.5 * k, lineCap: .round))
            let a = (p.turn - 90) * .pi / 180
            let dot = CGPoint(x: c.x + r * cos(a), y: c.y + r * sin(a))
            let d = 4.4 * k
            ctx.fill(Path(ellipseIn: CGRect(x: dot.x - d, y: dot.y - d, width: d * 2, height: d * 2)),
                     with: .color(Color(loopHex: "#f2b33d")))
        }
    }
}

extension Color {
    /// `#rrggbb`; pine for anything else.
    init(loopHex hex: String) {
        if let c = LoopPattern.rgb(hex) {
            self = Color(red: c.r, green: c.g, blue: c.b)
        } else {
            self = .rgb(0x2f6f62)
        }
    }
}
