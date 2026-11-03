import InLoopKit
import SwiftUI

/// The Brain dump sheet (ADR-069): a big box to say or type everything at once, then "Claude is
/// sorting it on your Mac", then the review. Opened on a dump already sent, it goes straight to
/// that dump: sorting, failed or ready.
struct BrainDumpSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let open: BrainDumpOpen
    @State private var phase: Phase
    @State private var problem: String?
    /// Still sorting after the ~90 s the sheet waits for it.
    @State private var slow = false
    /// Goes up on Try again, so the wait for its sorting starts again.
    @State private var round = 0
    @FocusState private var focused: Bool

    enum Phase: Equatable {
        case write, sending
        case dump(String)
    }

    init(open: BrainDumpOpen) {
        self.open = open
        _phase = State(initialValue: open.dump.map(Phase.dump) ?? .write)
    }

    private var outer: OuterLoop { model.outer }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            switch phase {
            case .write, .sending: writing
            case let .dump(id):
                if let d = outer.view?.dump(id), !d.isSorting {
                    if d.isFailed { FailedDump(dump: d) { round += 1 } } else { BrainDumpReview(dumpId: id, done: { dismiss() }) }
                } else {
                    sorting(outer.view?.dump(id))
                }
            }
        }
        .background(BrainDumpBackground())
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.paper)
        .task(id: "\(phase)-\(round)") {
            guard case let .dump(id) = phase else { return }
            slow = false
            if outer.view?.dump(id).map({ !$0.isSorting }) ?? false { return }
            slow = await outer.waitForSort(id, model) == nil && !Task.isCancelled
        }
        .task { await fixtureStart() }
    }

    // MARK: The top bar

    private var topBar: some View {
        HStack(spacing: 10) {
            OpenOMark(size: 20)
            Text("Outer Loop".uppercased())
                .font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
            Spacer()
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.subheadline.weight(.bold)).foregroundStyle(Theme.ink3)
                    .frame(width: 32, height: 32).background(Theme.line.opacity(0.6), in: .circle)
            }
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 6)
    }

    // MARK: Writing

    private var text: Binding<String> {
        Binding(get: { outer.draft }, set: { outer.draft = String($0.prefix(OuterWords.dumpMax)) })
    }

    private var canSend: Bool {
        !outer.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && phase == .write
    }

    private var writing: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Brain dump")
                    .font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("Say or type everything on your mind: across loops, ideas, how you like to work. Claude sorts it.")
                    .font(.body).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                editor
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: "mic.fill")
                        .font(.footnote.weight(.semibold)).foregroundStyle(Theme.pine)
                        .frame(width: 28, height: 28).background(Theme.pineSoft, in: .circle)
                        .accessibilityHidden(true)
                    Text("To talk instead of typing, tap the microphone on the keyboard.")
                        .font(.footnote).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if outer.draft.count > OuterWords.dumpMax - 2000 {
                        Text("\(outer.draft.count.formatted()) of \(OuterWords.dumpMax.formatted())")
                            .font(.caption.monospacedDigit()).foregroundStyle(Theme.amberInk)
                    }
                }
                if let problem { ProblemNote(text: problem) }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 20)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                Button { Task { await send() } } label: {
                    HStack(spacing: 8) {
                        if phase == .sending { ProgressView().tint(Theme.onPine) }
                        Text(phase == .sending ? "Sending to your Mac\u{2026}" : "Sort it")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!canSend)
                .accessibilityIdentifier("braindump-sort")
                Text("Claude sorts it on your Mac into suggestions. Nothing is saved until you press Keep.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 12)
            .background(Theme.paper.ignoresSafeArea())
        }
    }

    private var editor: some View {
        ZStack(alignment: .topLeading) {
            if outer.draft.isEmpty {
                Text("The bakery site needs Saturday hours, I want to learn watercolor, I hate long emails, I love sage green and old botanical prints\u{2026}")
                    .font(.body).foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 5).padding(.vertical, 8)
                    .accessibilityHidden(true)
            }
            TextEditor(text: text)
                .font(.body).foregroundStyle(Theme.ink)
                .scrollContentBackground(.hidden)
                .focused($focused)
                .frame(minHeight: 230)
                .accessibilityLabel("Brain dump")
                .accessibilityIdentifier("braindump-text")
        }
        .padding(12)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
            .strokeBorder(focused ? Theme.pine.opacity(0.7) : Theme.line, lineWidth: focused ? 1.5 : 1))
        .shadow(color: .black.opacity(0.04), radius: 10, y: 4)
        .animation(.easeOut(duration: 0.15), value: focused)
    }

    private func send() async {
        guard canSend else { return }
        problem = nil
        focused = false
        phase = .sending
        switch await outer.send(outer.draft, model) {
        case let .success(id):
            withAnimation(.spring(duration: 0.4)) { phase = .dump(id) }
        case let .failure(.refused(why)):
            problem = why
            phase = .write
        case .failure(.notDelivered):
            problem = "Your Mac didn\u{2019}t get it. Your words are still here: try again when it\u{2019}s awake."
            phase = .write
        }
    }

    // MARK: Sorting

    private func sorting(_ d: PhoneOuterDump?) -> some View {
        ScrollView {
            VStack(spacing: 22) {
                OpenOMark(size: 92, look: .working, period: 3)
                    .padding(.top, 48)
                VStack(spacing: 10) {
                    Text("Claude is sorting it on your Mac\u{2026}")
                        .font(Theme.heading(.title)).foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(slow
                         ? "It\u{2019}s taking longer than usual. You can close this: it waits for you in You, under Outer Loop."
                         : "Into About you, what to remember, moodboards and your loops. It takes a few seconds; you can close this and come back.")
                        .font(.body).foregroundStyle(Theme.ink2)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let d, !d.excerpt.isEmpty { SaidQuote(text: d.excerpt) }
            }
            .padding(.horizontal, 28).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .accessibilityElement(children: .contain)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button("Close for now") { dismiss() }
                .buttonStyle(QuietButtonStyle())
                .padding(.horizontal, 20).padding(.vertical, 12)
        }
    }

    // MARK: Fixture runs (screenshots)

    private func fixtureStart() async {
        guard model.launch.fixtures, open.dump == nil else { return }
        switch model.launch.show {
        case .brainDumpText:
            outer.draft = FixtureTransport.outerDemoText
        case .brainDumpSorting, .brainDumpReview:
            outer.draft = FixtureTransport.outerDemoText
            try? await Task.sleep(for: .milliseconds(400))
            await send()
        default: break
        }
    }
}

