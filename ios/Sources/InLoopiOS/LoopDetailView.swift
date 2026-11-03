import InLoopKit
import SwiftUI

/// The loop page has one name wherever it's opened from (Today, the Loops tab, a link).
typealias LoopView = LoopDetailView

/// One loop, as one scrolling page (ADR-067 phase C), like a Linear issue or a Things project:
/// a colour-field header (the loop's name, how Claude works with you, the next meeting, what
/// Claude is doing now, Start or Join), then Work · Plan · Minutes · Charter under a control that
/// stays at the top while you scroll, and Tell Claude at the bottom. What's shown is the Mac's
/// last snapshot; when the Mac is asleep the page says how old it is.
struct LoopDetailView: View {
    @Environment(AppModel.self) private var model
    let name: String
    /// Just made (New loop): it opens on its charter, and Start is the first meeting. It may not be
    /// in what the Mac has sent yet (through Connect, Today is written at most once a minute).
    var fresh = false
    @State private var segment: LoopSegment = .work
    /// The header's title has scrolled away: the bar shows the loop's name.
    @State private var titleGone = false
    /// The whole pine header has scrolled under the bar: the bar becomes one paper surface with the
    /// segments pinned straight under it.
    @State private var heroGone = false
    @State private var heroHeight: CGFloat = 400
    /// When the page opened: "Not on this Mac" only if the Mac answers without it after this.
    @State private var openedAt: Date?
    /// The segment control is stuck under the bar: it gets an edge.
    @State private var pinned = false
    @State private var opened: WorkPiece?
    @State private var shotOpened = false

