import InLoopKit
import SwiftUI

/// The four tabs (ADR-067, docs/phone/PARITY.md): Today · Loops · Moodboard · You, each its own
/// NavigationStack, like Things and Linear on the iPhone. The meeting is a full-screen cover over
/// whichever tab is showing, and the call pill floats above the tab bar on every one of them.
enum AppTab: String, Hashable, CaseIterable {
    case today, loops, moodboard, you

    var title: String {
        switch self {
        case .today: "Today"
        case .loops: "Loops"
        case .moodboard: "Moodboard"
        case .you: "You"
        }
    }

    /// Screenshots and automation: `INLOOP_TAB=loops|moodboard|you` starts on that tab.
    static var atLaunch: AppTab {
        let key = "INLOOP_TAB"
        let raw = ProcessInfo.processInfo.environment[key] ?? UserDefaults.standard.string(forKey: key) ?? ""
        return AppTab(rawValue: raw) ?? .today
    }
}

struct RootTabs: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    @State private var tab = AppTab.atLaunch
    @State private var moodPath = MoodRoute.atLaunch
    /// Moodboard pictures, on every tab's whole stack (a pushed board doesn't see the root's
    /// environment): the Moodboard tab, and the moodboard strip on a loop's page (Today, Loops).
    @State private var moodPictures = MoodPictures()
    /// New loop, opened from Today (its hero or Your loops' header).
    @State private var todayNewLoop = false

    var body: some View {
        @Bindable var model = model
        TabView(selection: $tab) {
            Tab(value: AppTab.today) {
                // Today keeps the model's path: a loop link and the tour still land in it.
                NavigationStack(path: $model.path) {
                    TodayView()
                        .navigationDestination(for: Route.self) { route in
                            switch route {
                            case let .loop(name): LoopView(name: name)
                            }
                        }
                        // The Loops tab's New loop; the loop it makes opens here, on Today.
                        .fullScreenCover(isPresented: $todayNewLoop) {
                            NewLoopSheet { loop, next in
                                model.path.append(.loop(loop.name))
                                if next == .meetNow { model.startFirstMeeting(loop) }
                            }
                        }
                        .environment(\.todayActions, TodayActions(
                            newLoop: { todayNewLoop = true },
                            moodboards: { moodPath = []; tab = .moodboard },
                            openBoard: { route in moodPath = [route]; tab = .moodboard }))
                }
                .environment(moodPictures)
                .floatingCall()
            } label: { TabLabel(tab: .today, selected: tab == .today) }

            Tab(value: AppTab.loops) {
                NavigationStack { LoopsTab() }.environment(moodPictures).floatingCall()
            } label: { TabLabel(tab: .loops, selected: tab == .loops) }

            Tab(value: AppTab.moodboard) {
                NavigationStack(path: $moodPath) { MoodboardTab() }.environment(moodPictures).floatingCall()
            } label: { TabLabel(tab: .moodboard, selected: tab == .moodboard) }

            Tab(value: AppTab.you) {
                NavigationStack { YouTab() }.floatingCall()
            } label: { TabLabel(tab: .you, selected: tab == .you) }
        }
        .tint(Theme.pine)
        // A loop link (inloop://project/…), the tour or a fixture run opens a loop on Today.
        .onChange(of: model.path) { _, path in if !path.isEmpty { tab = .today } }
        // A link to a loop already open on Today leaves the path as it was: switch here too.
        .onOpenURL { url in if url.host() == "project" { tab = .today } }
        .animation(.spring(duration: 0.35), value: model.meetingOpen)
        // A charter edit made while the Mac slept goes when it's back, from whichever tab the
        // loop was opened in (the Loops tab may never have been shown).
        .task(id: model.online) { if model.online { await CharterPending.shared.send(model) } }
        .fullScreenCover(isPresented: $model.meetingOpen) {
            MeetingContainer(appScheme: scheme)
        }
        .sheet(item: $model.answering) { item in
            AnswerSheet(question: item)
        }
        // ADR-070: the pre-meeting check, before iOS's prompts could land on a live meeting.
        .sheet(item: $model.preJoin, onDismiss: { model.preJoinDismissed() }) { PreJoinCheck(check: $0) }
        // Today's "Get ready" hint opens You › Ready for meetings.
        .onChange(of: model.readyPageOpen, initial: true) { _, open in if open { tab = .you } }
        // Settings are the You tab (preview v5): what asked for the old sheet lands there.
        .onChange(of: model.settingsOpen, initial: true) { _, open in
            if open { tab = .you; model.settingsOpen = false }
        }
        // ios-save (ADR-057): the Save sheet.
        .sheet(item: $model.saving) { AppSaveSheet(request: $0) }
        // ADR-069: a brain dump, from Today or You.
        .sheet(item: $model.brainDump) { BrainDumpSheet(open: $0) }
        .sheet(isPresented: Binding(get: { model.joining != nil }, set: { if !$0 { model.joining = nil } })) {
            JoinSheet()
        }
    }
}

