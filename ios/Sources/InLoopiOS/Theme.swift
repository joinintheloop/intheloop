import CoreText
import SwiftUI

/// The Mac app's palette (styles.css tokens): pine and amber on warm paper, the call in dark.
enum Theme {
    static let pine = Color(light: .rgb(0x2f6f62), dark: .rgb(0x67b8a4))
    static let pineSoft = Color(light: .rgb(0xcfe0da), dark: .rgb(0x23403a))
    static let amber = Color(light: .rgb(0xe0a422), dark: .rgb(0xe8b03a))
    static let amberSoft = Color(light: .rgb(0xfbefd2), dark: .rgb(0x3a3020))
    static let amberInk = Color(light: .rgb(0x7a4f07), dark: .rgb(0xf0c869))
    /// Text on a pine button: white on the deep light-mode pine, near-black on the bright dark one.
    static let onPine = Color(light: .white, dark: .rgb(0x0f1d19))
    static let red = Color(light: .rgb(0xc4483c), dark: .rgb(0xe07a6f))
    static let paper = Color(light: .rgb(0xf6f5f0), dark: .rgb(0x111715))
    static let card = Color(light: .white, dark: .rgb(0x1b2321))
    static let line = Color(light: .rgb(0xe3e7e1), dark: .rgb(0x2b3532))
    static let ink = Color(light: .rgb(0x17201d), dark: .rgb(0xeef2ee))
    static let ink2 = Color(light: .rgb(0x4a5752), dark: .rgb(0xb5c0bb))
    /// Quiet text: 4.8:1 on the paper (WCAG AA for small text; 0x6b7772 was 4.3).
    static let ink3 = Color(light: .rgb(0x636f6a), dark: .rgb(0x8d9a94))

    // The field: Claude's deep sage, the one big colour on a screen (Today's hero), as on the
    // Mac (styles.css --field*). The same in light and dark; paper type on it, and the amber dot
    // is the only warm thing.
    static let fieldDeep = Color.rgb(0x13302a)
    static let field = Color.rgb(0x1d4a41)
    static let fieldLit = Color.rgb(0x2f6f62)
    static let onField = Color.rgb(0xf3f7f4)
    /// AA on the field's lightest corner.
    static let onField2 = Color.rgb(0xf3f7f4).opacity(0.86)
    static let fieldLine = Color.rgb(0xf3f7f4).opacity(0.22)

    // The meeting: always dark, like a call.
    static let call = Color.rgb(0x141b19)
    static let callSurface = Color.rgb(0x1f2926)
    static let callRaised = Color.rgb(0x2a3632)
    static let callLine = Color.rgb(0x34423d)
    static let callInk = Color.rgb(0xeef2ee)
    static let callInk2 = Color.rgb(0xa7b3ad)
    static let callPine = Color.rgb(0x67b8a4)
    /// "You cut in": the Mac's amber ink, so a cut reads the same on both (ADR-079).
    static let callAmberInk = Color.rgb(0xf2cf7f)
    /// Leave: the call red every phone uses for hanging up, the same in light and dark.
    static let hangUp = Color.rgb(0xdf3b30)

    /// Titles and headings: Figtree SemiBold, the wordmark's face (ADR-077), as on the Mac and in
    /// the work Claude makes. Everything else is SF. SF Semibold if the font didn't load.
    static func heading(_ style: Font.TextStyle) -> Font {
        guard let name = figtree else { return .system(style).weight(.semibold) }
        return .custom(name, size: size(style), relativeTo: style)
    }

    /// The Figtree cut's name, once it's registered; nil if it didn't load.
    static var headingName: String? { figtree }

    /// Claude's own words and quoted words (a spoken question, a caption, a pinned quote, its
    /// reading of a board): Fraunces, the reading voice (ADR-060, ADR-077). New York if the font
    /// didn't load. Titles use `heading`.
    static func serif(_ style: Font.TextStyle) -> Font {
        guard let name = fraunces else { return .system(style, design: .serif) }
        return .custom(name, size: size(style), relativeTo: style)
    }

