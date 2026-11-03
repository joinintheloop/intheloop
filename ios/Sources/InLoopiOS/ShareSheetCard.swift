import SwiftUI
import UIKit

// MARK: The share-sheet card (ADR-066)

/// Once paired, Today shows one card: how to put In the Loop near the top of the share sheet,
/// in four drawn steps. It goes for good with ×, and never shows once the share
/// extension has handed the app a save (you've found it already). The steps are Apple's own
/// (iPhone User Guide, "Customize sharing options in an iPhone app", iOS 18 and iOS 26), and
/// the same words as the Mac's iPhone guide. Each row opens the guide (ShareGuide.swift) at that
/// step, bigger and one step at a time.
struct ShareSheetCard: View {
    @Environment(AppModel.self) private var model

    /// The step the guide opens at, when a row is tapped.
    @State private var guide: ShareGuide.Start?

    /// Today places it unconditionally; whether it shows is decided here (`showsShareCard`).
    var body: some View {
        if model.showsShareCard {
            card.transition(.opacity.combined(with: .scale(scale: 0.98)))
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 10) {
                    OpenOMark(size: 20).padding(.top, 4)
                    Text(TipsData.Card.shareTitle)
                        .font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        // On the title, not the card: a container's identifier replaces its
                        // rows' own (share-step-N), which the UI tests tap.
                        .accessibilityIdentifier("share-sheet-card")
                    Spacer(minLength: 0)
                    Button { model.dismissShareCard() } label: {
                        Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                            .frame(width: 32, height: 32).contentShape(.rect)
                    }
                    .padding(.top, -6).padding(.trailing, -8)
                    .accessibilityLabel("Dismiss")
                    .accessibilityHint("Hides this card for good")
                }
                Text(TipsData.Card.shareLine)
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // One row per step, a small drawing beside the words, like the Tips app's lists. Each
            // is a button: the guide opens at that step.
            VStack(alignment: .leading, spacing: 10) {
                ForEach(ShareGuide.steps) { step in
                    Button { guide = ShareGuide.Start(id: step.id) } label: {
                        StepRow(step: step)
                    }
                    .buttonStyle(StepRowStyle())
                    .accessibilityLabel("Step \(step.number). \(step.text)")
                    .accessibilityHint("Shows this step bigger, one step at a time")
                    .accessibilityIdentifier("share-step-\(step.number)")
                }
            }
        }
        .card(padding: 18)
        .shareGuide($guide)
        .background { if model.launch.show == .shareCard { ScrollHere() } }
    }
}

/// The screenshot hook (`INLOOP_SHOW=sharecard`): Today's list scrolls so the card is on screen,
/// from inside the card, so Today itself needs nothing for it.
private struct ScrollHere: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { Probe() }
    func updateUIView(_ view: UIView, context: Context) {}

    final class Probe: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                guard let self, let list = sequence(first: self as UIView, next: { $0.superview })
                    .compactMap({ $0 as? UIScrollView }).first else { return }
                let top = self.convert(self.bounds, to: list).minY - list.adjustedContentInset.top - 16
                let most = list.contentSize.height - list.bounds.height + list.adjustedContentInset.bottom
                list.setContentOffset(CGPoint(x: 0, y: max(-list.adjustedContentInset.top, min(top, most))), animated: false)
            }
        }
    }
}

/// One step: its drawing on a soft pine tile, then the number and the words, wrapping in full,
/// and a chevron: it opens.
private struct StepRow: View {
    let step: ShareGuide.Step

    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            // The phone is drawn at half size: 41 × 67.
            ShareStepArt(step: step.art, scale: 0.5)
                .padding(.horizontal, 10).padding(.vertical, 3)
                .background(Theme.pineSoft.opacity(0.55), in: .rect(cornerRadius: 10, style: .continuous))
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(step.number)")
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(Theme.onPine)
                    .frame(width: 20, height: 20)
                    .background(Theme.pine, in: .circle)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                Text(step.text).font(.subheadline).foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.7))
                .accessibilityHidden(true)
        }
        .contentShape(.rect)
    }
}

/// A row gives a little when pressed: a soft pine wash behind it, reaching just past its edges.
private struct StepRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Theme.pineSoft.opacity(configuration.isPressed ? 0.45 : 0))
                    .padding(-5)
            }
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: The drawings

/// A phone drawn in the identity (paper screen, pine and amber), showing one step of the share
/// sheet. Shapes and SF Symbols only: nothing copied from another app's screen.
///
/// Drawn at 82 × 134 times `scale`: every length goes through `u`, so the card's half-size
/// drawing and the guide's big one are both drawn at their real size and stay sharp (scaling a
/// drawn view up afterwards blurs its text and symbols).
struct ShareStepArt: View {
    enum Step { case share, more, add, reorder }
    let step: Step
    var scale: CGFloat = 1