/// What floats over every tab, above the tab bar: the call, minimized (it stays through the
/// wrap-up too, with the rating and the After card behind it), and "Saved" once a save is kept.
/// An inset, not an overlay, so every list can still scroll its last row clear of the call.
private struct FloatingCall: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.joined, !model.meetingOpen, let m = model.state.meeting {
                    MeetingPill(meeting: m)
                        .padding(.horizontal, 16).padding(.bottom, 8)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .overlay(alignment: .bottom) {
                if let toast = model.savedToast, model.saving == nil {
                    SavedToastView(toast: toast)
                        .padding(.horizontal, 16)
                        .padding(.bottom, model.joined && !model.meetingOpen ? 84 : 12)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
    }
}

extension View {
    fileprivate func floatingCall() -> some View { modifier(FloatingCall()) }
}

// MARK: - The tab glyphs

/// A tab's glyph and name. The glyphs are drawn in the identity, not SF Symbols: the Open O for
/// Today, stacked loops, a pinned card, a person. Unselected they're plain templates the tab bar
/// greys; selected they're drawn in pine with the amber dot, the brand's two colours.
private struct TabLabel: View {
    let tab: AppTab
    let selected: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale

    var body: some View {
        Label {
            Text(tab.title)
        } icon: {
            Image(uiImage: TabGlyph.image(tab, selected: selected, dark: scheme == .dark, scale: scale))
        }
        .accessibilityLabel(tab.title)
    }
}

@MainActor
enum TabGlyph {
    static let size: CGFloat = 26
    private static var cache: [String: UIImage] = [:]

    static func image(_ tab: AppTab, selected: Bool, dark: Bool, scale: CGFloat) -> UIImage {
        let key = "\(tab.rawValue)-\(selected)-\(dark)-\(scale)"
        if let hit = cache[key] { return hit }
        let ink: Color = selected ? (dark ? .rgb(0x67b8a4) : .rgb(0x2f6f62)) : .black
        let dot: Color = selected ? (dark ? .rgb(0xe8b03a) : .rgb(0xe0a422)) : .black
        let r = ImageRenderer(content: TabGlyphView(tab: tab, ink: ink, dot: dot, filled: selected).frame(width: size, height: size))
        r.scale = max(scale, 2)
        let base = r.uiImage ?? UIImage()
        // Selected keeps its colours; unselected is a template the tab bar tints grey.
        let img = base.withRenderingMode(selected ? .alwaysOriginal : .alwaysTemplate)
        cache[key] = img
        return img
    }
}

/// The four glyphs, on a 26-point square with a 2-point line, like SF Symbols at tab size.
struct TabGlyphView: View {
    let tab: AppTab
    var ink: Color = Theme.pine
    var dot: Color = Theme.amber
    var filled = false

    var body: some View {
        Canvas { ctx, size in
            let s = min(size.width, size.height)
            let w: CGFloat = s * 0.085
            switch tab {
            case .today: openO(ctx, in: CGRect(x: s * 0.08, y: s * 0.08, width: s * 0.84, height: s * 0.84), line: w * 1.25)
            case .loops: loops(ctx, s: s, line: w)
            case .moodboard: pinnedCard(ctx, s: s, line: w)
            case .you: person(ctx, s: s, line: w)
            }
        }
    }

    /// The Open O: the ring with its break at half past one, and the dot in the break.
    private func openO(_ ctx: GraphicsContext, in r: CGRect, line: CGFloat) {
        let d = r.width
        let rc = (d - line) / 2
        let c = CGPoint(x: r.midX, y: r.midY)
        let dotD = line * 1.35
        let gap = dotD / 2 + line / 2 + line * 0.55
        let half = 2 * asin(min(1, gap / (2 * rc))) * 180 / .pi
        var p = Path()
        p.addArc(center: c, radius: rc, startAngle: .degrees(OpenO.theta + half - 90),
                 endAngle: .degrees(OpenO.theta - half + 270), clockwise: false)
        ctx.stroke(p, with: .color(ink), style: StrokeStyle(lineWidth: line, lineCap: .round))
        let t = OpenO.theta * .pi / 180
        let dc = CGPoint(x: c.x + rc * sin(t), y: c.y - rc * cos(t))
        ctx.fill(Path(ellipseIn: CGRect(x: dc.x - dotD / 2, y: dc.y - dotD / 2, width: dotD, height: dotD)), with: .color(dot))
    }

