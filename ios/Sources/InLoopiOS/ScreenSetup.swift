import AppIntents
import InLoopKit
import SwiftUI

/// You › Show Claude your screen (ADR-081), and the same card from the meeting's ⋯ menu: how to
/// make one press send a screenshot into the meeting, and picture in picture so the meeting
/// stays in a small window while you're in the app you're showing. Set up once; nothing here is
/// needed for a first meeting.
struct ScreenSetupView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    /// In the meeting's sheet: a Done button, and the call's own dark look.
    var inMeeting = false
    var done: () -> Void = {}

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    ScreenSetupArt().frame(height: 120).frame(maxWidth: .infinity)
                    Text(ScreenWords.title)
                        .font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("In a meeting, press once and Claude sees what\u{2019}s on your screen right then: one screenshot, on the stage for both of you. Claude can talk about it and point at it.")
                        .font(.subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    Label { Text(ScreenWords.onlyWhenSent) } icon: { GlyphView(glyph: .privacy, size: 14, tint: Theme.pine) }
                        .font(.footnote.weight(.medium)).foregroundStyle(Theme.pine)
                        .accessibilityIdentifier("screen-promise")
                }
                .padding(.vertical, 6)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 4, trailing: 4))
            }
            Section {
                Step(n: 1, title: "Make the Shortcut",
                     text: "In Shortcuts, tap +, add Take Screenshot, then add In the Loop\u{2019}s Show Claude my screen. Name it \u{201C}Show Claude\u{201D}.")
                    .youRow()
                Button { openURL(URL(string: "shortcuts://create-shortcut")!) } label: {
                    Label("Open Shortcuts", systemImage: "square.on.square")
                }
                .youRow()
                .accessibilityIdentifier("screen-open-shortcuts")
                // Apple's own button: In the Loop's actions in Shortcuts.
                ShortcutsLink().shortcutsLinkStyle(.automaticOutline)
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("screen-shortcuts-link")
            } header: { YouSectionHeader("Once") }
            Section {
                Step(n: 2, title: "The Action button",
                     text: "Settings \u{203A} Action Button \u{203A} Shortcut \u{203A} Show Claude. (iPhone 15 Pro and later.)")
                    .youRow()
                Step(n: 2, title: "Or Back Tap",
                     text: "Settings \u{203A} Accessibility \u{203A} Touch \u{203A} Back Tap \u{203A} Double Tap \u{203A} Show Claude. Two taps on the back of your iPhone.")
                    .youRow()
            } header: { YouSectionHeader("Then put it on a button") } footer: {
                Text("Both work from any app, without covering what you\u{2019}re showing.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
            Section {
                Step(n: nil, title: "From any screenshot",
                     text: "Take one as usual, tap its thumbnail, then Share \u{203A} In the Loop \u{203A} Show Claude. During a meeting it goes to the stage.")
                    .youRow()
            } header: { YouSectionHeader("No setup") }
            Section {
                Step(n: nil, title: "Share your screen",
                     text: "For testing an app with Claude: in a meeting, \u{22EF} \u{203A} Share your screen. \(LiveScreen.Words.sees) \(LiveScreen.Words.everything)")
                    .youRow()
                    .accessibilityIdentifier("screen-live-row")
            } header: { YouSectionHeader("Live, while you test") }
            Section {
                PiPRow().youRow()
            } header: { YouSectionHeader("While you show it") }
        }
        .youList()
        .navigationTitle(inMeeting ? "" : "Your screen")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if inMeeting { ToolbarItem(placement: .confirmationAction) { Button("Done", action: done) } }
        }
    }

    private struct Step: View {
        let n: Int?
        let title: String
        let text: String

        var body: some View {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                if let n {
                    Text("\(n)").font(.subheadline.weight(.bold).monospacedDigit()).foregroundStyle(Theme.onPine)
                        .frame(width: 24, height: 24).background(Theme.pine, in: .circle)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 6 }
                } else {
                    GlyphView(glyph: .screen, size: 22).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 5 }
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text(text).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
        }
    }
}

/// You › Picture in picture: leaving the app mid-meeting keeps it in a small window, or pauses
/// it (`CallLeave`). On by default.
struct PiPRow: View {
    @Environment(AppModel.self) private var model
    @State private var on = CallLeave.enabled()

    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { v in
            on = v
            UserDefaults.standard.set(v, forKey: CallLeave.settingKey)
            model.pip.settingChanged()
        })) {
            HStack(spacing: 14) {
                GlyphTile(.pip)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Picture in picture").font(.body).foregroundStyle(Theme.ink)
                    Text(on ? "Leave the app and the meeting stays in a small window. \(ScreenWords.onlyWhenSent)"
                            : "Leave the app and the meeting pauses until you come back.")
                        .font(.subheadline).foregroundStyle(Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .tint(Theme.pine)
        .accessibilityIdentifier("you-pip")
    }
}

/// A phone with Claude's loop round part of its screen, and the call's small window over it.
private struct ScreenSetupArt: View {
    var body: some View {
        Canvas { ctx, box in
            let h = box.height, w = h * 0.52
            let phone = CGRect(x: box.width / 2 - w / 2, y: 2, width: w, height: h - 4)
            ctx.fill(Path(roundedRect: phone, cornerRadius: w * 0.16), with: .color(Theme.card))
            ctx.stroke(Path(roundedRect: phone, cornerRadius: w * 0.16), with: .color(Theme.pine), lineWidth: 2.2)
            for i in 0..<4 {
                let y = phone.minY + h * 0.2 + CGFloat(i) * h * 0.14
                ctx.fill(Path(roundedRect: CGRect(x: phone.minX + w * 0.16, y: y, width: w * (i == 2 ? 0.68 : 0.5), height: h * 0.05), cornerRadius: 3),
                         with: .color(Theme.line))
            }
            let target = CGRect(x: phone.minX + w * 0.08, y: phone.minY + h * 0.46, width: w * 0.84, height: h * 0.13)
            ctx.stroke(Path(roundedRect: target, cornerRadius: 8), with: .color(Theme.amber), lineWidth: 2.4)
            let pip = CGRect(x: phone.maxX - w * 0.2, y: phone.minY + h * 0.06, width: w * 0.5, height: w * 0.62)
            ctx.fill(Path(roundedRect: pip, cornerRadius: 8), with: .color(Theme.call))
            let orb = pip.width * 0.34
            ctx.fill(Path(ellipseIn: CGRect(x: pip.midX - orb / 2, y: pip.midY - orb / 2 - 4, width: orb, height: orb)), with: .color(Theme.callPine))
        }
        .accessibilityHidden(true)
    }
}
