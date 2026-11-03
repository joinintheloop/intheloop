import InLoopKit
import SwiftUI

/// The meeting, full screen: the call while it runs, the After card once it wraps up.
struct MeetingContainer: View {
    @Environment(AppModel.self) private var model
    /// The app's own light or dark, from outside the call: the After card returns to it.
    let appScheme: ColorScheme

    var body: some View {
        let wrapping = model.state.meeting?.isWrappingUp == true
        Group {
            if let m = model.state.meeting, wrapping {
                AfterView(meeting: m).transition(.opacity)
            } else {
                MeetingView()
            }
        }
        .animation(.easeInOut(duration: 0.35), value: wrapping)
        // The call is always dark; the lights come up for the After card.
        .preferredColorScheme(wrapping ? appScheme : .dark)
    }
}

/// A seat at the table, laid out like a video call (Meet, FaceTime): the stage big, Claude's orb
/// as the other participant and your own chip in its corner, captions over the stage's bottom,
/// and one bar: Mic · Speaker · Chat · Next · Leave. In landscape the stage fills the screen and
/// the header and bar fade until you touch it. Always dark, like a call.
struct MeetingView: View {
    @Environment(AppModel.self) private var model
    @State private var chatOpen = false
    @State private var showSections = false
    @State private var dismissedAsk: String?
    @State private var confirmLeave = false
    @State private var controls = true
    @State private var fade: Task<Void, Never>?
    @State private var isWide = false

    private var m: LiveMeeting { model.state.meeting ?? LiveMeeting() }

