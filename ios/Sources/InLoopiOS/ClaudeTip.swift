import InLoopKit
import SwiftUI

private let log = PhoneLogger(.ui)

/// Tips, as Claude telling you (ADR-092): Claude's mark, the Open O with its amber dot, in a
/// speech bubble that points at the thing it's about (an iOS popover, so it sits beside it and
/// never over it). One line in Claude's words, then Show me where there's something to show,
/// Got it, and a quiet "No more tips". The rules are InLoopKit's `TipStore`; the words are
/// `TipsData`.
///
/// What's counted (shown, dismissed, Show me, No more tips) stays on this iPhone, in the store,
/// and each one goes to the phone's log ("tip shown loop-picture"), which reaches only the
/// person's own Mac (ADR-086). Tips aren't synced with the Mac: nothing in the protocol changes.
@MainActor @Observable
final class TipCenter {
    static let shared = TipCenter()
    static let key = "inloop.tips"

    private(set) var store: TipStore
    /// The one tip on screen.
    private(set) var showing: TipID?
    /// Moments that happened this session (talking while muted).
    private(set) var fired: Set<TipID> = []
    /// Fixture runs: a fresh store that isn't saved, and tips only when asked for.
    private let ephemeral: Bool
    private let only: TipID?

    init(launch: Launch = .current, defaults: UserDefaults = .standard) {
        ephemeral = launch.fixtures
        if launch.fixtures {
            var s = TipStore()
            s.off = launch.tips == nil
            store = s
            only = launch.tips.flatMap(TipID.init(rawValue:))
            if let only { fired = [only] }
        } else {
            store = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(TipStore.self, from: $0) } ?? TipStore()
            only = nil
        }
    }

    /// You › Tips.
    var on: Bool {
        get { !store.off }
        set {
            store.off = !newValue
            save()
        }
    }

    /// Whether `id` may show now (and nothing else is showing).
    func can(_ id: TipID) -> Bool {
        guard let def = TipsData.all[id], showing == nil || showing == id else { return false }
        if let only, only != id { return false }
        return store.canShow(def.rule, fired: fired.contains(id), now: Date())
    }

    /// Takes the one slot for `id` and counts the show. False if it can't show.
    func claim(_ id: TipID) -> Bool {
        if showing == id { return true }
        guard showing == nil, can(id), let def = TipsData.all[id] else { return false }
        showing = id
        store.shown(def.rule, now: Date())
        log.info("tip shown \(id.rawValue)")
        save()
        return true
    }

    /// The person answered: Got it (or tapped outside), Show me, or No more tips.
    func answered(_ id: TipID, _ how: TipEvent) {
        guard let def = TipsData.all[id] else { return }
        switch how {
        case .dismissed: store.dismissed(id.rawValue)
        case .showMe: store.showedMe(def.rule)
        case .noMore: store.noMore(id.rawValue)
        case .shown: break
        }
        log.info("tip \(how.rawValue) \(id.rawValue)")
        fired.remove(id)
        release(id)
        save()
    }

    /// It went away unanswered (the screen changed, or what it was about did).
    func release(_ id: TipID) {
        if showing == id { showing = nil }
    }

    /// A tip's moment happened (talking while muted): it may show now.
    func fire(_ id: TipID) {
        fired.insert(id)
    }

    private func save() {
        guard !ephemeral, let data = try? JSONEncoder().encode(store) else { return }
        UserDefaults.standard.set(data, forKey: Self.key)
    }
}

extension View {
    /// Claude's tip `id` beside this view, while `when` holds (ADR-092). `show` is Show me.
    func claudeTip(_ id: TipID, when: Bool = true, arrow: Edge = .top, dark: Bool = false,
                   show: (() -> Void)? = nil) -> some View {
        modifier(ClaudeTipModifier(id: id, when: when, arrow: arrow, dark: dark, show: show))
    }
}

private struct ClaudeTipModifier: ViewModifier {
    let id: TipID
    let when: Bool
    let arrow: Edge
    let dark: Bool
    let show: (() -> Void)?
    @State private var presented = false
    @State private var answer: TipEvent?

    func body(content: Content) -> some View {
        let center = TipCenter.shared
        let eligible = when && center.can(id)
        content
            .popover(isPresented: $presented, attachmentAnchor: .rect(.bounds), arrowEdge: arrow) {
                if let def = TipsData.all[id] {
                    ClaudeTipBubble(def: def, canShow: show != nil, dark: dark) { how in
                        answer = how
                        presented = false
                    }
                    .presentationCompactAdaptation(.popover)
                    .presentationBackground(dark ? Theme.callRaised : Theme.card)
                }
            }
            // A moment after the screen settles, so it arrives rather than flashes.
            .task(id: eligible) {
                guard eligible else { return }
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled, center.claim(id) else { return }
                presented = true
            }
            .onChange(of: presented) { _, now in
                guard !now else { return }
                // Tapping outside is Got it; `.shown` here means it went unanswered.
                let how = answer ?? .dismissed
                answer = nil
                if how == .shown { return center.release(id) }
                center.answered(id, how)
                if how == .showMe, let show {
                    // After the bubble has gone, so a sheet can come up.
                    Task {
                        try? await Task.sleep(for: .milliseconds(350))
                        show()
                    }
                }
            }
            // What it was about went away (you unmuted): it goes, unanswered.
            .onChange(of: when) { _, now in
                guard !now, presented else { return }
                center.release(id)
                answer = .shown
                presented = false
            }
            .onDisappear {
                center.release(id)
                presented = false
            }
    }
}

