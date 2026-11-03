import SwiftUI

/// The Open O (ADR-060), In the Loop's mark: a sage loop with a clean break at half past one and
/// the amber dot centred in the break, never touching the ring. Compiled into the app and the
/// widget extension (the call pill). The numbers are brand/tools/gen.py's (`open_o_geom`), the
/// same as src/app/shared/open-o-data.ts: change them there and here together.
enum OpenO {
    /// The break's centre, in clock degrees (0 is twelve o'clock, clockwise).
    static let theta = 45.0
    /// The stroke, as a share of the outer diameter.
    static let stroke = 0.19
    /// The dot's diameter, as a multiple of the stroke.
    static let dot = 1.3
    /// Clear space between the dot and each round arc end, as a multiple of the stroke.
    static let clear = 0.5
    /// The same at 16 to 32 pt, where antialiasing eats a pixel of it.
    static let clearSmall = 0.75
    /// The closed loop: the arc swept shut round the dot, still never touching it.
    static let clearClosed = 0.25

    /// Degrees from the break's centre to each arc end's centre (it doesn't depend on the size).
    static func half(clear: Double) -> Double {
        let rc = (1 - stroke) / 2
        let d = dot * stroke / 2 + stroke / 2 + clear * stroke
        return 2 * asin(min(1, d / (2 * rc))) * 180 / .pi
    }
}

/// The mark, drawn at `size` points. At rest it's the brand; working, the loop turns slowly
/// with the dot riding in the break (Claude is at it); closed, the break narrows round the dot
/// (decided), with a spring. Reduce Motion: nothing turns, the dot fades in and out instead, and
/// opening or closing is a cross-fade.
struct OpenOMark: View {
    enum Look: Equatable { case rest, working, closed }

    var size: CGFloat
    var look: Look = .rest
    /// Claude's colour and yours; the brand's pine and amber when left out.
    var arc: Color?
    var dot: Color?
    /// Seconds per turn while working: the brand's 6, slower for a big mark behind a screen.
    var period: Double = 6

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: look != .working)) { ctx in
            let t = ctx.date.timeIntervalSinceReferenceDate
            let turning = look == .working && !reduceMotion
            figure(dotOpacity: look == .working && reduceMotion ? 0.65 + 0.35 * cos(t * 2 * .pi / 3) : 1)
                .rotationEffect(.degrees(turning ? (t / period).truncatingRemainder(dividingBy: 1) * 360 : 0))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func figure(dotOpacity: Double) -> some View {
        let open = OpenO.half(clear: size <= 32 ? OpenO.clearSmall : OpenO.clear)
        let shut = OpenO.half(clear: OpenO.clearClosed)
        return ZStack {
            if reduceMotion {
                ring(open).opacity(look == .closed ? 0 : 1)
                ring(shut).opacity(look == .closed ? 1 : 0)
            } else {
                ring(look == .closed ? shut : open)
            }
            Circle()
                .fill(dot ?? (scheme == .dark ? .openORGB(0xe8b03a) : .openORGB(0xe0a422)))
                .frame(width: OpenO.dot * OpenO.stroke * size, height: OpenO.dot * OpenO.stroke * size)
                .offset(OpenOArc.point(OpenO.theta, size: size))
                .opacity(dotOpacity)
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.35) : .interpolatingSpring(stiffness: 210, damping: 17), value: look)
    }

    private func ring(_ half: Double) -> some View {
        OpenOArc(half: half)
            .stroke(arc ?? (scheme == .dark ? .openORGB(0x67b8a4) : .openORGB(0x2f6f62)),
                    style: StrokeStyle(lineWidth: OpenO.stroke * size, lineCap: .round))
    }
}

/// The loop's arc: everything but the break, on the stroke's centreline. `half` animates, so
/// closing sweeps both ends in round the dot.
struct OpenOArc: Shape {
    var half: Double

    var animatableData: Double {
        get { half }
        set { half = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let size = min(rect.width, rect.height)
        let rc = (1 - OpenO.stroke) * size / 2
        // Clock degrees to SwiftUI's (0 at three o'clock; y down, so increasing runs clockwise).
        var p = Path()
        p.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: rc,
                 startAngle: .degrees(OpenO.theta + half - 90), endAngle: .degrees(OpenO.theta - half + 360 - 90),
                 clockwise: false)
        return p
    }

    /// A point on the centreline at clock angle `a`, from the centre.
    static func point(_ a: Double, size: CGFloat) -> CGSize {
        let rc = (1 - OpenO.stroke) * size / 2
        let t = a * .pi / 180
        return CGSize(width: rc * sin(t), height: -rc * cos(t))
    }
}

extension Color {
    fileprivate static func openORGB(_ hex: UInt32) -> Color {
        Color(red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }
}