    var body: some View {
        GeometryReader { geo in
            let wide = geo.size.width > geo.size.height
            Group {
                if wide { landscape } else { portrait }
            }
            .onChange(of: wide) { _, now in isWide = now; now ? showControls() : (controls = true) }
            .onAppear { isWide = wide }
        }
        .background(Theme.call.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
        .sheet(item: Binding(get: { sheetAsk }, set: { if $0 == nil, let id = m.ask?.id { dismissedAsk = id } })) { box in
            DecisionSheet(ask: box.ask)
        }
        .sheet(isPresented: $showSections) { SectionsSheet(meeting: m) }
        .sheet(isPresented: $chatOpen) { ChatSheet() }
        .sheet(isPresented: Binding(get: { model.audio.voice.permission == .explaining && sheetAsk == nil },
                                    set: { if !$0 { model.audio.send(.explained(accepted: false)) } })) {
            VoiceExplainer()
        }
        // Tried to talk with the mic off in Settings: the way back (ADR-070). It closes itself
        // when the mic comes back on, and the call says "You're back on".
        .sheet(isPresented: Binding(get: { model.audio.voice.guide && sheetAsk == nil && !chatOpen },
                                    set: { if !$0, model.audio.voice.guide { model.audio.send(.guideClosed) } })) {
            CallMicGuideSheet(openChat: { Task { try? await Task.sleep(for: .milliseconds(450)); chatOpen = true } })
        }
        .confirmationDialog("Leave with your call still open?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("Leave", role: .destructive) { Task { await model.leave() } }
            Button("Stay", role: .cancel) {}
        } message: {
            Text(m.ask?.words ?? "")
        }
        // One sheet at a time: a decision takes the place of the chat.
        .onChange(of: m.ask?.id) { _, id in if id != nil, sheetAsk != nil { chatOpen = false } }
        .sensoryFeedback(.impact(weight: .medium), trigger: m.ask?.id) { _, id in id != nil }
        .sensoryFeedback(.success, trigger: m.decided.count)
        .onAppear {
            Orientation.allowLandscape(true)
            if model.launch.landscape {
                // Screenshots: a busy simulator can ignore the first request; ask until it turns.
                Task {
                    // A simulator left sideways by the last shot can ignore a turn it thinks it
                    // has made: stand it up first.
                    Orientation.turn(landscape: false)
                    try? await Task.sleep(for: .seconds(0.8))
                    for _ in 0..<40 where !isWide {
                        try? await Task.sleep(for: .seconds(0.8))
                        Orientation.turn(landscape: true)
                    }
                }
            }
            if model.launch.show == .meetingChat { Task { try? await Task.sleep(for: .seconds(1)); chatOpen = true } }
            if model.launch.show == .meetingCutChat { Task { try? await Task.sleep(for: .seconds(13)); chatOpen = true } }
        }
        .onDisappear { Orientation.allowLandscape(false) }
    }

    /// The decision sheet shows for a choice or confirm the person hasn't put aside.
    private var sheetAsk: AskBox? {
        guard let ask = m.ask, ask.id != dismissedAsk else { return nil }
        if case .rate = ask { return nil }
        return AskBox(ask: ask)
    }

    // MARK: Layouts

    private var portrait: some View {
        VStack(spacing: 0) {
            CallHeader(meeting: m, showSections: $showSections)
            ZStack {
                StageView(meeting: m)
                StageOverlays(meeting: m, bottomInset: 0, tiles: false, captions: false)
            }
            // ADR-088: "Sharing your screen", one tap to stop.
            .overlay(alignment: .topTrailing) { LiveShareChip() }
            // ADR-081: where picture in picture grows from.
            .background(PiPAnchor())
            .background(Theme.callSurface)
            .clipShape(.rect(cornerRadius: 22, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.callLine.opacity(0.6)))
            .padding(.horizontal, 8)
            // Portrait: the captions have their own strip under the stage, so they never cover
            // the work (Meet puts them below a shared screen, not over it).
            Captions(meeting: m, inline: true)
            statusSlot
            CallBar(meeting: m, chatOpen: $chatOpen, leave: leave)
        }
    }

    private var landscape: some View {
        ZStack {
            StageView(meeting: m, touched: showControls)
                .background(PiPAnchor())
                .background(Theme.callSurface)
                .ignoresSafeArea(edges: .bottom)
            // The header carries the participants while it shows; hidden, they float in the corner.
            StageOverlays(meeting: m, bottomInset: controls ? 84 : 12, tiles: !controls, card: true)
            // ADR-088: "Sharing your screen", under the header while it shows.
            LiveShareChip().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing).padding(.top, controls ? 52 : 4)
            VStack(spacing: 0) {
                if controls {
                    CallHeader(meeting: m, showSections: $showSections, compact: true)
                        // Solid behind the words, so the page's own headings never read through the
                        // title and the clock; it fades only below them.
                        .background(LinearGradient(stops: [.init(color: Theme.call.opacity(0.96), location: 0), .init(color: Theme.call.opacity(0.92), location: 0.75),
                                                       .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
                            .ignoresSafeArea(edges: .top))
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
                Spacer(minLength: 0)
                statusSlot
                if controls {
                    CallBar(meeting: m, chatOpen: $chatOpen, leave: leave, floating: true)
                        .frame(maxWidth: 520)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
        }
        .animation(.easeOut(duration: 0.25), value: controls)
        .onAppear(perform: showControls)
    }

    /// Landscape: the controls come back on a touch and fade after a few seconds.
    private func showControls() {
        controls = true
        fade?.cancel()
        // Screenshots show the controls; the demo video shows them fading.
        if model.launch.fixtures, model.launch.show != .tour { return }
        fade = Task {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, !chatOpen, sheetAsk == nil else { return }
            controls = false
        }
    }

    /// One line between the captions and the bar, always the same height, so nothing moves when
    /// it changes: paused, the mic off in Settings, back on, a decision waiting, a problem, the
    /// notice that the meeting started muted, or "You're muted". The most important one shows,
    /// so there's never more than one mic message.
    private var statusSlot: some View {
        // Every second while there are jobs: the chip's clock, and a failed one going (ADR-095).
        // The clock read here, not the schedule's: the schedule starts over when jobs first come.
        TimelineView(.periodic(from: .now, by: m.jobs.isEmpty ? 3600 : 1)) { _ in
            let now = model.now(at: Date())
            statusLine(jobChip: m.jobs.chip(at: now), now: now)
        }
    }

    private func statusLine(jobChip: JobChip?, now: Date) -> some View {
        let v = model.audio.voice
        return ZStack {
            if v.paused == .away {
                LeftAppLine(end: leave)
            } else if v.paused != nil {
                PausedLine()
            } else if v.micOff, m.fromPhone || v.guide {
                MicOffBanner(openChat: { chatOpen = true })
            } else if v.backOn {
                BackOnLine()
            } else if m.ask != nil, m.ask?.id == dismissedAsk {
                waitingAsk
            } else if m.problem ?? v.problem != nil {
                problemLine
            } else if !m.isWrappingUp, let jobChip {
                // ADR-095: what Claude is looking into in the background. Above the mute notices:
                // your own chip shows the mute mark meanwhile.
                JobChipView(chip: jobChip, now: now).transition(.opacity)
            } else if !m.isWrappingUp, v.showsStartNotice {
                StartMutedNotice(openChat: { chatOpen = true })
            } else if !m.isWrappingUp, v.mic == .muted, !v.holding {
                MutedLine()
            }
        }
        .frame(maxWidth: .infinity, minHeight: statusHeight)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: statusKey + (jobChip.map { "\($0.job.id)\($0.job.state)" } ?? ""))
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var statusHeight: CGFloat = 46

    private var statusKey: String {
        let v = model.audio.voice
        return "\(v.paused != nil)\(v.micOff)\(v.backOn)\(m.ask?.id == dismissedAsk)\(v.mic)\(v.holding)\(v.showsStartNotice)"
    }

    @ViewBuilder private var waitingAsk: some View {
        if let ask = m.ask, ask.id == dismissedAsk {
            Button { dismissedAsk = nil } label: {
                Label("Your call is waiting", systemImage: "arrow.triangle.branch")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.call)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(Theme.amber, in: .capsule)
            }
        }
    }

    @ViewBuilder private var problemLine: some View {
        if let problem = m.problem ?? model.audio.voice.problem {
            Label(problem, systemImage: "exclamationmark.circle")
                .font(.footnote).foregroundStyle(Theme.amber)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
        }
    }

    /// Leave asks first only when a decision is still open: that's the one thing you'd lose.
    private func leave() {
        if let ask = m.ask, case .rate = ask {} else if m.ask != nil, m.fromPhone {
            confirmLeave = true
            return
        }
        Task { await model.leave() }
    }
}

/// The top of the call: minimize, what this is and how long it's been on, where the plan is.
/// Kept below the Dynamic Island; nothing sits in the middle of the top edge.
private struct CallHeader: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    @Binding var showSections: Bool
    var compact = false

    var body: some View {
        VStack(spacing: 8) {
            HStack(alignment: .center, spacing: 12) {
                Button { model.meetingOpen = false } label: {
                    Image(systemName: "chevron.down").font(.body.weight(.semibold)).foregroundStyle(Theme.callInk)
                        .frame(width: 40, height: 40).background(Theme.callSurface, in: .circle)
                }
                .accessibilityLabel("Minimize")
                .accessibilityHint("The meeting keeps going; a small window stays on Today")
                VStack(alignment: .leading, spacing: 2) {
                    Text(meeting.title ?? "Meeting").font(.headline).foregroundStyle(Theme.callInk).lineLimit(1)
                    HStack(spacing: 6) {
                        Circle().fill(meeting.stale ? Theme.callInk2 : Theme.red).frame(width: 7, height: 7)
                        // One line, like a call's timer: the Mac's full name is in Settings.
                        // Big text keeps "Live" and the clock, and drops where.
                        // Each option at its full width, so big text picks "Live" rather than
                        // truncating "Live on you…".
                        ViewThatFits(in: .horizontal) {
                            Text(meeting.stale ? "Reconnecting" : (meeting.fromPhone ? "Live" : "Live on your Mac")).fixedSize()
                            Text(meeting.stale ? "Reconnecting" : "Live").fixedSize()
                        }
                        .font(.caption.weight(.semibold)).foregroundStyle(meeting.stale ? Theme.callInk2 : Theme.callInk)
                        if let start = meeting.startedAt {
                            Text("·").font(.caption).foregroundStyle(Theme.callInk2)
                            CallClock(since: start, offset: model.clockOffset)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
                .layoutPriority(1)
                Spacer(minLength: 8)
                // Landscape has no plan row: where the plan is sits beside the participants.
                if compact { positionButton }
                // The people on the call: you, and Claude (Meet's participant strip).
                SelfChip()
                ClaudeTile(meeting: meeting)
            }
            if !compact, let plan = meeting.plan, plan.segments.count > 1 {
                Button { showSections = true } label: {
                    // Where the meeting is, in words: "3 of 5 · Hours on phones ›".
                    HStack(spacing: 4) {
                        if let p = meeting.position {
                            Text("\(p.index) of \(p.count)").font(.caption.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.callInk)
                            Text("· \(p.title)").font(.caption).foregroundStyle(Theme.callInk2).lineLimit(1)
                        } else {
                            Text("The plan · \(plan.segments.count) parts").font(.caption.weight(.semibold)).foregroundStyle(Theme.callInk)
                        }
                        Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.callInk2)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 28)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 4)
                .accessibilityIdentifier("call-plan")
                .accessibilityLabel(meeting.position.map { "Part \($0.index) of \($0.count): \($0.title)" } ?? "The plan")
                .accessibilityHint("Shows the plan")
            }
        }
        .padding(.horizontal, 16).padding(.top, compact ? 10 : 4).padding(.bottom, 10)
    }
}

extension CallHeader {
    @ViewBuilder var positionButton: some View {
        if let p = meeting.position {
            Button { showSections = true } label: {
                HStack(spacing: 4) {
                    Text("\(p.index) of \(p.count)").font(.caption.weight(.semibold).monospacedDigit())
                    Image(systemName: "chevron.down").font(.caption2.weight(.bold))
                }
                .foregroundStyle(Theme.callInk)
                .padding(.horizontal, 12).frame(height: 32)
                .background(Theme.callSurface, in: .capsule)
            }
            .accessibilityLabel("Part \(p.index) of \(p.count): \(p.title)")
            .accessibilityHint("Shows the plan")
        }
    }
}

/// How long the call has been on, ticking each second ("12:04").
private struct CallClock: View {
    let since: Date
    let offset: TimeInterval

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            let s = max(0, Int(ctx.date.addingTimeInterval(offset).timeIntervalSince(since)))
            Text(s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60))
                .font(.caption.weight(.medium).monospacedDigit()).foregroundStyle(Theme.callInk2)
                .accessibilityLabel("on for \(s / 60) minutes")
        }
    }
}

/// Over the stage: the participants in its corner, what you're pointing at, and the captions.
private struct StageOverlays: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    let bottomInset: CGFloat
    /// Landscape: the participants float in the stage's corner (portrait has them in the header).
    var tiles = true
    /// Landscape: captions as a card over the stage rather than a band across it.
    var card = false
    /// Portrait draws the captions under the stage instead.
    var captions = true
    /// Pointing is new to most people: say it once, on the page, until they've done it.
    @AppStorage("inloop.hasPointed") private var hasPointed = false
    @State private var tipGone = false

    var body: some View {
        ZStack {
            if tiles {
                HStack(spacing: 8) {
                    SelfChip()
                    ClaudeTile(meeting: meeting, size: 48)
                }
                .padding(4)
                .background(.black.opacity(0.35), in: .capsule)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                .padding(12)
            }
            VStack(spacing: 8) {
                Spacer(minLength: 0)
                if let p = model.pointing {
                    PointingChip(pointing: p).padding(.bottom, captions ? 0 : 12)
                } else if showTip {
                    PointTip().padding(.bottom, captions ? 0 : 12).transition(.opacity)
                }
                if captions { Captions(meeting: meeting, card: card) }
            }
            .padding(.bottom, bottomInset)
        }
        .animation(.easeOut(duration: 0.25), value: showTip)
        .onChange(of: model.pointing != nil) { _, now in if now { hasPointed = true } }
        // A few seconds once a page is up, then out of the way.
        .task(id: meeting.stagePicture?.key) {
            guard meeting.stagePicture != nil, !hasPointed, !tipGone else { return }
            try? await Task.sleep(for: .seconds(7))
            if !Task.isCancelled { tipGone = true }
        }
    }

    private var showTip: Bool { !hasPointed && !tipGone && meeting.stagePicture != nil && meeting.ask == nil }
}

/// The first meeting's one hint, where your finger will go.
private struct PointTip: View {
    var body: some View {
        Label(TipsData.Card.point, systemImage: "hand.tap")
            .font(.footnote.weight(.medium)).foregroundStyle(.white)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.black.opacity(0.7), in: .capsule)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// Claude, as the other person on the call: the orb, with a ring while it speaks and a slow
/// turning arc while it thinks, so "about to answer" and "answering" look different. A tap stops
/// it talking (what's left stays in the chat).
private struct ClaudeTile: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    var size: CGFloat = 44
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        // The meeting opening (nothing said yet) looks like thinking: Claude is at work on it.
        let opening = callOpening(meeting, model.audio.voice)
        let turn: CallTurn = opening && CallTurn(meeting: meeting, voice: model.audio.voice) == .listening
            ? .thinking : CallTurn(meeting: meeting, voice: model.audio.voice)
        Button { model.audio.send(.interrupt) } label: {
            ZStack {
                Circle().fill(.black.opacity(0.45))
                Circle()
                    .strokeBorder(Theme.callPine, lineWidth: 2.5)
                    .scaleEffect(turn == .claude && !reduceMotion && pulse ? 1.08 : 1)
                    .opacity(turn == .claude ? 1 : 0)
                if turn == .thinking { ThinkingArc(size: size).transition(.opacity) }
                Orb(size: size * 0.7, presence: look(turn))
                    .id(turn)
            }
            .frame(width: size, height: size)
            // Talking on this phone: a stop mark in the corner, where your own chip shows its
            // mute, so cutting Claude off is something you can see, not only something you know.
            .overlay(alignment: .bottomTrailing) {
                if model.audio.voice.speaking {
                    Image(systemName: "stop.fill").font(.system(size: 8, weight: .bold)).foregroundStyle(Theme.call)
                        .frame(width: 18, height: 18).background(Theme.callInk, in: .circle)
                        .overlay(Circle().strokeBorder(Theme.call, lineWidth: 1.5))
                        .offset(x: 3, y: 3)
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: turn)
            .animation(.easeOut(duration: 0.15), value: model.audio.voice.speaking)
        }
        .buttonStyle(.plain)
        .onAppear { withAnimation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true)) { pulse = true } }
        .accessibilityLabel(opening ? "Claude, opening the meeting" : label(turn))
        .accessibilityHint(model.audio.voice.speaking ? "Stops Claude talking" : "")
    }

    private func look(_ turn: CallTurn) -> Orb.PresenceLook {
        switch turn {
        case .claude: .speaking
        case .thinking: .thinking
        case .you, .listening: .listening
        case .paused: .idle
        }
    }

    private func label(_ turn: CallTurn) -> String {
        switch turn {
        case .claude: "Claude, speaking"
        case .thinking: "Claude, thinking"
        default: "Claude, listening"
        }
    }
}