    var body: some View {
        ScrollViewReader { proxy in
        ScrollView {
            switch page {
            case let .ready(loop):
                VStack(spacing: 0) {
                // The header isn't lazy, so it always reports where its title is.
                LoopHero(loop: loop, detail: detail, first: firstMeeting(loop)) { segment = $0 }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heroHeight = $0 }
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    LoopFreshness(name: name)
                    // ADR-091: another Mac did the work from its meeting ("done on Sam's Mac").
                    if let card = model.elsewhere(loop) {
                        ElsewhereCard(loop: loop, card: card)
                            .card(padding: 16)
                            .padding(.horizontal, 20).padding(.top, 14)
                    }
                    // Shared loops turned off on the Mac: one quiet line, nothing else of them.
                    if loop.shared?.paused == true {
                        SharedNowLine(line: SharedWords.paused)
                            .padding(.horizontal, 20).padding(.top, 14)
                    }
                    // What New loop or a charter edit couldn't save (track B's words for this loop).
                    if let note = CharterNotes.shared.note[name] {
                        CharterNoteLine(note: note) { CharterNotes.shared.note[name] = nil }
                            .padding(.horizontal, 20).padding(.top, 14)
                    }
                    if !questions.isEmpty {
                        OpenQuestions(items: questions)
                            .padding(.horizontal, 20).padding(.top, 14)
                    }
                    // The loop's moodboard, whichever segment is open: what Claude goes by for the look.
                    if LoopMoodStrip.shows(board: model.state.board(name), serves: model.macServesMoodboards, online: model.reachable) {
                        LoopMoodStrip(loop: loop, look: lookAndFeel) { segment = .charter }
                            .padding(.top, 18)
                            .id("mood")
                    }
                    Color.clear.frame(height: 0).id("segments")
                    Section {
                        content(loop)
                            .padding(.horizontal, 20)
                            .padding(.top, 18)
                            .padding(.bottom, 32)
                            .animation(.easeOut(duration: 0.2), value: segment)
                    } header: {
                        LoopSegmentBar(selection: $segment, counts: counts)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 10)
                            .background(Theme.paper)
                            .overlay(alignment: .bottom) { Divider().overlay(Theme.line).opacity(pinned ? 1 : 0) }
                            .background(GeometryReader { g in
                                Color.clear.preference(key: SegmentsTop.self, value: g.frame(in: .scrollView).minY)
                            })
                    }
                }
                .frame(minHeight: 640, alignment: .top)
                .background(Theme.paper)
                }
            case .arriving:
                LoopArriving(name: name, fresh: fresh)
            case .missing:
                ContentUnavailableView("Not on this Mac", systemImage: "questionmark.folder",
                                       description: Text("That loop isn't in what your Mac sent."))
                    .padding(.top, 80)
            }
        }
        .scrollIndicators(.hidden)
        .onScrollGeometryChange(for: Bool.self) { g in
            g.contentOffset.y + g.contentInsets.top >= heroHeight - 1
        } action: { _, gone in
            if gone != heroGone { withAnimation(.easeOut(duration: 0.15)) { heroGone = gone } }
        }
        .modifier(TopEdgeEffect(hidden: heroGone))
        .task {
            if let s = LoopShot.value("INLOOP_SEGMENT").flatMap(LoopSegment.init(rawValue:)) {
                segment = s
                try? await Task.sleep(for: .milliseconds(900))
                proxy.scrollTo("segments", anchor: .top)
            }
            // Screenshots: INLOOP_SCROLL=mood starts with the moodboard strip at the top.
            if LoopShot.value("INLOOP_SCROLL") == "mood" {
                try? await Task.sleep(for: .milliseconds(900))
                proxy.scrollTo("mood", anchor: .top)
            }
        }
        }
        .onPreferenceChange(HeroTitleBottom.self) { bottom in
            let gone = bottom < 0
            if gone != titleGone { withAnimation(.easeOut(duration: 0.15)) { titleGone = gone } }
        }
        .onPreferenceChange(SegmentsTop.self) { top in pinned = top <= 1 }
        .scrollDismissesKeyboard(.interactively)
        // Like Messages: the composer is the foot of the page, not stacked on the tab bar.
        .toolbar(.hidden, for: .tabBar)
        // Pine above (under the clear bar, and when pulled down), paper below.
        .background {
            VStack(spacing: 0) { LoopHeroField.top.frame(height: 420); Theme.paper }.ignoresSafeArea()
        }
        // Once the header is gone the bar is paper, down to the segments pinned under it, so
        // nothing scrolls through between them. Drawn here rather than as the bar's background:
        // iOS 26's bars don't fill with a colour, and its soft edge left a blurred strip.
        .overlay(alignment: .top) {
            Color.clear.frame(height: 0)
                .background(alignment: .bottom) {
                    Theme.paper.ignoresSafeArea(edges: .top).opacity(heroGone ? 1 : 0)
                        .overlay(alignment: .bottom) { if !pinned { Theme.line.frame(height: 0.5) } }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.state.loop(name) != nil { TellClaudeBar(project: name) }
        }
        .navigationTitle(model.state.loop(name)?.title ?? name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(model.state.loop(name)?.title ?? name)
                    .font(.headline).foregroundStyle(heroGone ? Theme.ink : .white).lineLimit(1)
                    .opacity(titleGone ? 1 : 0)
                    .accessibilityHidden(!titleGone)
            }
            // ios-save (ADR-057): a photo, link or note for this loop's moodboard.
            ToolbarItem(placement: .topBarTrailing) {
                if model.macTakesSaves != false, model.state.loop(name) != nil {
                    SaveMenu(target: .loop(name)) {
                        Image(systemName: "pin")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(heroGone ? Theme.pine : .white)
                    }
                    .tint(heroGone ? Theme.pine : .white)
                    .accessibilityLabel("Save to its moodboard")
                    .accessibilityHint("A photo, link or note for this loop's moodboard")
                    .accessibilityIdentifier("save-to-loop")
                }
            }
        }
        // The header's colour runs up under the bar until it scrolls away (then the paper above).
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbarColorScheme(heroGone ? nil : .dark, for: .navigationBar)
        .refreshable { await model.refreshLoop(name) }
        .environment(\.loopSettingUp, model.state.settingUp(name))
        .onAppear { if openedAt == nil { openedAt = model.now } }
        // Not here yet (just made, and Today hasn't caught up), or here without its detail: ask
        // again every few seconds, for as long as a new loop may take to show.
        .task(id: waitingForMac) {
            guard waitingForMac else { return }
            let end = Date().addingTimeInterval(AppState.madeGrace + 10)
            while waitingForMac, Date() < end, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                guard waitingForMac, model.online else { continue }
                if model.state.loop(name) == nil || !model.state.made.isEmpty { await model.refreshHome() }
                await model.refreshLoop(name)
            }
        }
        .task {
            if fresh { segment = .charter }
            if let loop = model.state.loop(name), firstMeeting(loop) { segment = .charter }
            if NewLoopLaunch.current.showCharter { segment = .charter }
            await model.refreshLoop(name)
        }
        .task(id: detail?.work.count ?? -1) {
            // Screenshots: open a piece once the shelf is here.
            if !shotOpened, let path = LoopShot.value("INLOOP_WORK"), let p = detail?.work.first(where: { $0.path == path }) {
                shotOpened = true
                try? await Task.sleep(for: .milliseconds(600))
                opened = p
            }
        }
        // The moodboard strip: this loop's board, again once the Mac answers and whenever a save
        // is filed (the Save sheet's pin lands seconds later, once Claude or the target files it).
        .task(id: "\(model.reachable)|\(moodFilings)") {
            guard model.reachable, model.macServesMoodboards != false else { return }
            await model.refresh(.board(name))
        }
        .fullScreenCover(item: $opened) { piece in
            WorkViewer(project: name, piece: piece, export: detail?.exports?.first { $0.path == piece.path })
        }
        .environment(\.openWork, OpenWork { opened = $0 })
    }

    private var detail: LoopSnapshot? { model.state.loops[name]?.value }

    /// The charter's Look and feel, in the person's words.
    private var lookAndFeel: String? { detail?.charter?.parts.first { $0.field == "look" }?.text }

    /// Changes when a save is filed anywhere (announced, or on Today's list).
    private var moodFilings: Int { model.saveFilings.count + (model.state.home?.value.moodboardFiled?.count ?? 0) }

    private var page: LoopPage { model.state.loopPage(name, fresh: fresh, openedAt: openedAt ?? model.now) }

    /// Still waiting on the Mac for this loop, or for the detail of one just made.
    private var waitingForMac: Bool {
        if case .arriving = page { return true }
        return model.state.settingUp(name)
    }

    /// A new loop whose first meeting hasn't happened: it sets the loop up.
    private func firstMeeting(_ loop: LoopSummary) -> Bool {
        fresh || (loop.state == .new && loop.lastMeeting == nil)
    }

    private var counts: [LoopSegment: Int] {
        var c: [LoopSegment: Int] = [:]
        if let p = detail?.plan { c[.plan] = p.phases.flatMap(\.tasks).filter { $0.status == "todo" || $0.status == "doing" }.count }
        return c
    }

    @ViewBuilder private func content(_ loop: LoopSummary) -> some View {
        switch segment {
        case .work: LoopWorkSection(name: name, detail: detail)
        case .plan: LoopPlanSection(loop: loop, detail: detail)
        case .minutes: LoopMinutesSection(detail: detail)
        case .charter: LoopCharterSection(name: name, charter: detail?.charter)
        }
    }

    private var questions: [InboxItem] {
        let fromLoop = detail?.questions ?? []
        let fromHome = (model.state.home?.value.inbox ?? []).filter { $0.project == name && $0.kind != "feedback" }
        var seen = Set<String>()
        // Decisions are the next meeting's agenda (the header lists it); only questions can be
        // answered here.
        return (fromLoop + fromHome).filter { $0.kind == "question" && $0.state == "open" && seen.insert($0.id).inserted }
            .filter { q in !model.outbox.contains { $0.questionId == q.id && $0.state != .rejected } }
    }
}

