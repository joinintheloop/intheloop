import InLoopKit
import SwiftUI

/// The Loops tab (ADR-067, docs/phone/PARITY.md): every loop as a card that says where it is,
/// how Claude works on it, when you next meet and what Claude is doing now, with its sub-loops
/// nested under it, and + New loop at the top. A tap opens the loop.
struct LoopsTab: View {
    @Environment(AppModel.self) private var model
    @State private var newLoop = false
    /// A loop opened from code: the one just made, or a screenshot run's.
    @State private var opened: LoopLink?
    /// The work library opened from code (a screenshot run's).
    @State private var library: WorkLibraryLink?

    var body: some View {
        ScrollViewReader { proxy in
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header
                if let notice = model.notice {
                    Text(notice).font(.footnote).foregroundStyle(Theme.ink2).card(padding: 12)
                }
                if model.state.home == nil {
                    LoopsLoading()
                } else if groups.isEmpty {
                    EmptyLoops { newLoop = true }
                } else {
                    // ADR-084: every loop's work, searchable, one tap from the loops.
                    if model.state.home?.value.loops.contains(where: { $0.workCount > 0 }) ?? false {
                        WorkSearchRow()
                    }
                    ForEach(groups, id: \.loop.name) { g in
                        LoopsTabCard(loop: g.loop, parts: g.parts).id(g.loop.name)
                    }
                    NewLoopTile { newLoop = true }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .scrollIndicators(.hidden)
        // Screenshots (`INLOOP_LOOPS_SCROLL=<loop>`): start with that loop's card at the top.
        .task(id: groups.count) {
            guard let to = LoopShot.value("INLOOP_LOOPS_SCROLL"), groups.contains(where: { $0.loop.name == to }) else { return }
            try? await Task.sleep(for: .milliseconds(500))
            proxy.scrollTo(to, anchor: .top)
        }
        }
        .overlay(alignment: .top) {
            Color.clear.frame(height: 0).background(Theme.paper.ignoresSafeArea(edges: .top))
        }
        .background(Theme.paper.ignoresSafeArea())
        .refreshable { await model.refresh(.home) }
        .navigationTitle("Loops")
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(for: LoopLink.self) { LoopDetailView(name: $0.name, fresh: $0.fresh) }
        .navigationDestination(item: $opened) { LoopDetailView(name: $0.name, fresh: $0.fresh) }
        .navigationDestination(for: WorkLibraryLink.self) { WorkLibraryView(start: $0.query) }
        .navigationDestination(item: $library) { WorkLibraryView(start: $0.query) }
        .fullScreenCover(isPresented: $newLoop) {
            NewLoopSheet { loop, next in
                opened = LoopLink(name: loop.name, fresh: true)
                if next == .meetNow { model.startFirstMeeting(loop) }
            }
        }
        // The catalog for New loop, ready before it's tapped (and cached for a sleeping Mac).
        .task(id: model.online) { if model.online, model.state.catalog == nil { await model.refresh(.catalog) } }
        .task {
            switch NewLoopLaunch.current.open {
            case .newLoop: newLoop = true
            case let .loop(name): opened = LoopLink(name: name, fresh: NewLoopLaunch.current.fresh)
            case let .library(query): library = WorkLibraryLink(query: query)
            case nil: break
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .center, spacing: 12) {
                        title
                        Spacer(minLength: 0)
                        NewLoopButton { newLoop = true }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        title
                        NewLoopButton { newLoop = true }
                    }
                }
                Text(summary).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink3)
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            }
            if !model.online { ConnectionLine() }
        }
    }

    private var title: some View {
        Text("Loops").font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
            .accessibilityAddTraits(.isHeader)
    }

    private var summary: String {
        let loops = model.state.home?.value.loops ?? []
        guard !loops.isEmpty else { return "Your work with Claude" }
        let ready = loops.filter { $0.state == .ready }.count
        let building = loops.filter { $0.state == .building }.count
        var bits = [Words.plural(loops.count, "loop")]
        if ready > 0 { bits.append("\(ready) ready for you") } else if building > 0 { bits.append("\(building) building") }
        return bits.joined(separator: " · ")
    }

    /// Top-level loops, soonest meeting first, each with its sub-loops. A sub-loop whose loop
    /// isn't in the list stands on its own.
    private var groups: [(loop: LoopSummary, parts: [LoopSummary])] {
        let all = model.state.loopsByNext
        let names = Set(all.map(\.name))
        let top = all.filter { $0.parent == nil || !names.contains($0.parent!) }
        return top.map { t in (t, all.filter { $0.parent == t.name }) }
    }
}