/// Claude working out its answer: a short arc going round the tile, calm and slow. With Reduce
/// Motion, a still dotted ring.
private struct ThinkingArc: View {
    let size: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Circle().strokeBorder(Theme.callPine.opacity(0.8), style: StrokeStyle(lineWidth: 2, dash: [2, 4]))
        } else {
            TimelineView(.animation) { ctx in
                let t = ctx.date.timeIntervalSinceReferenceDate
                Circle()
                    .trim(from: 0, to: 0.28)
                    .stroke(Theme.callPine, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(t.truncatingRemainder(dividingBy: 1.6) / 1.6 * 360))
                    .padding(1.25)
            }
        }
    }
}

/// You: your initial, with a ring that moves with your voice only while it's your turn (never
/// while Claude talks through the speaker), and a mark when you're muted or the mic is off.
struct SelfChip: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let v = model.audio.voice
        let turn = CallTurn(meeting: model.state.meeting ?? LiveMeeting(), voice: v)
        let talking = turn == .you
        let open = v.listening
        ZStack {
            Circle().fill(Theme.callRaised)
            Text(model.initial).font(.system(size: 16, weight: .semibold, design: .rounded)).foregroundStyle(Theme.callInk)
            Circle()
                .stroke(Theme.callPine.opacity(open ? 0.25 : 0), lineWidth: 3)
            Circle()
                .trim(from: 0, to: talking ? max(0.04, model.audio.level) : 0)
                .stroke(Theme.callPine, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.easeOut(duration: 0.12), value: model.audio.level)
        }
        .frame(width: 40, height: 40)
        .overlay(alignment: .bottomTrailing) {
            if v.micOff {
                Image(systemName: "exclamationmark").font(.system(size: 9, weight: .heavy)).foregroundStyle(Theme.call)
                    .frame(width: 18, height: 18).background(Theme.amber, in: .circle)
                    .overlay(Circle().strokeBorder(Theme.call, lineWidth: 1.5))
                    .offset(x: 3, y: 3)
            } else if !open {
                Image(systemName: "mic.slash.fill").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 18, height: 18).background(Theme.red, in: .circle)
                    .overlay(Circle().strokeBorder(Theme.call, lineWidth: 1.5))
                    .offset(x: 3, y: 3)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(v.micOff ? "You, microphone off in Settings" : (talking ? "You, talking" : (open ? "You, microphone on" : "You, muted")))
    }
}