enum LoopSegment: String, CaseIterable, Identifiable {
    case work, plan, minutes, charter
    var id: String { rawValue }
    var title: String {
        switch self {
        case .work: "Work"
        case .plan: "Plan"
        case .minutes: "Minutes"
        case .charter: "Charter"
        }
    }
}

/// iOS 26's soft edge under the bar, off once the bar is a paper surface of its own.
private struct TopEdgeEffect: ViewModifier {
    let hidden: Bool

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.scrollEdgeEffectHidden(hidden, for: .top)
        } else {
            content
        }
    }
}

extension EnvironmentValues {
    /// The loop on this page was just made here and the Mac hasn't sent its detail yet: the
    /// sections say it's being set up, not that they're loading.
    @Entry var loopSettingUp = false
}

/// A loop that isn't here yet: just made (Today hasn't caught up), or the Mac hasn't answered.
/// The header's field with a turning mark and one calm line, not "Not on this Mac".
struct LoopArriving: View {
    @Environment(AppModel.self) private var model
    let name: String
    let fresh: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            OpenOMark(size: 44, look: .working, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
                .accessibilityHidden(true)
            Text(fresh ? "Setting up your loop…" : (model.online ? "Getting this loop…" : "Not here yet"))
                .font(Theme.heading(.title)).foregroundStyle(.white)
                .accessibilityAddTraits(.isHeader)
            Text(line).font(.subheadline).foregroundStyle(.white.opacity(0.8))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 32)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .topTrailing) { LoopHeroField(seed: name) }
        .clipped()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("loop-arriving")
    }

    private var line: String {
        if fresh { return "\(model.macName) is making it. It shows here in a moment." }
        if model.online { return "Asking \(model.macName) for it." }
        return "It isn’t in what \(model.macName) last sent. It shows once your Mac answers."
    }
}