/// The bubble's inside: Claude's mark, the line, and the answers.
struct ClaudeTipBubble: View {
    let def: TipDef
    let canShow: Bool
    var dark = false
    let answer: (TipEvent) -> Void
    @State private var bye = false
    @ScaledMetric(relativeTo: .body) private var width: CGFloat = 290

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            // "Tap me" works where there's something to show (the mic: unmute).
            if canShow {
                Button { answer(.showMe) } label: { ClaudeMark(size: 36, dark: dark) }
                    .buttonStyle(.plain)
                    .accessibilityHidden(true)
            } else {
                ClaudeMark(size: 36, dark: dark)
            }
            VStack(alignment: .leading, spacing: 10) {
                Text(bye ? TipsData.bye : def.line)
                    .font(Theme.heading(.callout))
                    .foregroundStyle(dark ? Theme.callInk : Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("claude-tip-line")
                if !bye {
                    // One row when it fits; at larger text, "No more tips" goes under.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 18) {
                            answers
                            Spacer(minLength: 0)
                            noMore
                        }
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 18) { answers }
                            noMore
                        }
                    }
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(16)
        .frame(width: width)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("claude-tip")
        .accessibilityLabel("A tip from Claude")
    }

    @ViewBuilder private var answers: some View {
        if canShow, let show = def.show {
            Button(show) { answer(.showMe) }
                .foregroundStyle(dark ? Theme.callPine : Theme.pine)
                .fixedSize()
                .accessibilityIdentifier("claude-tip-show")
        }
        Button("Got it") { answer(.dismissed) }
            .foregroundStyle(dark ? Theme.callInk : Theme.ink)
            .fixedSize()
            .accessibilityIdentifier("claude-tip-got")
    }

    private var noMore: some View {
        Button("No more tips") {
            withAnimation(.easeOut(duration: 0.2)) { bye = true }
            Task {
                try? await Task.sleep(for: .seconds(2.2))
                answer(.noMore)
            }
        }
        .fontWeight(.regular)
        .foregroundStyle(dark ? Theme.callInk2 : Theme.ink3)
        .fixedSize()
        .accessibilityIdentifier("claude-tip-no-more")
    }
}

/// Claude's presence in a tip: the Open O on a paper disc. It arrives on the orb's spring, its
/// amber dot sparks once, and it breathes while it waits. Reduce Motion: a fade, and still.
struct ClaudeMark: View {
    var size: CGFloat = 36
    var dark = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var arrived = false
    @State private var spark = false
    @State private var breathe = false

    var body: some View {
        let mark = size * 0.6
        let dot = OpenO.dot * OpenO.stroke * mark
        ZStack {
            Circle().fill(dark ? Theme.call : Theme.paper)
            Circle().strokeBorder(dark ? Theme.callLine : Theme.line, lineWidth: 1)
            OpenOMark(size: mark, arc: dark ? Theme.callPine : nil, dot: dark ? .rgb(0xe8b03a) : nil)
            // The spark: the dot flares once as Claude arrives.
            Circle()
                .fill(Theme.amber)
                .frame(width: dot, height: dot)
                .scaleEffect(spark ? 2.6 : 1)
                .opacity(spark ? 0 : (arrived && !reduceMotion ? 0.8 : 0))
                .offset(OpenOArc.point(OpenO.theta, size: mark))
        }
        .frame(width: size, height: size)
        .scaleEffect(arrived || reduceMotion ? 1 : 0.4)
        .scaleEffect(breathe ? 1.05 : 1)
        .opacity(arrived ? 1 : 0)
        .onAppear {
            if reduceMotion {
                withAnimation(.easeOut(duration: 0.2)) { arrived = true }
                return
            }
            withAnimation(.interpolatingSpring(stiffness: 210, damping: 17)) { arrived = true }
            withAnimation(.easeOut(duration: 0.9).delay(0.35)) { spark = true }
            withAnimation(.easeInOut(duration: 1.8).repeatForever(autoreverses: true).delay(0.9)) { breathe = true }
        }
        .accessibilityHidden(true)
    }
}

/// You › Tips: Claude's tips on this iPhone, on or off ("No more tips" turns them off).
struct TipsRow: View {
    @State private var on = TipCenter.shared.on

    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { v in
            on = v
            TipCenter.shared.on = v
        })) {
            HStack(spacing: 14) {
                ClaudeMark(size: 30).frame(width: 30, height: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(TipsData.Card.tipsTitle).font(.body).foregroundStyle(Theme.ink)
                    Text(TipsData.Card.tipsLine).font(.subheadline).foregroundStyle(Theme.ink3)
                }
            }
        }
        .tint(Theme.pine)
        .youRow()
        .accessibilityIdentifier("you-tips")
    }
}
