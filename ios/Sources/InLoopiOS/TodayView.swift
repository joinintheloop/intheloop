import InLoopKit
import SwiftUI

/// Today (ios-today, ADR-045's Oct 31 addendum): the Mac's Home on a phone. A sage hero for
/// what's live or next, then what needs you, your loops as cards, the moodboard and the week.
/// Calm: one colour field, Figtree for titles, paper cards under it.
///
/// "New loop" is in Your loops' header and in the hero when there are no loops yet; "Moodboards"
/// in the Moodboard section's header, and its tiles open the board (`TodayActions`, preview v5).
/// Settings are the You tab's: Today has no gear.
struct TodayView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ScrollViewReader { proxy in
        ScrollView {
            VStack(alignment: .leading, spacing: 30) {
                VStack(alignment: .leading, spacing: 16) {
                    TodayHeader()
                    if let notice = model.notice {
                        HStack(alignment: .top, spacing: 8) {
                            Text(notice).font(.footnote).foregroundStyle(Theme.ink2)
                            Spacer(minLength: 0)
                            Button { model.notice = nil } label: {
                                Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                            }
                            .accessibilityLabel("Dismiss")
                        }
                        .card(padding: 12)
                    }
                    TodayHero()
                    // ADR-069: one slim card under the hero, quieter than it.
                    BrainDumpEntry()
                }
                ForYou()
                // One tip at a time (ADR-066): getting ready for meetings first, then the share sheet.
                TodayTip()
                YourLoops()
                MoodboardPeek()
                if let home = model.state.home?.value, !home.calendar.isEmpty {
                    TodaySection(title: "This week") {
                        WeekStrip(entries: home.calendar, now: model.now)
                    }
                }
                Color.clear.frame(height: 1).id("end")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .scrollIndicators(.hidden)
        // Nothing scrolls under the clock: the status bar gets the paper behind it. The list
        // still runs under the home indicator, like Mail, rather than stopping short of it.
        .overlay(alignment: .top) {
            Color.clear.frame(height: 0).background(Theme.paper.ignoresSafeArea(edges: .top))
        }
        .task(id: model.state.home?.rev) {
            if model.launch.scrollToEnd, model.state.home != nil { proxy.scrollTo("end", anchor: .bottom) }
            // ADR-069: whether a brain dump is waiting for its review.
            await model.outer.refresh(model)
        }
        }
        .background(Theme.paper.ignoresSafeArea())
        .refreshable { await model.refreshAll() }
        .navigationTitle("Today")
        .toolbar(.hidden, for: .navigationBar)
    }
}

/// The date, "Today" in Figtree and Save to moodboard, then where the Mac is. Settings are the
/// You tab (preview v5): the gear that opened the old Settings sheet went with it.
struct TodayHeader: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                Text(model.now.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                // Save beside the title where it fits; under it on a small screen or with big text.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .center, spacing: 10) {
                        title
                        Spacer(minLength: 0)
                        save
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        title
                        save
                    }
                }
            }
            ConnectionLine()
        }
    }

    private var title: some View {
        Text("Today").font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
    }

    /// ios-save (ADR-057): a photo, a link or a note, for a moodboard. Said in full, with a pin:
    /// "Save" alone didn't say where it went (the owner, Oct 31).
    @ViewBuilder private var save: some View {
        if model.macTakesSaves != false {
            SaveMenu {
                // A bar button, like Mail's: labelled, pine, no fill, so it doesn't compete with the hero.
                Label("Save to moodboard", systemImage: "pin.fill")
                    .font(.subheadline.weight(.semibold))
                    .multilineTextAlignment(.leading)
                    .frame(minHeight: 44)
                    .foregroundStyle(Theme.pine)
                    .contentShape(.rect)
            }
            .accessibilityIdentifier("save-menu")
            .accessibilityHint("A photo, link or note for Claude to look at before it makes anything")
        }
    }
}

/// A section of Today: its title in Figtree, a count when something needs you, a line under
/// it, and an accessory at the end of the title row (where "New loop" and "Moodboards" go).
struct TodaySection<Accessory: View, Content: View>: View {
    let title: String
    var count: Int? = nil
    var subtitle: String? = nil
    @ViewBuilder var accessory: () -> Accessory
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title).font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    if let count, count > 0 {
                        Text("\(count)")
                            .font(.caption.weight(.bold).monospacedDigit())
                            .foregroundStyle(Theme.amberInk)
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Theme.amberSoft, in: .capsule)
                            .accessibilityLabel("\(count) need you")
                    }
                    Spacer(minLength: 0)
                    accessory()
                }
                if let subtitle {
                    Text(subtitle).font(.subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            content()
        }
    }
}