/// What your next line will be about, said before you send it.
private struct PointingChip: View {
    @Environment(AppModel.self) private var model
    let pointing: AppModel.Pointing

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: pointing.problem == nil ? "hand.point.up.left.fill" : "exclamationmark.circle")
                .font(.footnote.weight(.semibold)).foregroundStyle(pointing.problem == nil ? Theme.callPine : Theme.amber)
            Text(words).font(.footnote.weight(.medium)).foregroundStyle(.white).lineLimit(1)
            Button { model.clearPointing() } label: {
                Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(Theme.callInk2)
                    .frame(width: 24, height: 24)
            }
            .accessibilityLabel("Stop pointing")
        }
        .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 4)
        .background(.black.opacity(0.7), in: .capsule)
        .padding(.horizontal, 16)
        .task(id: pointing.problem) {
            // A miss says why, briefly, then gets out of the way.
            guard pointing.problem != nil else { return }
            try? await Task.sleep(for: .seconds(2.5))
            if model.pointing?.problem != nil { model.clearPointing() }
        }
    }

    private var words: String {
        if let p = pointing.problem { return p }
        if let t = pointing.text, !t.isEmpty { return "Pointing at \u{201C}\(t.count > 34 ? t.prefix(32) + "…" : t)\u{201D}" }
        if pointing.anchor != nil { return "Pointing here" }
        return "Pointing…"
    }
}