    static let size = CGSize(width: 82, height: 134)

    private func u(_ v: CGFloat) -> CGFloat { v * scale }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: u(18), style: .continuous)
                .fill(Theme.card)
                .overlay(RoundedRectangle(cornerRadius: u(18), style: .continuous).strokeBorder(Theme.ink.opacity(0.22), lineWidth: u(1.5)))
                .shadow(color: .black.opacity(0.08), radius: u(6), y: u(3))
            VStack(spacing: 0) {
                Capsule().fill(Theme.ink.opacity(0.85)).frame(width: u(26), height: u(7)).padding(.top, u(6))
                screen.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .clipShape(RoundedRectangle(cornerRadius: u(16), style: .continuous))
            .padding(u(2))
        }
        .frame(width: u(Self.size.width), height: u(Self.size.height))
        .accessibilityHidden(true)
    }

    @ViewBuilder private var screen: some View {
        switch step {
        case .share: shareScreen
        case .more: sheet { appRow }
        case .add: sheet { editList(adding: true) }
        case .reorder: sheet { editList(adding: false) }
        }
    }

    /// A photo, and the toolbar's Share button ringed in amber.
    private var shareScreen: some View {
        VStack(spacing: u(6)) {
            RoundedRectangle(cornerRadius: u(6), style: .continuous)
                .fill(LinearGradient(colors: [Theme.pineSoft, Theme.pine.opacity(0.55)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .overlay(alignment: .bottomLeading) {
                    Circle().fill(Theme.amber).frame(width: u(12), height: u(12)).padding(u(8))
                }
                .padding(.horizontal, u(6)).padding(.top, u(8))
            HStack {
                Image(systemName: "square.and.arrow.up").font(.system(size: u(11), weight: .semibold)).foregroundStyle(Theme.pine)
                    .frame(width: u(22), height: u(22))
                    .overlay(Circle().strokeBorder(Theme.amber, lineWidth: u(2)))
                Spacer()
                Image(systemName: "heart").font(.system(size: u(9))).foregroundStyle(Theme.ink3)
                Spacer()
                Image(systemName: "trash").font(.system(size: u(9))).foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, u(10)).padding(.bottom, u(8))
        }
    }

    /// The share sheet risen from the bottom over a dimmed page.
    private func sheet<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(spacing: 0) {
            Theme.ink.opacity(0.10).frame(height: u(22))
            VStack(alignment: .leading, spacing: u(5)) {
                Capsule().fill(Theme.ink.opacity(0.18)).frame(width: u(16), height: u(3)).frame(maxWidth: .infinity)
                content()
            }
            .padding(.horizontal, u(6)).padding(.top, u(5))
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Theme.paper)
        }
    }

    /// The row of apps scrolled to its end: More, ringed, with a nudge to swipe.
    private var appRow: some View {
        VStack(alignment: .leading, spacing: u(8)) {
            HStack(spacing: u(4)) {
                ForEach(0..<2, id: \.self) { _ in appTile(Theme.ink.opacity(0.14)) }
                VStack(spacing: u(2)) {
                    Circle().fill(Theme.ink.opacity(0.08)).frame(width: u(15), height: u(15))
                        .overlay(Image(systemName: "ellipsis").font(.system(size: u(7), weight: .bold)).foregroundStyle(Theme.ink2))
                        .overlay(Circle().strokeBorder(Theme.amber, lineWidth: u(2)).padding(u(-3)))
                    Text("More").font(.system(size: u(5.5), weight: .medium)).foregroundStyle(Theme.ink2)
                }
            }
            HStack(spacing: u(3)) {
                Image(systemName: "arrow.left").font(.system(size: u(8), weight: .bold)).foregroundStyle(Theme.pine)
                Capsule().fill(Theme.pine.opacity(0.35)).frame(width: u(22), height: u(2))
            }
            .padding(.leading, u(4))
            ForEach(0..<3, id: \.self) { _ in line(0.12) }
        }
    }

    /// Edit: the list of apps, In the Loop with the green + (adding) or in Favorites with its
    /// reorder handle, moving to the top (reordering).
    private func editList(adding: Bool) -> some View {
        VStack(alignment: .leading, spacing: u(4)) {
            HStack {
                Text(adding ? "Edit" : "Favorites").font(.system(size: u(6), weight: .semibold)).foregroundStyle(Theme.ink2)
                Spacer()
                if !adding {
                    Text("Done").font(.system(size: u(6), weight: .bold)).foregroundStyle(Theme.pine)
                }
            }
            if adding {
                row(leading: AnyView(minus))
                ourRow(leading: AnyView(plus), trailing: nil)
                row(leading: AnyView(plus))
            } else {
                ourRow(leading: AnyView(minus), trailing: AnyView(handle))
                    .overlay(alignment: .trailing) {
                        Image(systemName: "arrow.up").font(.system(size: u(8), weight: .heavy)).foregroundStyle(Theme.amber)
                            .offset(x: u(6), y: u(12))
                    }
                row(leading: AnyView(minus), trailing: AnyView(handle))
                row(leading: AnyView(minus), trailing: AnyView(handle))
            }
        }
    }

    private func ourRow(leading: AnyView, trailing: AnyView?) -> some View {
        HStack(spacing: u(4)) {
            leading
            RoundedRectangle(cornerRadius: u(3), style: .continuous).fill(Theme.card)
                .frame(width: u(12), height: u(12))
                .overlay(OpenOMark(size: u(9)))
                .overlay(RoundedRectangle(cornerRadius: u(3), style: .continuous).strokeBorder(Theme.line, lineWidth: u(0.5)))
            Text("In the Loop").font(.system(size: u(6), weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1).minimumScaleFactor(0.7).fixedSize()
            Spacer(minLength: 0)
            if let trailing { trailing }
        }
        .padding(.horizontal, u(2)).padding(.vertical, u(3))
        .background(Theme.amberSoft, in: .rect(cornerRadius: u(4), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: u(4), style: .continuous).strokeBorder(Theme.amber, lineWidth: u(1)))
    }

    private func row(leading: AnyView, trailing: AnyView? = nil) -> some View {
        HStack(spacing: u(4)) {
            leading
            appTile(Theme.ink.opacity(0.14), size: 12)
            Capsule().fill(Theme.ink.opacity(0.14)).frame(width: u(22), height: u(3))
            Spacer(minLength: 0)
            if let trailing { trailing }
        }
        .padding(.horizontal, u(3)).padding(.vertical, u(3))
    }

    private var plus: some View {
        Circle().fill(Color.green).frame(width: u(8), height: u(8))
            .overlay(Image(systemName: "plus").font(.system(size: u(5), weight: .black)).foregroundStyle(.white))
    }

    private var minus: some View {
        Circle().fill(Theme.red).frame(width: u(8), height: u(8))
            .overlay(Image(systemName: "minus").font(.system(size: u(5), weight: .black)).foregroundStyle(.white))
    }

    private var handle: some View {
        Image(systemName: "line.3.horizontal").font(.system(size: u(6), weight: .semibold)).foregroundStyle(Theme.ink3)
    }

    /// `size` is in drawing units (before `scale`).
    private func appTile(_ color: Color, size: CGFloat = 15) -> some View {
        RoundedRectangle(cornerRadius: u(size * 0.26), style: .continuous).fill(color).frame(width: u(size), height: u(size))
    }

    private func line(_ opacity: Double) -> some View {
        Capsule().fill(Theme.ink.opacity(opacity)).frame(height: u(3)).padding(.trailing, u(14))
    }
}

// MARK: When it shows

extension AppModel {
    static let sharedOnceKey = "inloop.sharedOnce"
    static let shareCardDismissedKey = "inloop.shareCardDismissed"

    /// Paired, the share extension hasn't saved anything yet, and the card wasn't put away.
    /// Fixture runs show it only for its screenshot (`INLOOP_SHOW=sharecard`), and never in
    /// "Try a demo".
    var showsShareCard: Bool {
        if launch.fixtures { return launch.show == .shareCard && !launch.demo && !shareCardDismissed }
        return isPaired && !sharedOnce && !shareCardDismissed
    }

    /// The flags as this phone last kept them (not in fixture runs, which keep nothing).
    func loadShareCardFlags() {
        guard !launch.fixtures else { return }
        sharedOnce = UserDefaults.standard.bool(forKey: Self.sharedOnceKey)
        shareCardDismissed = UserDefaults.standard.bool(forKey: Self.shareCardDismissedKey)
    }

    /// The share extension handed the app a save: the share sheet is set up well enough.
    func noteSharedOnce() {
        guard !sharedOnce else { return }
        withAnimation(.easeOut(duration: 0.25)) { sharedOnce = true }
        if !launch.fixtures { UserDefaults.standard.set(true, forKey: Self.sharedOnceKey) }
    }

    func dismissShareCard() {
        withAnimation(.easeOut(duration: 0.25)) { shareCardDismissed = true }
        if !launch.fixtures { UserDefaults.standard.set(true, forKey: Self.shareCardDismissedKey) }
    }
}
