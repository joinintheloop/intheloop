import SwiftUI

/// "Try a demo" (ADR-052): the whole app on the fixture Mac (`FixtureTransport`, the demo set in
/// ios/Fixtures/demo), reached from the Pair screen. For App Review, who has no Mac to pair with,
/// and for anyone curious before they install the Mac app. It's a second `AppModel` shown in
/// place of the real one, so nothing of the demo is stored and leaving it is just dropping it:
/// the real, unpaired model underneath never changed.
@MainActor @Observable
final class DemoMode {
    private(set) var model: AppModel?

    var isOn: Bool { model != nil }

    func start() {
        guard model == nil else { return }
        let demo = AppModel(launch: .tryDemo)
        model = demo
        Task { await demo.start() }
    }

    func exit() {
        model?.shutDown()
        model = nil
    }
}

/// On the Pair screen, pinned under Scan and Paste: always in view, quiet, so pairing stays the obvious thing to do.
struct TryDemoButton: View {
    @Environment(DemoMode.self) private var demo

    var body: some View {
        Button { demo.start() } label: {
            HStack(spacing: 6) {
                Text("No Mac nearby?").foregroundStyle(Theme.ink2)
                Text("Try a demo").fontWeight(.semibold).foregroundStyle(Theme.pine)
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.pine)
            }
            .font(.footnote)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Try a demo")
        .accessibilityHint("Shows the app with a made-up Mac and loops. Nothing is sent anywhere.")
    }
}

/// Across the top of every screen in the demo: what this is, and the way back to pairing. It's a
/// bar in the layout above the app (App.swift), so it takes its own room under the clock and the
/// Dynamic Island, and the screens start below it; at the biggest text sizes it grows taller.
struct DemoBanner: View {
    @Environment(DemoMode.self) private var demo

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { tag; words; Spacer(minLength: 0); exit }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) { tag; Spacer(minLength: 0); exit }
                words
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.amberSoft.ignoresSafeArea(edges: .top))
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("demo-banner")
    }

    private var tag: some View {
        Text("DEMO")
            .font(.caption2.weight(.heavy)).tracking(0.8)
            .foregroundStyle(Theme.amberInk)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Theme.amber.opacity(0.25), in: .capsule)
            .fixedSize()
    }

    private var words: some View {
        Text("A made-up Mac and loops")
            .font(.footnote).foregroundStyle(Theme.ink2)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var exit: some View {
        Button("Exit demo") { demo.exit() }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.pine)
            .frame(minHeight: 32)
            .fixedSize()
            .accessibilityHint("Goes back to pairing with your Mac")
    }
}