/// The call's captions, one place for them (the Mac's way: the sentence being said now, or what
/// you just said): at most two lines, the older one faded. Claude's words come a sentence at a
/// time as each one sounds; yours show as you speak and settle into the line that was sent.
/// While Claude works out its answer, "Thinking" takes the second line.
private struct Captions: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    var card = false
    /// Under the stage, on the call's own background (portrait).
    var inline = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The strip's height: an older line and up to three of the current one, kept whether or not
    /// anyone's talking, so nothing moves while you talk (your line stops at three). Only a long
    /// sentence of Claude's, shown whole, takes more.
    @ScaledMetric(relativeTo: .title3) private var reserve: CGFloat = 122

    var body: some View {
        let v = model.audio.voice
        let turn = CallTurn(meeting: meeting, voice: v)
        // Before anything is said: Claude opening the meeting, with the thinking dots, in place
        // of "getting ready" (the owner, 2026-11-02: "start was clunky and slow").
        let opening = callOpening(meeting, v)
        let all = callCaptions(v)
        let lines = turn == .thinking ? Array(all.suffix(1)) : all
        let rows = VStack(alignment: .leading, spacing: 8) {
            if opening {
                ThinkingRow(words: "Opening the meeting", label: Words.opening).transition(.opacity)
            } else if lines.isEmpty, turn != .thinking {
                Text(Words.presence(meeting.presence, caption: ""))
                    .font(.subheadline.weight(.medium)).foregroundStyle(.white.opacity(0.7))
                    .transition(.opacity)
            }
            // One row per line, by its place in the call (`CallCaption.id`): your words as heard
            // grow in place, a word at a time, and become the sent line without the row being
            // replaced (the owner, Nov 1: it "is going up and down … I want it to just stay
            // solid, add the next word"). Rows fade in and out; nothing slides.
            ForEach(Array(lines.enumerated()), id: \.element.id) { i, line in
                CaptionRow(line: line, older: i < lines.count - 1 || turn == .thinking, inline: inline)
                    .transition(.opacity)
            }
            if turn == .thinking, !opening {
                ThinkingRow().transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // Animated when a line comes or goes, never when one gains a word.
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: lines.map(\.id))
        .animation(.easeOut(duration: 0.2), value: turn == .thinking)
        .animation(.easeOut(duration: 0.2), value: opening)
        if inline {
            rows
                .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 2)
                .frame(minHeight: reserve, alignment: .top)
                // The stage gives up height before a caption loses its words.
                .layoutPriority(1)
                .allowsHitTesting(false)
        } else {
            rows
                .modifier(CaptionBackground(card: card))
                .allowsHitTesting(false)
        }
    }
}