/// A loop to open in the Loops tab. `fresh`: just made here, so its page leads with the first meeting.
struct LoopLink: Hashable, Identifiable {
    let name: String
    var fresh = false
    var id: String { name }
}

/// + New loop: the tab's one pine button.
struct NewLoopButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("New loop", systemImage: "plus")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.onPine)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .background(Theme.pine, in: .capsule)
                .contentShape(.capsule)
                .fixedSize()
        }
        .buttonStyle(PressableStyle())
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityIdentifier("new-loop")
        .accessibilityHint("Pick what it starts from and how Claude works with you")
    }
}

// MARK: - A loop's card

/// One loop: its picture and state, its name and goal, its role and status, then when you meet
/// next and what Claude is doing now. Its sub-loops sit inside the card, under a hairline.
struct LoopsTabCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var type
    let loop: LoopSummary
    var parts: [LoopSummary] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            NavigationLink(value: LoopLink(name: loop.name)) {
                VStack(alignment: .leading, spacing: 14) {
                    // Big text: the picture goes above the name, so the name has the width.
                    let head = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                        : AnyLayout(HStackLayout(alignment: .top, spacing: 14))
                    head {
                        LoopsTabMonogram(loop: loop, size: 46)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(loop.title).font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                            if !loop.goal.isEmpty {
                                Text(loop.goal).font(.subheadline).foregroundStyle(Theme.ink2)
                                    .lineLimit(type.isAccessibilitySize ? 4 : 2).multilineTextAlignment(.leading)
                            }
                        }
                        if !type.isAccessibilitySize {
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.7))
                                .padding(.top, 6)
                        }
                    }
                    LoopChips(loop: loop)
                    LoopFacts(loop: loop)
                }
                .padding(16)
                .contentShape(.rect)
            }
            .buttonStyle(PressableStyle())
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens the loop")
            // ADR-091: another Mac did the work ("done on Sam's Mac"), with Catch up and Dismiss.
            if let card = model.elsewhere(loop) {
                ElsewhereCard(loop: loop, card: card, compact: true)
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.pineSoft.opacity(0.35))
                    .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
            }
            if !parts.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    Text("PARTS")
                        .font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
                        .padding(.leading, 76).padding(.top, 12).padding(.bottom, 2)
                    ForEach(parts) { p in SubLoopRow(loop: p) }
                }
                .padding(.bottom, 6)
                .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1).padding(.leading, 76) }
            }
        }
        .background(Theme.card, in: .rect(cornerRadius: 20, style: .continuous))
        .clipShape(.rect(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.05), radius: 12, y: 6)
    }
}

/// A sub-loop, inside its loop's card: a thread down the left, its picture, name and what's on.
private struct SubLoopRow: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary

    var body: some View {
        NavigationLink(value: LoopLink(name: loop.name)) {
            HStack(spacing: 12) {
                LoopsTabMonogram(loop: loop, size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(loop.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.leading)
                    Text(LoopWords.doing(loop, now: model.now).text).font(.footnote).foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.7))
            }
            // Under the loop's name: a part sits inside its loop.
            .padding(.leading, 76).padding(.trailing, 16).padding(.vertical, 8)
            .frame(minHeight: 48)
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(loop.title), part of this loop. \(LoopWords.doing(loop, now: model.now).text)")
    }
}