    private static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: 34
        case .title: 28
        case .title2: 22
        case .title3: 20
        default: 17
        }
    }

    /// Fraunces for Claude's words: a static cut of the variable font (wght 450, opsz 30, SOFT
    /// 100, WONK 0), subset to Latin, OFL. Figtree for titles: a static SemiBold (wght 600) cut,
    /// subset to Latin, OFL (brand/tools/fonts.py makes both). Each is a data asset registered on
    /// first use, so the project needs no font entry; CoreText registers fonts from a file, so it
    /// goes through Caches.
    private static let fraunces: String? = register(asset: "Fraunces", file: "Fraunces-Regular")
    private static let figtree: String? = register(asset: "Figtree", file: "Figtree-SemiBold")

    private static func register(asset: String, file: String) -> String? {
        guard let data = NSDataAsset(name: asset)?.data else { return nil }
        let url = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appending(path: "\(file).ttf")
        guard (try? data.write(to: url, options: .atomic)) != nil else { return nil }
        var error: Unmanaged<CFError>?
        guard CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) else { return nil }
        return file
    }
}

extension Color {
    init(light: Color, dark: Color) {
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(dark) : UIColor(light) })
    }

    static func rgb(_ hex: UInt32) -> Color {
        Color(red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }
}

/// A section's small capitals label ("NEXT MEETING"), with an optional count at the end.
struct SectionLabel: View {
    let text: String
    var count: Int? = nil
    var color: Color = Theme.ink3

    var body: some View {
        HStack(spacing: 6) {
            Text(text.uppercased())
                .font(.caption.weight(.semibold))
                .tracking(0.8)
                .foregroundStyle(color)
            Spacer(minLength: 0)
            if let count, count > 0 {
                Text("\(count)")
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(Theme.amberInk)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(Theme.amberSoft, in: .capsule)
                    .accessibilityLabel("\(count) need you")
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A white (or dark) card on the paper.
struct CardBackground: ViewModifier {
    var padding: CGFloat = 16
    func body(content: Content) -> some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
    }
}

extension View {
    func card(padding: CGFloat = 16) -> some View { modifier(CardBackground(padding: padding)) }
}

/// The main button of a screen: pine, full width, big enough for a thumb.
struct PrimaryButtonStyle: ButtonStyle {
    var tint: Color = Theme.pine
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(enabled ? Theme.onPine : Theme.ink3)
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 16)
            // Disabled is a solid quiet fill, not a see-through one: text behind never shows.
            .background(enabled ? tint.opacity(configuration.isPressed ? 0.8 : 1) : Theme.line, in: .rect(cornerRadius: 14, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// The second button beside a primary one: quiet, outlined.
struct QuietButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 14)
            .background(Theme.paper.opacity(configuration.isPressed ? 0.6 : 1), in: .rect(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
    }
}

/// The clay orb: Claude's presence. It breathes slowly; a soft ring pulses while it speaks.
/// Still when Reduce Motion is on.
struct Orb: View {
    var size: CGFloat = 28
    var presence: PresenceLook = .idle
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathe = false

    enum PresenceLook { case idle, listening, thinking, speaking }

    var body: some View {
        ZStack {
            if presence == .speaking, !reduceMotion {
                Circle()
                    .stroke(Theme.callPine.opacity(breathe ? 0 : 0.45), lineWidth: 2)
                    .scaleEffect(breathe ? 1.45 : 1.0)
            }
            Circle()
                .fill(RadialGradient(colors: [.rgb(0xb7d9c5), .rgb(0x80b49a), .rgb(0x3f7563)],
                                     center: UnitPoint(x: 0.32, y: 0.25), startRadius: 0, endRadius: size * 0.75))
                .overlay(Circle().fill(.white.opacity(presence == .thinking ? 0.18 : 0)))
                .shadow(color: .black.opacity(0.22), radius: size * 0.12, y: size * 0.08)
                .scaleEffect(reduceMotion ? 1 : (breathe ? 1.035 : 0.975))
        }
        .frame(width: size, height: size)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: presence == .speaking ? 1.1 : 2.2).repeatForever(autoreverses: true)) { breathe = true }
        }
        .accessibilityHidden(true)
    }
}

extension Orb.PresenceLook {
    init(_ p: String) {
        switch p {
        case "speaking": self = .speaking
        case "listening": self = .listening
        case "thinking": self = .thinking
        default: self = .idle
        }
    }
}

/// A small colored mark for a loop's state, like Linear's status dots.
struct StatusMark: View {
    let color: Color
    var body: some View {
        RoundedRectangle(cornerRadius: 2, style: .continuous)
            .fill(color)
            .frame(width: 4)
            .accessibilityHidden(true)
    }
}