/// One caption: who, then the words. The older line is quieter and kept to one line.
private struct CaptionRow: View {
    let line: CallCaption
    let older: Bool
    let inline: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(line.who == .claude ? "Claude" : "You")
                .font(.caption.weight(.bold))
                .foregroundStyle(line.who == .claude ? Theme.callPine : Theme.callInk2)
                .fixedSize()
            (Text(line.text)
                + (line.cut ? Text(" \u{2014} you cut in").font(.footnote.italic()).foregroundColor(Theme.callAmberInk) : Text("")))
                .font(line.who == .claude ? Theme.serif(older ? .body : .title3) : (older ? .subheadline : .body))
                .foregroundStyle(.white.opacity(line.final ? 1 : 0.85))
                // Older lines step back to one line. Your words keep their newest end, heard or
                // sent, so the line doesn't flip to its start when it's sent, and stay within
                // three lines, so the strip's height holds while you talk (ADR-082).
                // Claude's sentence being said shows whole: it's what the voice is saying, and a
                // caption cut short while the voice says it all reads as a fault (the owner,
                // 2026-11-01). The stage gives up height for it.
                .lineLimit(older ? 1 : (line.who == .claude ? nil : 3))
                .minimumScaleFactor(line.who == .claude && !older ? 0.8 : 1)
                .truncationMode(line.who == .you ? .head : .tail)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .opacity(older ? 0.5 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(line.who == .claude ? "Claude" : "You"): \(line.text)\(line.cut ? ", you cut in" : "")")
        .accessibilityAddTraits(older ? [] : .updatesFrequently)
    }
}