/// What was said, quoted back: the start of it, in the display face.
struct SaidQuote: View {
    let text: String
    var lines = 4
    var label = "You said"

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(Theme.amber).frame(width: 3)
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                Text("\u{201C}\(text)\(text.count >= 160 ? "\u{2026}" : "")\u{201D}")
                    .font(Theme.serif(.body)).foregroundStyle(Theme.ink2)
                    .lineLimit(lines)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(Theme.card.opacity(0.7), in: .rect(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// A line about something that didn't happen, in the person's terms.
struct ProblemNote: View {
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.amberInk)
            Text(text).font(.footnote).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Theme.amberSoft, in: .rect(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// A dump Claude couldn't sort: why, that the words are kept, and Try again.
private struct FailedDump: View {
    @Environment(AppModel.self) private var model
    let dump: PhoneOuterDump
    let retried: () -> Void
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                OpenOMark(size: 44).padding(.top, 24)
                Text("Claude couldn\u{2019}t sort this yet")
                    .font(Theme.heading(.title)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("\(dump.error ?? "Something stopped it.") What you said is kept, word for word, on your Mac.")
                    .font(.body).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                SaidQuote(text: dump.excerpt)
                if let problem { ProblemNote(text: problem) }
            }
            .padding(.horizontal, 20)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    Task {
                        busy = true
                        problem = await model.outer.retry(dump.id, model)
                        busy = false
                        if problem == nil { retried() }
                    }
                } label: { Text(busy ? "Asking your Mac\u{2026}" : "Try again") }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy)
                Text("Claude sorts it again on your Mac.").font(.footnote).foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
        }
    }
}

/// The sheet's paper: a soft sage light from the top corner, and the Open O drawn large and
/// faint behind it. A place, not a blank page; the same field in light and dark.
struct BrainDumpBackground: View {
    var body: some View {
        GeometryReader { geo in
            let d = min(geo.size.width * 0.9, 380)
            ZStack(alignment: .topTrailing) {
                Theme.paper
                RadialGradient(colors: [Theme.pineSoft.opacity(0.9), Theme.pineSoft.opacity(0)],
                               center: UnitPoint(x: 0.9, y: 0), startRadius: 10, endRadius: 460)
                    .frame(height: 520)
                OpenOArc(half: OpenO.half(clear: OpenO.clear))
                    .stroke(Theme.pine.opacity(0.07), style: StrokeStyle(lineWidth: OpenO.stroke * d, lineCap: .round))
                    .frame(width: d, height: d)
                    .offset(x: d * 0.38, y: -d * 0.3)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}