extension TodaySection where Accessory == EmptyView {
    init(title: String, count: Int? = nil, subtitle: String? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.init(title: title, count: count, subtitle: subtitle, accessory: { EmptyView() }, content: content)
    }
}

// MARK: The hero

/// What's live or next, on the one colour field: Claude's deep sage, lit from the top left, with
/// the Open O big and faint in the top right corner. Its dot is amber when it's your moment (a
/// meeting on, or Claude ready for you) and pale while Claude works, when the loop turns. As on
/// the Mac's Home (`.nextup` in styles.css).
struct TodayHero: View {
    @Environment(AppModel.self) private var model
    @Environment(\.todayActions) private var actions

    private enum Shown {
        case live(LiveMeeting)
        case loop(LoopSummary)
        case waiting   // no Today from the Mac yet
        case noLoops

        var isLoop: Bool { if case .loop = self { true } else { false } }
    }

    var body: some View {
        let shown = self.shown
        VStack(alignment: .leading, spacing: 12) {
            chips(shown)
                .padding(.trailing, 40) // the dot's corner
            Text(title(shown))
                .font(Theme.heading(.largeTitle))
                .foregroundStyle(Theme.onField)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let story = story(shown) {
                Text(story)
                    .font(.body).foregroundStyle(Theme.onField2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if case let .loop(loop) = shown, loop.state == .building, let p = loop.progress, p.total > 0 {
                ProgressBar(value: p.done / p.total, track: .white.opacity(0.14),
                            fill: LinearGradient(colors: [.rgb(0x67b8a4), .rgb(0xa6e0cf)], startPoint: .leading, endPoint: .trailing))
                    .accessibilityLabel("\(Int(p.done)) of \(Int(p.total)) tasks done")
            }
            if case let .loop(loop) = shown, loop.state == .ready, let sections = loop.prepared?.sections, !sections.isEmpty {
                Text("\(Text("Agenda").fontWeight(.semibold).foregroundStyle(Theme.onField))  \(sections.joined(separator: " · "))")
                    .font(.footnote).foregroundStyle(Theme.onField2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            buttons(shown).padding(.top, 4)
            if case let .loop(loop) = shown, loop.state == .ready, !model.online {
                // ADR-074: why Meet now isn't here, and a way into what fixes it.
                ReachFieldLine(lead: "Meet now runs on your Mac.")
            }
        }
        .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background { HeroField(moment: isMoment(shown), working: isWorking(shown)) }
        .clipShape(.rect(cornerRadius: 26, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(.white.opacity(0.08), lineWidth: 1))
        .shadow(color: Color.rgb(0x13302a).opacity(0.28), radius: 18, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("today-hero")
        // ADR-092: what's new for meetings, before the meeting where it's used.
        .claudeTip(.todayScreenLive, when: model.isPaired && shown.isLoop)
    }

    // MARK: What it shows

    private var shown: Shown {
        if let m = model.state.meeting, m.project != nil, !m.ended { return .live(m) }
        guard let home = model.state.home?.value else { return .waiting }
        if home.loops.isEmpty { return .noLoops }
        if let next = nextLoop { return .loop(next) }
        // Nothing booked: the loop with the most going on.
        let loops = model.state.loopsByNext
        let busy = loops.first { $0.state == .ready } ?? loops.first { $0.state == .building || $0.state == .planning }
        return .loop(busy ?? loops[0])
    }

    /// The soonest loop with a meeting still to come.
    private var nextLoop: LoopSummary? {
        model.state.loopsByNext.first { ($0.next ?? .distantPast) > model.now.addingTimeInterval(-30 * 60) }
    }

    private func isMoment(_ s: Shown) -> Bool {
        switch s {
        case .live: true
        case let .loop(l): l.state == .ready
        default: false
        }
    }

    private func isWorking(_ s: Shown) -> Bool {
        if case let .loop(l) = s { return l.state == .building || l.state == .planning }
        return false
    }

    private func title(_ s: Shown) -> String {
        switch s {
        case let .live(m): m.title ?? model.state.loop(m.project ?? "")?.title ?? "Your loop"
        case let .loop(l): l.title
        case .waiting: "Your loops"
        case .noLoops: "Start your first loop"
        }
    }

    private func story(_ s: Shown) -> String? {
        switch s {
        case let .live(m):
            if m.ask != nil { return "Claude has a question for you." }
            if let stage = m.stage { return "Showing \(stage.headline.lowercasedFirst)." }
            return "Claude is getting ready."
        case let .loop(l):
            switch l.state {
            case .ready: return l.prepared?.story ?? "\(Words.status(l)) to show you."
            case .building:
                if let c = l.progress?.current, !c.isEmpty { return "Claude is building the \(c.lowercasedFirst)." }
                return "Claude is building."
            case .planning: return "Claude is planning what to show you."
            case .inMeeting: return "A meeting is on."
            default: return l.goal.isEmpty ? nil : l.goal
            }
        case .waiting:
            return "They show here once your Mac answers."
        case .noLoops:
            return "Tell Claude what you want to work on. It shows up here, with your meetings, and the work runs on your Mac."
        }
    }

    // MARK: The chips

    @ViewBuilder private func chips(_ s: Shown) -> some View {
        // Side by side, onto a second line when they don't fit.
        FlowLayout(spacing: 8, lineSpacing: 8) { chipViews(s) }
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func chipViews(_ s: Shown) -> some View {
        switch s {
        case let .live(m):
            HeroChip(tone: .soft) {
                Circle().fill(Theme.red).frame(width: 7, height: 7)
                Text("Live")
                if let start = m.startedAt {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        let sec = max(0, Int(ctx.date.addingTimeInterval(model.clockOffset).timeIntervalSince(start)))
                        Text(String(format: "%d:%02d", sec / 60, sec % 60)).monospacedDigit().foregroundStyle(Theme.onField2)
                    }
                }
            }
            if let chip = model.state.loop(m.project ?? "")?.modeChip { HeroChip(tone: .outline) { Text(chip) } }
        case let .loop(l):
            switch l.state {
            case .ready:
                // One amber on the field: the mark's dot, and this chip's.
                HeroChip(tone: .soft) { Circle().fill(Theme.amber).frame(width: 7, height: 7); Text("Ready") }
            case .building, .planning:
                HeroChip(tone: .soft) {
                    OpenOMark(size: 13, look: .working, arc: .rgb(0x9fdcc9), dot: .rgb(0x9fdcc9))
                    Text(l.state == .building ? "Building" : "Planning")
                }
            case .inMeeting:
                HeroChip(tone: .soft) { Circle().fill(Theme.red).frame(width: 6, height: 6); Text("In a meeting") }
            default:
                HeroChip(tone: .soft) { Circle().fill(Theme.onField2).frame(width: 6, height: 6); Text(l.next == nil ? "No meeting booked" : "Up next") }
            }
            if let next = l.next {
                Text(Words.when(next, now: model.now)).font(.footnote.weight(.medium)).foregroundStyle(Theme.onField2)
            }
            if let chip = l.modeChip { HeroChip(tone: .outline) { Text(chip) } }
        case .waiting, .noLoops:
            HeroChip(tone: .soft) { OpenOMark(size: 13, arc: Theme.onField, dot: Theme.amber); Text("In the Loop") }
        }
    }

    // MARK: The buttons

    @ViewBuilder private func buttons(_ s: Shown) -> some View {
        switch s {
        case .live:
            Button { model.openLiveMeeting() } label: {
                Label(model.joined ? "Back to the meeting" : "Join", systemImage: "video.fill")
            }
            .buttonStyle(FieldButtonStyle(primary: true))
            .accessibilityHint(model.joined ? "Opens the meeting" : "Joins the meeting")
        case let .loop(l):
            let canMeet = l.state == .ready && model.online && (model.state.meeting?.ended ?? true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { loopButtons(l, canMeet: canMeet) }
                VStack(spacing: 10) { loopButtons(l, canMeet: canMeet) }
            }
        case .noLoops:
            Button { actions.newLoop() } label: { Label("New loop", systemImage: "plus") }
                .buttonStyle(FieldButtonStyle(primary: true))
                .accessibilityIdentifier("today-new-loop")
                .accessibilityHint("Pick what it starts from and how Claude works with you")
        case .waiting:
            EmptyView()
        }
    }

    @ViewBuilder private func loopButtons(_ l: LoopSummary, canMeet: Bool) -> some View {
        if canMeet {
            Button { Task { await model.startMeeting(l) } } label: {
                Label("Meet now", systemImage: "video.fill")
            }
            .buttonStyle(FieldButtonStyle(primary: true))
            .accessibilityHint("Starts the meeting on your Mac and takes it here")
        }
        Button { model.path.append(.loop(l.name)) } label: {
            Text(l.state == .ready ? "What's ready" : "Open loop")
        }
        .buttonStyle(FieldButtonStyle(primary: !canMeet))
    }
}

/// A chip on the field: amber for your moment, a soft fill for Claude's state, an outline for
/// the role.
struct HeroChip<Content: View>: View {
    enum Tone { case amber, soft, outline }
    let tone: Tone
    @ViewBuilder var content: () -> Content

    var body: some View {
        HStack(spacing: 6) { content() }
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.vertical, 3)
            .foregroundStyle(tone == .amber ? Color.rgb(0x2a1d02) : tone == .outline ? Theme.onField2 : Theme.onField)
            .padding(.horizontal, 10).frame(minHeight: 26)
            .background {
                switch tone {
                case .amber: RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Theme.amber)
                case .soft: RoundedRectangle(cornerRadius: 13, style: .continuous).fill(.white.opacity(0.12))
                case .outline: RoundedRectangle(cornerRadius: 13, style: .continuous).strokeBorder(Theme.fieldLine, lineWidth: 1)
                }
            }
    }
}

/// The hero's field: the sage gradients, an amber glow in the corner when it's your moment, and
/// the Open O, cropped by the top right corner with its dot whole.
struct HeroField: View {
    var moment: Bool
    var working: Bool

    var body: some View {
        ZStack(alignment: .topTrailing) {
            LinearGradient(colors: [Theme.field, Theme.fieldDeep], startPoint: .topLeading, endPoint: .bottomTrailing)
            RadialGradient(colors: [Theme.fieldLit.opacity(0.8), .clear], center: .topLeading, startRadius: 0, endRadius: 320)
            RadialGradient(colors: [.black.opacity(0.22), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 300)
            if moment {
                RadialGradient(colors: [Theme.amber.opacity(0.28), .clear], center: UnitPoint(x: 0.9, y: 0.05), startRadius: 0, endRadius: 170)
            }
            // 160 pt: its dot (about 40 pt) sits whole in the corner, 28 pt in and 32 pt down.
            OpenOMark(size: 160, look: working ? .working : .rest, arc: Theme.onField.opacity(0.09),
                      dot: moment ? Theme.amber : Theme.onField.opacity(0.18), period: 40)
                .shadow(color: moment ? Color.rgb(0xe8b03a).opacity(0.5) : .clear, radius: 12)
                .offset(x: 6, y: -2)
        }
        .accessibilityHidden(true)
    }
}

/// Buttons on the field: paper for the main one (the brightest thing there), an outline beside it.
struct FieldButtonStyle: ButtonStyle {
    var primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(primary ? Theme.fieldDeep : Theme.onField)
            .frame(maxWidth: .infinity, minHeight: 48)
            .padding(.horizontal, 14)
            .background {
                if primary {
                    Capsule().fill(Theme.onField.opacity(configuration.isPressed ? 0.85 : 1))
                } else {
                    Capsule().fill(.white.opacity(configuration.isPressed ? 0.12 : 0))
                    Capsule().strokeBorder(Theme.fieldLine, lineWidth: 1)
                }
            }
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Views side by side, wrapping onto the next line when the row is full (the hero's chips).
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = arrange(subviews, width: proposal.width ?? .infinity)
        let width = lines.map { $0.width }.max() ?? 0
        let height = lines.map(\.height).reduce(0, +) + lineSpacing * CGFloat(max(0, lines.count - 1))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for line in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for (i, size) in line.items {
                subviews[i].place(at: CGPoint(x: x, y: y + (line.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += line.height + lineSpacing
        }
    }

    private struct Line {
        var items: [(Int, CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Line] {
        var lines: [Line] = [Line()]
        for (i, view) in subviews.enumerated() {
            var size = view.sizeThatFits(.unspecified)
            // Wider than the row on its own: it gets the row and wraps inside.
            if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            let used = lines[lines.count - 1].width
            if !lines[lines.count - 1].items.isEmpty, used + spacing + size.width > width { lines.append(Line()) }
            var line = lines.removeLast()
            line.width += (line.items.isEmpty ? 0 : spacing) + size.width
            line.height = max(line.height, size.height)
            line.items.append((i, size))
            lines.append(line)
        }
        return lines
    }
}

/// A thin rounded bar: how far a build has got.
struct ProgressBar<Fill: ShapeStyle>: View {
    var value: Double
    var track: Color
    var fill: Fill

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                Capsule().fill(fill).frame(width: max(6, g.size.width * min(1, max(0, value))))
            }
        }
        .frame(height: 6)
        .accessibilityElement()
    }
}

/// Where the Mac is, in one honest line: connected, or why not and the one step that fixes it
/// (ADR-074). Out of reach, the line opens "Can't reach your Mac".
struct ConnectionLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let advice = model.reach {
            ReachButton(autoOpen: model.launch.show == .reach) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    dot.alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(advice.headline).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(advice.short).font(.footnote).foregroundStyle(Theme.ink3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
                }
                .accessibilityElement(children: .combine)
            }
        } else {
            line
        }
    }

    private var line: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            dot.alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
            VStack(alignment: .leading, spacing: 2) {
                // Connected is the usual case: said quietly. Anything else is said plainly.
                Text(primary).font(model.online ? .footnote.weight(.medium) : .subheadline.weight(.semibold))
                    .foregroundStyle(model.online ? Theme.ink2 : Theme.ink)
                if let secondary { Text(secondary).font(.footnote).foregroundStyle(Theme.ink3) }
            }
            Spacer(minLength: 0)
            // The Mac has forgotten this phone: the way back is here, not in Settings.
            if forgotten {
                Button("Pair again") { Task { await model.unpair() } }
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.bordered).buttonBorderShape(.capsule)
                    .tint(Theme.pine)
                    .accessibilityHint("Forgets this Mac here, so you can scan its code again")
            }
        }
        .accessibilityElement(children: forgotten ? .contain : .combine)
    }

    private var forgotten: Bool {
        if case .offline(_, .unpaired) = model.state.connection { return true }
        return false
    }

    @ViewBuilder private var dot: some View {
        switch model.state.connection {
        case .online: Circle().fill(Theme.pine).frame(width: 8, height: 8)
        case .offline(_, .asleep): Circle().fill(Theme.ink3.opacity(0.5)).frame(width: 8, height: 8)
        case .connecting: Circle().fill(Theme.ink3.opacity(0.5)).frame(width: 8, height: 8)
        default: Circle().strokeBorder(Theme.ink3, lineWidth: 1.5).frame(width: 8, height: 8)
        }
    }

    /// With Connect set up the line also says which way the phone reached the Mac. Out of reach
    /// (unreachable, asleep) is `ReachAdvice`'s; these are the cases with their own words.
    private var primary: String {
        switch model.state.connection {
        case .online(_, .cloud): "Connected · away"
        case .online: model.connect == nil ? "Connected to \(model.macName)" : "Connected · same Wi-Fi"
        case .connecting: "Finding \(model.macName)"
        case let .offline(since, reason):
            switch reason {
            case .unreachable: "Can\u{2019}t reach \(model.macName)"
            case .unpaired: "\(model.macName) doesn't know this phone anymore"
            case .incompatible: "\(model.macName) needs an update"
            case .asleep: "\(model.macName) asleep since \(Words.since(since, now: model.now))"
            case .removed: "\(model.macName) is away"
            }
        case .unpaired: "Not paired"
        }
    }

    private var secondary: String? {
        let seen = model.state.home.map { "Showing what you saw \(Words.ago($0.receivedAt, now: model.now))" }
        switch model.state.connection {
        case .online(_, .cloud): return "\(model.macName), through Connect"
        case .online: return model.connect == nil ? nil : model.macName
        case .connecting: return seen
        case let .offline(_, reason):
            switch reason {
            case .unreachable: return seen
            case .unpaired: return "Pair again, then scan the code in your Mac's settings."
            case let .incompatible(m): return m
            case .asleep: return "Showing what it last shared · notes wait for it"
            case .removed: return "Connect is off for this iPhone. Pair again on your Mac's Wi-Fi."
            }
        case .unpaired: return nil
        }
    }
}

/// A card that gives a little under your thumb.
struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.92 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

extension String {
    var lowercasedFirst: String {
        guard let f = first, !(dropFirst().first?.isUppercase ?? false) else { return self }
        return f.lowercased() + dropFirst()
    }
}