/// "Claude · Thinking" with three dots that rise in turn (still with Reduce Motion).
private struct ThinkingRow: View {
    var words = "Thinking"
    var label = "Claude is thinking"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("Claude").font(.caption.weight(.bold)).foregroundStyle(Theme.callPine).fixedSize()
            Text(words).font(.body).foregroundStyle(.white.opacity(0.8))
            if reduceMotion {
                Text("\u{2026}").font(.body).foregroundStyle(.white.opacity(0.8))
            } else {
                TimelineView(.animation(minimumInterval: 0.05)) { ctx in
                    let t = ctx.date.timeIntervalSinceReferenceDate
                    HStack(spacing: 4) {
                        ForEach(0..<3, id: \.self) { i in
                            Circle().fill(Theme.callPine)
                                .frame(width: 5, height: 5)
                                .opacity(0.35 + 0.65 * max(0, sin((t * 4) - Double(i) * 0.7)))
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// Portrait: a band over the stage's bottom. Landscape: a card, like live captions on a TV.
private struct CaptionBackground: ViewModifier {
    let card: Bool

    func body(content: Content) -> some View {
        if card {
            content
                .padding(.horizontal, 16).padding(.vertical, 12)
                .background(.black.opacity(0.78), in: .rect(cornerRadius: 16, style: .continuous))
                .frame(maxWidth: 560)
                .padding(.horizontal, 24).padding(.bottom, 8)
        } else {
            // A card inset from the stage's edges (FaceTime's live captions): it reads over any
            // page, and the page around it still shows.
            content
                .padding(.horizontal, 16).padding(.vertical, 12)
                .background(.black.opacity(0.82), in: .rect(cornerRadius: 16, style: .continuous))
                .padding(.horizontal, 10).padding(.bottom, 10)
        }
    }
}

/// One bar: Mic · Speaker · Chat · Next · Leave (Speaker only when Claude talks on this phone).
private struct CallBar: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    @Binding var chatOpen: Bool
    let leave: () -> Void
    var floating = false

    var body: some View {
        let v = model.audio.voice
        HStack(spacing: 0) {
            MicButton()
            // Claude's voice: only when the phone is the one speaking. A meeting run on the Mac
            // plays there, and a greyed-out button would only take a slot.
            if meeting.fromPhone {
                BarButton(symbol: speakerSymbol(v), label: v.speaker ? v.outputLabel : "Silent", on: v.speaker) {
                    model.audio.send(.speakerTapped)
                }
                .contextMenu { OutputPicker() }
                .accessibilityLabel("Claude's voice")
                .accessibilityValue(v.speaker ? "On, \(v.outputLabel)" : "Off")
                .accessibilityHint("Touch and hold to choose the speaker, the iPhone or a headset")
            }
            BarButton(symbol: "bubble.left.and.text.bubble.right", label: "Chat", on: chatOpen) { chatOpen = true }
                .accessibilityHint("The transcript, and a box to type to Claude")
            BarButton(symbol: "forward.end.fill", label: "Next", pressed: model.pressed == "next") {
                // Next cuts Claude off here too, not only on the Mac (Codex review).
                model.audio.send(.interrupt)
                Task { await model.next() }
            }
                .accessibilityHint("Moves on to the next thing in the plan")
            // ADR-081: ⋯ holds showing Claude your screen and picture in picture.
            CallMoreButton(meeting: meeting)
            Button(action: leave) {
                VStack(spacing: 4) {
                    Image(systemName: "phone.down.fill")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 56, height: 44)
                        .background(Theme.hangUp, in: .capsule)
                    Text("Leave").font(.caption2.weight(.medium)).foregroundStyle(Theme.callInk2)
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.plain)
            .sensoryFeedback(.impact(weight: .heavy), trigger: model.pressed == "leave")
            .accessibilityLabel(meeting.fromPhone ? "Leave the meeting" : "Leave; the meeting goes on on your Mac")
        }
        .padding(.horizontal, 6).padding(.top, floating ? 8 : 10).padding(.bottom, floating ? 8 : 4)
        .background {
            // Nearly solid: the page under a sideways call shouldn't read through the buttons.
            if floating { Capsule().fill(.black.opacity(0.9)).overlay(Capsule().strokeBorder(Theme.callLine.opacity(0.8))) }
        }
        .padding(.bottom, floating ? 8 : 0)
    }

    private func speakerSymbol(_ v: CallVoice) -> String {
        v.speaker ? v.outputSymbol : "speaker.slash.fill"
    }
}

/// The microphone, the way calls do it: tap to mute or unmute; touch and hold while muted to
/// talk, and let go to send. Muted is the bright button with the slash (FaceTime's way); off in
/// Settings is amber, and a tap opens the way back.
private struct MicButton: View {
    @Environment(AppModel.self) private var model
    @State private var down: Date?
    @State private var holdTimer: Task<Void, Never>?
    @State private var held = false

    var body: some View {
        let v = model.audio.voice
        let open = v.mic == .open
        VStack(spacing: 4) {
            Image(systemName: open || v.holding ? "mic.fill" : "mic.slash.fill")
                .font(.body.weight(.semibold))
                .foregroundStyle(foreground(v))
                .frame(width: 56, height: 44)
                .background(background(v), in: .capsule)
                .overlay {
                    if v.holding { Capsule().strokeBorder(Theme.callPine.opacity(0.5), lineWidth: 6).padding(-5) }
                    if v.micOff { Capsule().strokeBorder(Theme.amber, lineWidth: 1.5) }
                }
                .scaleEffect(v.holding ? 1.08 : 1)
                .animation(.spring(duration: 0.25), value: v.holding)
            Text(v.micOff ? "Mic off" : (v.holding ? "Talking" : (open ? "Mute" : "Unmute")))
                .font(.caption2.weight(.medium)).foregroundStyle(v.micOff ? Theme.amber : Theme.callInk2)
        }
        .frame(maxWidth: .infinity)
        .contentShape(.rect)
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    guard down == nil else { return }
                    down = .now
                    held = false
                    model.audio.checkPermission()
                    holdTimer = Task {
                        try? await Task.sleep(for: .milliseconds(280))
                        guard !Task.isCancelled else { return }
                        held = true
                        model.audio.send(.holdBegan)
                    }
                }
                .onEnded { _ in
                    holdTimer?.cancel()
                    down = nil
                    model.audio.checkPermission()
                    if held { model.audio.send(.holdEnded) } else { model.audio.send(.micTapped) }
                    held = false
                }
        )
        .sensoryFeedback(.selection, trigger: v.mic)
        .sensoryFeedback(.impact(weight: .light), trigger: v.holding)
        .accessibilityElement()
        .accessibilityLabel("Microphone")
        .accessibilityValue(v.micOff ? "Off in Settings" : (open ? "On" : "Muted"))
        .accessibilityHint(v.micOff ? "Shows how to turn it back on" : (open ? "Mutes you" : "Unmutes you. Touch and hold to talk while muted."))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { model.audio.send(.micTapped) }
        .accessibilityIdentifier("call-mic")
        // Stuck on the mic (ADR-092): talking while muted, past the start notice. Claude says so.
        .claudeTip(.meetingMutedTalk, when: v.mic == .muted && !v.showsStartNotice && !v.micOff,
                   arrow: .bottom, dark: true) { model.audio.send(.micTapped) }
    }

    private func foreground(_ v: CallVoice) -> Color {
        if v.micOff { return Theme.amber }
        if v.holding { return Theme.call }
        return v.mic == .open ? Theme.callInk : Theme.call
    }

    private func background(_ v: CallVoice) -> Color {
        if v.micOff { return Theme.amber.opacity(0.14) }
        if v.holding { return Theme.callPine }
        return v.mic == .open ? Theme.callSurface : Theme.callInk
    }
}

struct AskBox: Identifiable {
    let ask: Ask
    var id: String { ask.id }
}

private struct BarButton: View {
    let symbol: String
    let label: String
    var on = false
    var pressed = false
    let action: () -> Void

    var body: some View {
        Button(action: action) { BarLabel(symbol: symbol, label: label, on: on || pressed) }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity)
            .accessibilityLabel(label)
    }
}

struct BarLabel: View {
    let symbol: String
    let label: String
    let on: Bool

    var body: some View {
        VStack(spacing: 4) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(on ? Theme.call : Theme.callInk)
                .frame(width: 56, height: 44)
                .background(on ? Theme.callInk : Theme.callSurface, in: .capsule)
            Text(label).font(.caption2.weight(.medium)).foregroundStyle(Theme.callInk2)
        }
        .frame(maxWidth: .infinity)
        .contentShape(.rect)
    }
}