/// The loop's picture (ADR-080), with its state as a dot in the corner (the Mac's sidebar).
struct LoopsTabMonogram: View {
    let loop: LoopSummary
    var size: CGFloat = 44

    var body: some View {
        LoopVisualTile(loop: loop, size: size)
            .overlay(alignment: .bottomTrailing) {
                Circle().fill(LoopWords.dot(loop))
                    .frame(width: size * 0.3, height: size * 0.3)
                    .overlay(Circle().strokeBorder(Theme.card, lineWidth: size * 0.06))
                    .offset(x: size * 0.08, y: size * 0.08)
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// The state chip, and for a shared loop (ADR-091) who it's with, as their discs.
private struct LoopChips: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary

    var body: some View {
        let state = LoopWords.state(loop)
        FlowLine(spacing: 6) {
            HStack(spacing: 6) {
                Circle().fill(state.color).frame(width: 7, height: 7)
                Text(state.text).font(.caption.weight(.semibold)).foregroundStyle(state.ink)
            }
            .padding(.horizontal, 9).frame(minHeight: 24)
            .background(state.fill, in: .capsule)
            if model.sharedLoopsOn, let shared = loop.shared, !shared.paused {
                HStack(spacing: 6) {
                    PersonDiscs(people: shared.members, size: 18)
                    Text(SharedWords.with(shared.members)).font(.caption.weight(.semibold)).foregroundStyle(Theme.ink2)
                }
                .padding(.leading, 3).padding(.trailing, 9).frame(minHeight: 24)
                .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Shared loop, \(LoopWords.lower(SharedWords.with(shared.members)))")
            }
        }
    }
}

/// Next meeting, then the role and what Claude is doing now: two quiet lines, and a thin
/// progress bar while Claude builds.
private struct LoopFacts: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary

    var body: some View {
        let doing = LoopWords.doing(loop, now: model.now)
        // A shared loop (ADR-091): someone meeting or building on another Mac, or sync paused.
        let shared = SharedWords.now(loop.shared, on: model.sharedLoopsOn)
        VStack(alignment: .leading, spacing: 6) {
            Label(loop.next.map { Words.when($0, now: model.now) } ?? "No meeting booked", systemImage: "calendar")
                .font(.subheadline).foregroundStyle(loop.next == nil ? Theme.ink3 : Theme.ink2)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Group {
                    if let role = loop.role { LoopGlyph(kind: .role, id: role, size: 16) } else { OpenOMark(size: 14) }
                }
                .frame(width: 20)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                Text(line(doing)).font(.subheadline).foregroundStyle(doing.problem ? Theme.red : Theme.ink2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if loop.state == .building, let p = loop.progress, p.total > 0 {
                ProgressView(value: min(p.done, p.total), total: p.total)
                    .tint(Theme.pine).scaleEffect(y: 0.6)
                    .accessibilityLabel("Built \(Int(p.done)) of \(Int(p.total))")
            }
            if let shared {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Group {
                        if shared.working {
                            OpenOMark(size: 13, look: .working, arc: Theme.pine, dot: Theme.amber)
                        } else {
                            Image(systemName: shared.symbol).font(.footnote)
                        }
                    }
                    .foregroundStyle(shared.problem ? Theme.amberInk : Theme.ink3)
                    .frame(width: 20)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                    Text(shared.text).font(.subheadline).foregroundStyle(Theme.ink2)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier("loop-shared-now")
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// "Employee · Ready to show you 3 changes".
    private func line(_ doing: (text: String, working: Bool, problem: Bool)) -> String {
        guard let role = loop.role, let name = RoleCards.all[role]?.name else { return doing.text }
        return "\(name) · \(doing.text)"
    }
}

/// Chips that wrap onto a second line rather than squeeze.
private struct FlowLine: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.init(width: width, height: nil))
            if x > 0, x + s.width > width { x = 0; y += line + spacing; line = 0 }
            x += s.width + spacing
            line = max(line, s.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.init(width: bounds.width, height: nil))
            if x > bounds.minX, x + s.width > bounds.maxX { x = bounds.minX; y += line + spacing; line = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: .init(s))
            x += s.width + spacing
            line = max(line, s.height)
        }
    }
}

/// The Loops tab's words for a loop: its state as a chip, and what Claude is doing now.
enum LoopWords {
    struct Chip { let text: String; let color: Color; let fill: Color; let ink: Color }