    /// Stacked loops: one ring behind, cut where the Open O in front crosses it.
    private func loops(_ ctx: GraphicsContext, s: CGFloat, line: CGFloat) {
        let back = CGRect(x: s * 0.36, y: s * 0.06, width: s * 0.58, height: s * 0.58)
        let front = CGRect(x: s * 0.06, y: s * 0.36, width: s * 0.58, height: s * 0.58)
        ctx.drawLayer { l in
            l.stroke(Path(ellipseIn: back.insetBy(dx: line / 2, dy: line / 2)), with: .color(ink.opacity(filled ? 0.55 : 1)),
                     style: StrokeStyle(lineWidth: line))
            // Knock the back ring out round the front one, so they read as stacked.
            l.blendMode = .clear
            l.stroke(Path(ellipseIn: front.insetBy(dx: line / 2, dy: line / 2)), with: .color(.black), style: StrokeStyle(lineWidth: line * 3))
            l.fill(Path(ellipseIn: front), with: .color(.black))
        }
        openO(ctx, in: front, line: line * 1.1)
    }

    /// A card pinned to the board, a little askew, with the pin's head in amber.
    private func pinnedCard(_ ctx: GraphicsContext, s: CGFloat, line: CGFloat) {
        var c = ctx
        c.translateBy(x: s / 2, y: s / 2 + s * 0.03)
        c.rotate(by: .degrees(-7))
        let card = CGRect(x: -s * 0.33, y: -s * 0.36, width: s * 0.66, height: s * 0.74)
        let shape = Path(roundedRect: card, cornerRadius: s * 0.09, style: .continuous)
        if filled { c.fill(shape, with: .color(ink.opacity(0.16))) }
        c.stroke(shape, with: .color(ink), style: StrokeStyle(lineWidth: line, lineJoin: .round))
        // Two lines of the picture's caption.
        var lines = Path()
        lines.move(to: CGPoint(x: card.minX + s * 0.13, y: card.maxY - s * 0.25))
        lines.addLine(to: CGPoint(x: card.maxX - s * 0.13, y: card.maxY - s * 0.25))
        lines.move(to: CGPoint(x: card.minX + s * 0.13, y: card.maxY - s * 0.13))
        lines.addLine(to: CGPoint(x: card.minX + s * 0.36, y: card.maxY - s * 0.13))
        c.stroke(lines, with: .color(ink), style: StrokeStyle(lineWidth: line * 0.85, lineCap: .round))
        // The pin, through the top edge: a clear ring of paper round it so it sits on top.
        let pinD = s * 0.24
        let pin = CGRect(x: -pinD / 2, y: card.minY - pinD * 0.42, width: pinD, height: pinD)
        var cut = c
        cut.blendMode = .clear
        cut.fill(Path(ellipseIn: pin.insetBy(dx: -line * 0.8, dy: -line * 0.8)), with: .color(.black))
        c.fill(Path(ellipseIn: pin), with: .color(dot))
    }

    /// A person: a head and shoulders, with nothing extra.
    private func person(_ ctx: GraphicsContext, s: CGFloat, line: CGFloat) {
        let head = CGRect(x: s * 0.34, y: s * 0.1, width: s * 0.32, height: s * 0.32)
        var body = Path()
        body.move(to: CGPoint(x: s * 0.14, y: s * 0.9))
        body.addCurve(to: CGPoint(x: s * 0.86, y: s * 0.9),
                      control1: CGPoint(x: s * 0.16, y: s * 0.5), control2: CGPoint(x: s * 0.84, y: s * 0.5))
        if filled {
            ctx.fill(Path(ellipseIn: head), with: .color(ink))
            var closed = body
            closed.closeSubpath()
            ctx.fill(closed, with: .color(ink.opacity(0.16)))
            ctx.stroke(body, with: .color(ink), style: StrokeStyle(lineWidth: line, lineCap: .round))
            // The amber dot: you, in the brand's two colours.
            let d = s * 0.17
            ctx.fill(Path(ellipseIn: CGRect(x: s * 0.78 - d / 2, y: s * 0.2 - d / 2, width: d, height: d)), with: .color(dot))
        } else {
            ctx.stroke(Path(ellipseIn: head.insetBy(dx: line / 2, dy: line / 2)), with: .color(ink), style: StrokeStyle(lineWidth: line))
            ctx.stroke(body, with: .color(ink), style: StrokeStyle(lineWidth: line, lineCap: .round))
        }
    }
}
