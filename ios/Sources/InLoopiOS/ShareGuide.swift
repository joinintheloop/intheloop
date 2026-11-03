import SwiftUI

// MARK: The share-sheet guide

/// How to put In the Loop near the top of the share sheet, one step at a time: the drawing big,
/// the step's words under it, page dots, a swipe between steps, and Back and Next for anyone who
/// doesn't swipe. Today's share-sheet card opens it at the row you tap; an empty Moodboard tab's
/// hint opens it at the start. Both use these steps and drawings, so they can't drift apart.
enum ShareGuide {
    struct Step: Identifiable {
        let id: Int
        let text: String
        let art: ShareStepArt.Step
        var number: Int { id + 1 }
    }

    /// Apple's own steps (iPhone User Guide, "Customize sharing options in an iPhone app", iOS 18
    /// and iOS 26), in the same words as the Mac's iPhone guide.
    static let steps: [Step] = [
        Step(id: 0, text: "Tap Share in Safari or Photos.", art: .share),
        Step(id: 1, text: "Swipe the row of apps to the end and tap More.", art: .more),
        Step(id: 2, text: "Tap Edit, then the green + beside In the Loop.", art: .add),
        Step(id: 3, text: "Drag it to the top of Favorites, then tap Done.", art: .reorder),
    ]

    /// Where the guide opens (a step's `id`), for `.sheet(item:)`.
    struct Start: Identifiable {
        let id: Int
    }
}

extension View {
    /// Presents the share-sheet guide while `start` is set, at that step.
    func shareGuide(_ start: Binding<ShareGuide.Start?>) -> some View {
        sheet(item: start) { s in ShareGuideSheet(start: s.id) }
    }
}

/// The guide as a sheet: a quiet header with Close, the steps as pages, then dots and buttons.
struct ShareGuideSheet: View {
    @State private var page: Int
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(start: Int) {
        _page = State(initialValue: min(max(start, 0), ShareGuide.steps.count - 1))
    }

    private var steps: [ShareGuide.Step] { ShareGuide.steps }
    private var isLast: Bool { page == steps.count - 1 }

    var body: some View {
        VStack(spacing: 0) {
            header
            TabView(selection: $page) {
                ForEach(steps) { step in
                    ShareGuidePage(step: step, count: steps.count).tag(step.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            footer
        }
        .background(Theme.paper.ignoresSafeArea())
        .presentationDetents([.large])
        .presentationDragIndicator(.hidden)
        .presentationCornerRadius(28)
    }

    private var header: some View {
        HStack(spacing: 10) {
            OpenOMark(size: 18)
            Text("Your share sheet")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink2)
                .accessibilityAddTraits(.isHeader)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            Spacer(minLength: 0)
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.footnote.weight(.bold)).foregroundStyle(Theme.ink2)
                    .frame(width: 32, height: 32)
                    .background(Theme.ink.opacity(0.07), in: .circle)
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            // The step's words take the room at the largest sizes; the header stays a header
            // (VoiceOver and the Large Content Viewer still read it in full).
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.trailing, -6)
            .accessibilityLabel("Close")
            .accessibilityIdentifier("share-guide-close")
        }
        .padding(.leading, 20).padding(.trailing, 14).padding(.top, 10)
    }

    private var footer: some View {
        VStack(spacing: 18) {
            PageDots(count: steps.count, page: $page, go: go)
            HStack(spacing: 12) {
                if page > 0 {
                    Button("Back") { go(page - 1) }
                        .buttonStyle(QuietButtonStyle())
                        .accessibilityIdentifier("share-guide-back")
                        .transition(.opacity)
                }
                Button(isLast ? "Done" : "Next") {
                    if isLast { dismiss() } else { go(page + 1) }
                }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier(isLast ? "share-guide-done" : "share-guide-next")
            }
        }
        .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12)
    }

    /// Moves to a step: a slide, or straight there with Reduce Motion.
    private func go(_ to: Int) {
        let to = min(max(to, 0), steps.count - 1)
        guard to != page else { return }
        if reduceMotion {
            page = to
        } else {
            withAnimation(.easeInOut(duration: 0.3)) { page = to }
        }
    }
}

/// One step: its drawing big on the soft pine tile, then the number and the words.
private struct ShareGuidePage: View {
    let step: ShareGuide.Step
    let count: Int
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Room kept under the drawing for the step's words: more when the text is big. If the words
    /// still need more, the page scrolls.
    private var wordsRoom: CGFloat { typeSize.isAccessibilitySize ? 300 : 170 }
    private let tilePadding: CGFloat = 24

    var body: some View {
        GeometryReader { geo in
            let scale = artScale(in: geo.size)
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    ShareStepArt(step: step.art, scale: scale)
                        .padding(.vertical, tilePadding)
                        .frame(maxWidth: .infinity)
                        .background(Theme.pineSoft.opacity(0.55), in: .rect(cornerRadius: 28, style: .continuous))
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(spacing: 10) {
                            // A badge: a fixed circle, so its digit is capped to fit it.
                            Text("\(step.number)")
                                .font(.subheadline.weight(.bold).monospacedDigit())
                                .dynamicTypeSize(...DynamicTypeSize.xLarge)
                                .foregroundStyle(Theme.onPine)
                                .frame(width: 28, height: 28)
                                .background(Theme.pine, in: .circle)
                            Text("Step \(step.number) of \(count)".uppercased())
                                .font(.caption.weight(.semibold)).tracking(0.8)
                                .foregroundStyle(Theme.ink3)
                        }
                        Text(step.text)
                            .font(Theme.heading(.title2))
                            .foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 4)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Step \(step.number) of \(count). \(step.text)")
                    .accessibilityIdentifier("share-guide-step-\(step.number)")
                }
                .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    /// As big as the page allows: the tile's width, and the height left after the words.
    private func artScale(in size: CGSize) -> CGFloat {
        let art = ShareStepArt.size
        let byWidth = (size.width - 40 - 2 * tilePadding) / art.width
        let byHeight = (size.height - wordsRoom - 2 * tilePadding - 20) / art.height
        return min(max(min(byWidth, byHeight), 1.2), 3.4)
    }
}

/// The page dots: the current step a longer pine capsule. One VoiceOver element, adjustable.
private struct PageDots: View {
    let count: Int
    @Binding var page: Int
    let go: (Int) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<count, id: \.self) { i in
                Capsule()
                    .fill(i == page ? Theme.pine : Theme.ink.opacity(0.18))
                    .frame(width: i == page ? 22 : 8, height: 8)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: page)
        .accessibilityElement()
        .accessibilityLabel("Step")
        .accessibilityValue("\(page + 1) of \(count)")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: go(page + 1)
            case .decrement: go(page - 1)
            @unknown default: break
            }
        }
        .accessibilityIdentifier("share-guide-dots")
    }
}