/// Where the header's title ends, in the scroll view: below 0 it has scrolled away.
struct HeroTitleBottom: PreferenceKey {
    static let defaultValue: CGFloat = 1
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// Where the segment control is, in the scroll view: at 0 it's pinned.
struct SegmentsTop: PreferenceKey {
    static let defaultValue: CGFloat = 1
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// Opens a piece of work in the viewer, from anywhere on the loop page.
struct OpenWork {
    var open: (WorkPiece) -> Void = { _ in }
    init(_ open: @escaping (WorkPiece) -> Void = { _ in }) { self.open = open }
    func callAsFunction(_ p: WorkPiece) { open(p) }
}

extension EnvironmentValues {
    @Entry var openWork = OpenWork()
}

/// Work · Plan · Minutes · Charter: a segmented control in the app's own look, pinned under the
/// header while the page scrolls.
struct LoopSegmentBar: View {
    @Binding var selection: LoopSegment
    var counts: [LoopSegment: Int] = [:]
    @Namespace private var ns
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        if type.isAccessibilitySize {
            ScrollView(.horizontal) { bar.fixedSize() }.scrollIndicators(.hidden)
        } else {
            bar
        }
    }

    private var bar: some View {
        HStack(spacing: 2) {
            ForEach(LoopSegment.allCases) { s in
                Button {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { selection = s }
                } label: {
                    HStack(spacing: 5) {
                        Text(s.title).font(.subheadline.weight(selection == s ? .semibold : .medium))
                        if let n = counts[s], n > 0 {
                            Text("\(n)").font(.caption2.weight(.bold).monospacedDigit())
                                .foregroundStyle(Theme.ink3)
                        }
                    }
                    .foregroundStyle(selection == s ? Theme.ink : Theme.ink2)
                    .lineLimit(1).minimumScaleFactor(0.8)
                    .padding(.horizontal, type.isAccessibilitySize ? 14 : 0)
                    .frame(maxWidth: type.isAccessibilitySize ? nil : .infinity, minHeight: 36)
                    .background {
                        if selection == s {
                            Capsule().fill(Color(light: .white, dark: .rgb(0x2b3532)))
                                .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.08), radius: 3, y: 1)
                                .matchedGeometryEffect(id: "seg", in: ns)
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selection == s ? [.isSelected, .isButton] : .isButton)
                .accessibilityIdentifier("segment-\(s.rawValue)")
            }
        }
        .padding(3)
        .background(Color(light: .rgb(0xe9ebe5), dark: .rgb(0x1b2321)), in: .capsule)
    }
}

/// Whether what's on the page is live, and if not, how old it is and why (ADR-074): one honest
/// line that opens "Can't reach your Mac".
struct LoopFreshness: View {
    @Environment(AppModel.self) private var model
    let name: String

    var body: some View {
        if !model.online, let line {
            Group {
                if let advice = model.reach {
                    ReachButton(identifier: "loop-freshness") { row(advice.symbol, line, tappable: true) }
                } else {
                    row("moon.zzz.fill", line, tappable: false)
                        .accessibilityIdentifier("loop-freshness")
                }
            }
            .padding(.horizontal, 20).padding(.top, 14)
        }
    }

    private func row(_ symbol: String, _ text: String, tappable: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).font(.footnote).foregroundStyle(Theme.ink3)
            Text(text).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if tappable { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3) }
        }
        .accessibilityElement(children: .combine)
    }

    private var line: String? {
        let seen = model.state.loops[name]?.receivedAt ?? model.state.home?.receivedAt
        let age = seen.map { "Showing what you saw \(Words.ago($0, now: model.now))." } ?? "Nothing from your Mac yet."
        if let advice = model.reach { return "\(advice.headline). \(age) Notes wait for it." }
        switch model.state.connection {
        case .offline: return "\(model.macName) isn't answering. \(age) Notes wait for it."
        case .connecting: return "Reaching \(model.macName)… \(age)"
        default: return nil
        }
    }
}

/// Words left for this loop by New loop or a charter edit the Mac refused, until dismissed.
struct CharterNoteLine: View {
    let note: String
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle").font(.footnote).foregroundStyle(Theme.amberInk)
            Text(note).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                    .frame(width: 28, height: 28).contentShape(.rect)
            }
            .accessibilityLabel("Dismiss")
        }
        .card(padding: 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("charter-note")
    }
}