    static func state(_ loop: LoopSummary) -> Chip {
        if loop.lastBuild?.status == "failed" { return Chip(text: "Stopped", color: Theme.red, fill: Theme.red.opacity(0.1), ink: Theme.red) }
        if (loop.openQuestions ?? 0) > 0, loop.state != .inMeeting {
            return Chip(text: "Needs you", color: Theme.amber, fill: Theme.amberSoft, ink: Theme.amberInk)
        }
        switch loop.state {
        case .inMeeting: return Chip(text: "In a meeting", color: Theme.pine, fill: Theme.pineSoft, ink: Theme.pine)
        case .ready: return Chip(text: "Ready", color: Theme.amber, fill: Theme.amberSoft, ink: Theme.amberInk)
        case .building: return Chip(text: "Building", color: Theme.pine, fill: Theme.pineSoft, ink: Theme.pine)
        case .planning: return Chip(text: "Planning", color: Theme.pine, fill: Theme.pineSoft, ink: Theme.pine)
        case .waiting: return Chip(text: "Waiting on you", color: Theme.amber, fill: Theme.amberSoft, ink: Theme.amberInk)
        case .new: return Chip(text: "New", color: Theme.pine, fill: Theme.pineSoft, ink: Theme.pine)
        default: return Chip(text: "Up to date", color: Theme.ink3, fill: Theme.line.opacity(0.6), ink: Theme.ink2)
        }
    }

    /// "Menu page" → "menu page", for the middle of a sentence.
    static func lower(_ t: String) -> String {
        // An acronym stays as it is ("RSVP page").
        if t.count > 1, t.dropFirst().first?.isUppercase == true { return t }
        return t.prefix(1).lowercased() + t.dropFirst()
    }

    static func dot(_ loop: LoopSummary) -> Color {
        if loop.lastBuild?.status == "failed" { return Theme.red }
        switch loop.state {
        case .ready, .waiting: return Theme.amber
        case .building, .planning, .inMeeting: return .rgb(0x67b8a4)
        default: return (loop.openQuestions ?? 0) > 0 ? Theme.amber : .rgb(0xa9b4af)
        }
    }