struct Transcript: View {
    let lines: [LiveMeeting.Line]

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if lines.isEmpty {
                        Text("What you and Claude say shows here. Type below any time.")
                            .font(.footnote).foregroundStyle(Theme.callInk2)
                            .frame(maxWidth: .infinity).padding(.top, 24)
                    }
                    ForEach(lines) { line in
                        LineView(line: line).id(line.id)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 20).padding(.vertical, 14)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom)
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: lines.count) { _, _ in
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) }
            }
        }
        .accessibilityLabel("Transcript")
    }
}

private struct LineView: View {
    let line: LiveMeeting.Line

    var body: some View {
        switch line.who {
        case .claude:
            VStack(alignment: .leading, spacing: 3) {
                Text("Claude").font(.caption.weight(.semibold)).foregroundStyle(Theme.callPine)
                if let cut = line.cut {
                    // Cut off (ADR-079): what was said, where you cut in, and the rest dimmed.
                    (Text(cut.said).foregroundColor(Theme.callInk.opacity(0.92))
                        + Text(cut.said.isEmpty ? "you cut in" : " \u{2014} you cut in").font(.footnote.italic()).foregroundColor(Theme.callAmberInk)
                        + Text(cut.unsaid.isEmpty ? "" : " " + cut.unsaid).foregroundColor(Theme.callInk2.opacity(0.6)))
                        .font(.subheadline)
                        .accessibilityLabel(cut.said.isEmpty ? "Not said: you cut in. \(cut.unsaid)" : "\(cut.said). You cut in. Not said: \(cut.unsaid)")
                } else {
                    Text(line.text).font(.subheadline).foregroundStyle(Theme.callInk.opacity(0.92))
                }
                // A background answer's sources (ADR-095), small, under it.
                if !line.refs.isEmpty {
                    Text(line.refs.joined(separator: " · ")).font(.caption2).foregroundStyle(Theme.callInk2)
                        .lineLimit(2).truncationMode(.middle)
                        .accessibilityLabel("Sources: \(line.refs.joined(separator: ", "))")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        case .you:
            Text(line.text).font(.subheadline).foregroundStyle(Theme.callInk)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(Theme.callRaised, in: .rect(cornerRadius: 16, style: .continuous))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 48)
                .accessibilityLabel("You: \(line.text)")
        case .note:
            Text(line.text).font(.footnote).foregroundStyle(Theme.callInk2)
                .frame(maxWidth: .infinity)
        }
    }
}

/// The plan, from ⋯: where the meeting is and what's left. A tap on a section goes there, as
/// the Mac's agenda does (the owner, Nov 1: "I'm not able to adjust"); the ones already covered
/// have a check.
private struct SectionsSheet: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let jumps = model.macJumps && !meeting.ended
        NavigationStack {
            List {
                if let story = meeting.plan?.story { Text(story).font(.subheadline).foregroundStyle(Theme.callInk2) }
                ForEach(meeting.plan?.segments ?? []) { s in
                    let current = s.id == meeting.segment
                    let done = !current && meeting.seen.contains(s.id)
                    Button {
                        guard jumps else { return }
                        // The part that's on now: you're already there, so the list just closes
                        // (a tap that did nothing read as broken).
                        if !current { Task { await model.jump(to: s.id) } }
                        dismiss()
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: current ? "circle.inset.filled" : done ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(current || done ? Theme.callPine : Theme.callInk2)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.title).foregroundStyle(Theme.callInk)
                                if let section = s.section { Text(section).font(.caption).foregroundStyle(Theme.callInk2) }
                            }
                            Spacer()
                            if s.kind == "decision" { Text("Your call").font(.caption.weight(.semibold)).foregroundStyle(Theme.amber) }
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("section-\(s.id)")
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(current ? "Now" : done ? "Covered" : "")
                    .accessibilityHint(jumps && !current ? "Goes to this part of the meeting" : "")
                    .accessibilityAddTraits(current ? .isSelected : [])
                }
                if meeting.plan == nil { Text("Claude hasn't shared a plan for this meeting.").foregroundStyle(Theme.callInk2) }
                else if jumps { Text("Tap a part to go there.").font(.footnote).foregroundStyle(Theme.callInk2) }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.callSurface)
            .navigationTitle("This meeting")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium])
        .presentationBackground(Theme.callSurface)
        .preferredColorScheme(.dark)
    }
}

/// You left the app and the meeting waited for you (ADR-083): Resume picks it up where it was;
/// End finishes it as Leave does.
private struct LeftAppLine: View {
    @Environment(AppModel.self) private var model
    let end: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Label("Paused when you left", systemImage: "pause.circle.fill")
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.amber)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("End", action: end)
                .font(.footnote.weight(.semibold))
                .buttonStyle(.bordered)
                .tint(Theme.callInk2)
                .accessibilityIdentifier("away-end")
                .accessibilityHint("Ends the meeting")
            Button("Resume") { model.resumeAfterAway() }
                .font(.footnote.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .tint(Theme.callPine)
                .accessibilityIdentifier("away-resume")
                .accessibilityHint("Turns the mic and Claude's voice back on")
        }
        .padding(.horizontal, 20)
    }
}