    /// What Claude is doing on it now, in a line. `working`: Claude is at it (the Open O turns).
    static func doing(_ loop: LoopSummary, now: Date) -> (text: String, working: Bool, problem: Bool) {
        if let b = loop.lastBuild, b.status == "failed" { return (b.text.isEmpty ? "The last build stopped" : b.text, false, true) }
        switch loop.state {
        case .inMeeting: return ("In a meeting with you", true, false)
        case .building:
            if let c = loop.progress?.current, !c.isEmpty { return ("Building the \(lower(c))", true, false) }
            return ("Building", true, false)
        case .planning: return ("Planning your next meeting", true, false)
        case .ready:
            return (loop.changes == 1 ? "Ready to show you 1 change" : "Ready to show you \(loop.changes) changes", false, false)
        case .waiting:
            let q = loop.openQuestions ?? 0
            return (q > 0 ? "Waiting on your answer" : Words.plural(loop.openTasks, "task") + " waiting on you", false, false)
        case .new: return ("Ready for your first meeting", false, false)
        default:
            if (loop.openQuestions ?? 0) > 0 { return ("Has a question for you", false, false) }
            return (loop.next != nil ? "Resting until you meet" : "Resting", false, false)
        }
    }
}

// MARK: - Empty, loading, and the tile at the end

/// No loops yet: the question, on the pine field, with the one button.
private struct EmptyLoops: View {
    let action: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            OpenOMark(size: 40, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
            Text("What do you want to work on?").font(Theme.heading(.title)).foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
            Text("A loop is one piece of work you do with Claude: you meet, Claude works in between, and you see what changed.")
                .font(.subheadline).foregroundStyle(.white.opacity(0.8))
                .fixedSize(horizontal: false, vertical: true)
            Button(action: action) { Label("New loop", systemImage: "plus") }
                .buttonStyle(PineFieldButtonStyle())
                .padding(.top, 4)
        }
        .padding(22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pineField(radius: 24)
    }
}

/// Before the Mac has sent anything: quiet placeholders, not a spinner.
private struct LoopsLoading: View {
    var body: some View {
        VStack(spacing: 14) {
            ForEach(0..<3, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.card)
                    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                    .frame(height: 150)
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityLabel("Loading your loops")
    }
}

/// At the end of the list: another way in, drawn as an empty slot.
private struct NewLoopTile: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                LoopGlyph(kind: .template, id: "open", size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Start another loop").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text("A template, from scratch, or someone’s starting point").font(.footnote).foregroundStyle(Theme.ink3)
                }
                Spacer(minLength: 0)
                Image(systemName: "plus").font(.body.weight(.semibold)).foregroundStyle(Theme.pine)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Theme.pine.opacity(0.35), style: StrokeStyle(lineWidth: 1.5, dash: [5, 5])))
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
    }
}

// MARK: - Screenshot runs

/// `INLOOP_LOOPS=new|new-role|new-step|new-involve|new-review|new-create|new-meet|loop:<name>|fresh:<name>|charter-edit:<name>|library[:<query>]`:
/// open the Loops tab on that screen (with `INLOOP_TAB=loops`, the tab shell's). Fixture runs only.
struct NewLoopLaunch {
    enum Open: Equatable { case newLoop, loop(String), library(String) }
    var open: Open?
    var fresh = false
    var page: NewLoopFlow.Page = .start
    var review = false
    var editCharter = false
    /// Scroll the loop's page to its charter.
    var showCharter = false
    /// Make the loop at once (the end-to-end run through the fixtures' Mac).
    var autoCreate = false
    /// Then take "Start the first meeting" on the page after Create.
    var meetNow = false
    var text: String?

    static let current: NewLoopLaunch = {
        func value(_ k: String) -> String? {
            ProcessInfo.processInfo.environment[k] ?? UserDefaults.standard.string(forKey: k)
        }
        var l = NewLoopLaunch()
        guard value("INLOOP_FIXTURES") == "1", let raw = value("INLOOP_LOOPS") else { return l }
        l.text = value("INLOOP_LOOPS_TEXT")
        switch raw {
        case "new": l.open = .newLoop
        case "new-role": l.open = .newLoop; l.page = .role
        case "new-step": l.open = .newLoop; l.page = .step
        case "new-involve": l.open = .newLoop; l.page = .involve
        case "new-review": l.open = .newLoop; l.review = true
        case "new-create": l.open = .newLoop; l.page = .involve; l.autoCreate = true
        case "new-meet": l.open = .newLoop; l.page = .involve; l.autoCreate = true; l.meetNow = true
        case let s where s.hasPrefix("fresh:"): l.open = .loop(String(s.dropFirst(6))); l.fresh = true
        case let s where s.hasPrefix("charter-edit:"): l.open = .loop(String(s.dropFirst(13))); l.editCharter = true
        case let s where s.hasPrefix("charter:"): l.open = .loop(String(s.dropFirst(8))); l.showCharter = true
        case let s where s.hasPrefix("loop:"): l.open = .loop(String(s.dropFirst(5)))
        case "library": l.open = .library("")
        case let s where s.hasPrefix("library:"): l.open = .library(String(s.dropFirst(8)))
        default: break
        }
        return l
    }()
}
