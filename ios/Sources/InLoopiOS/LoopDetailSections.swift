import InLoopKit
import SwiftUI

// MARK: - Work

/// The shelf as a grid of covers (each piece's first page, as the Mac pictured it), then the
/// notes left for Claude and whether each was built. ADR-084: what's new since the last meeting
/// is marked, and a search finds a piece by name and kind here, and by the words inside on a Mac
/// that searches.
struct LoopWorkSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWork) private var openWork
    let name: String
    let detail: LoopSnapshot?
    @State private var query = ""
    /// The Mac's matches inside this loop's work, and the words they were for.
    @State private var inside: (q: String, hits: [WorkHit])?

    @Environment(\.dynamicTypeSize) private var type
    private var columns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 12), count: type.isAccessibilitySize ? 1 : 2)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            if let work = detail?.work {
                if work.isEmpty, let loop = model.state.loop(name) {
                    // Nothing made yet: what's coming, from the loop's real state (ADR-072).
                    LoopFirstSteps(loop: loop, detail: detail)
                } else if work.isEmpty {
                    EmptyNote(symbol: "square.stack.3d.up", title: "Nothing on the shelf yet",
                              line: "What Claude makes shows here: pages, decks, documents and sheets.")
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        if work.count > 2 { searchField }
                        if trimmed.isEmpty, let line = newLine(work) {
                            Label(line, systemImage: "sparkles").font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.pine)
                                .accessibilityIdentifier("work-new-line")
                        }
                        let shown = filtered(work)
                        if shown.isEmpty {
                            EmptyNote(symbol: "magnifyingglass", title: "Nothing matches",
                                      line: "Nothing in this loop is called \u{201C}\(trimmed)\u{201D}.")
                        }
                        LazyVGrid(columns: columns, alignment: .leading, spacing: 18) {
                            ForEach(shown) { piece in
                                Button { openWork(piece) } label: {
                                    WorkTile(piece: piece, exported: detail?.exports?.first { $0.path == piece.path },
                                             isNew: WorkSearch.isNew(piece.updatedAt, since: lastMeeting),
                                             snippet: snippet(piece))
                                }
                                .buttonStyle(PressableStyle())
                                .accessibilityIdentifier("work-\(piece.path)")
                                .accessibilityHint(piece.kind == "slides" ? "Opens it; swipe through the slides" : "Opens it at phone size")
                            }
                        }
                    }
                    .task(id: "\(trimmed)|\(model.online)") { await searchInside() }
                }
            } else {
                LoadingNote()
            }
            notes
        }
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var lastMeeting: String? { model.state.loop(name)?.lastMeeting }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").font(.subheadline).foregroundStyle(Theme.ink3)
            TextField("Search this loop\u{2019}s work", text: $query)
                .font(.subheadline).submitLabel(.search)
                .autocorrectionDisabled()
                .accessibilityIdentifier("work-search")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.ink3)
                        .frame(minWidth: 28, minHeight: 28)
                }
                .accessibilityLabel("Clear the search")
            }
        }
        .padding(.horizontal, 12).frame(minHeight: 42)
        .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
    }

    /// "3 new since your last meeting", once there's been a meeting.
    private func newLine(_ work: [WorkPiece]) -> String? {
        guard let lastMeeting else { return nil }
        let n = work.filter { WorkSearch.isNew($0.updatedAt, since: lastMeeting) }.count
        return n > 0 ? "\(n) new since your last meeting" : nil
    }

    /// Matches by name and kind at once, then what the Mac found inside, each piece once.
    private func filtered(_ work: [WorkPiece]) -> [WorkPiece] {
        guard !trimmed.isEmpty else { return work }
        var out = WorkSearch.filter(work, query: trimmed, loop: model.state.loop(name)?.title ?? "")
        if let inside, inside.q == trimmed {
            for hit in inside.hits where !out.contains(where: { $0.path == hit.path }) {
                out.append(work.first { $0.path == hit.path } ?? hit.piece)
            }
        }
        return out
    }

    private func snippet(_ p: WorkPiece) -> String? {
        guard let inside, inside.q == trimmed, !trimmed.isEmpty else { return nil }
        return inside.hits.first { $0.path == p.path }?.snippet
    }

    private func searchInside() async {
        guard !trimmed.isEmpty, model.online,
              model.state.home?.value.mac.capabilities?.contains("work-search") ?? false else { return }
        let q = trimmed
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        let args: [JSONValue] = [["query": .string(q), "project": .string(name)]]
        if case let .success(r) = await model.ask(PhoneMethod.workLibrary, args, as: WorkLibraryResult.self), !Task.isCancelled {
            inside = (q, r.items)
        }
    }

    @ViewBuilder private var notes: some View {
        let pending = model.pendingOutbox(for: name)
        let feedback = detail?.feedback ?? []
        if !pending.isEmpty || !feedback.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionLabel(text: "Notes for Claude")
                VStack(spacing: 0) {
                    ForEach(pending) { item in
                        OutboxLine(item: item).padding(14)
                        Divider().overlay(Theme.line).padding(.leading, 14)
                    }
                    ForEach(Array(feedback.prefix(12).enumerated()), id: \.element.id) { i, f in
                        if i > 0 { Divider().overlay(Theme.line).padding(.leading, 14) }
                        FeedbackRow(item: f)
                    }
                }
                .card(padding: 0)
            }
        }
    }
}

/// A piece on the shelf: its cover, what it is, and when it changed.
struct WorkTile: View {
    @Environment(AppModel.self) private var model
    let piece: WorkPiece
    var exported: PhoneExport?
    /// Made or changed since the loop's last meeting (ADR-084).
    var isNew = false
    /// The words a search found inside it.
    var snippet: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            cover
                .aspectRatio(0.8, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                .overlay(alignment: .topLeading) { kindBadge.padding(8) }
                .overlay(alignment: .topTrailing) { if isNew { NewBadge().padding(8) } }
            VStack(alignment: .leading, spacing: 2) {
                Text(piece.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(2)
                    .multilineTextAlignment(.leading)
                Text(WorkKindWords.caption(piece, now: model.now)).font(.caption).foregroundStyle(Theme.ink3).lineLimit(1)
                if let snippet {
                    Text(snippet).font(.caption.italic()).foregroundStyle(Theme.ink2).lineLimit(2)
                }
                if let exported {
                    Label(exported.app, systemImage: "arrow.up.forward.square").font(.caption2.weight(.medium))
                        .foregroundStyle(Theme.pine).lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var cover: some View {
        if let data = piece.thumbData, let img = UIImage(data: data) {
            Color.clear.overlay(alignment: .top) {
                Image(uiImage: img).resizable().scaledToFill()
            }
            .background(Theme.card)
        } else {
            let (field, ink) = WorkKindWords.field(piece.kind)
            ZStack(alignment: .bottomLeading) {
                field
                Image(systemName: WorkKindWords.symbol(piece.kind))
                    .font(.system(size: 44, weight: .light)).foregroundStyle(ink.opacity(0.35))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                Text(piece.title).font(Theme.heading(.title3)).foregroundStyle(ink)
                    .lineLimit(3).padding(12)
            }
        }
    }

    private var kindBadge: some View {
        HStack(spacing: 4) {
            Image(systemName: WorkKindWords.symbol(piece.kind)).font(.caption2.weight(.semibold))
            Text(WorkKindWords.name(piece.kind)).font(.caption2.weight(.semibold))
        }
        .foregroundStyle(Theme.ink)
        .padding(.horizontal, 7).frame(height: 22)
        .background(.regularMaterial, in: .capsule)
    }
}

/// A note left on the work, and what became of it.
struct FeedbackRow: View {
    let item: PhoneFeedback

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol).font(.subheadline.weight(.semibold)).foregroundStyle(color).frame(width: 20)
            VStack(alignment: .leading, spacing: 3) {
                Text("\u{201C}\(item.text)\u{201D}").font(.subheadline).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(words).font(.footnote).foregroundStyle(color)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch item.state {
        case "done": "checkmark.circle.fill"
        case "dropped": "minus.circle"
        case "queued": "clock"
        default: "circle"
        }
    }

    private var color: Color {
        switch item.state {
        case "done": Theme.pine
        case "queued": Theme.amberInk
        default: Theme.ink3
        }
    }

    private var words: String {
        switch item.state {
        case "done": "Built"
        case "dropped": "Set aside"
        case "queued": "In the next build"
        default: "Not built yet"
        }
    }
}

// MARK: - Plan

/// The standard (what good is, what done means), then the phases and their tasks. A stopped
/// build says so first, with Retry.
struct LoopPlanSection: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary
    let detail: LoopSnapshot?
    @State private var retrying = false
    @State private var retryNote: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            if let b = loop.lastBuild, loop.state != .building { stopped(b) }
            if let standard = detail?.standard, !standard.isEmpty { StandardCard(text: standard) }
            if let plan = detail?.plan {
                if plan.phases.isEmpty {
                    EmptyNote(symbol: "list.bullet.rectangle", title: "No plan yet",
                              line: "Claude writes one after the first meeting.")
                } else {
                    ForEach(Array(plan.phases.enumerated()), id: \.offset) { _, phase in PhaseCard(phase: phase) }
                }
            } else if detail == nil {
                LoadingNote()
            } else {
                EmptyNote(symbol: "arrow.triangle.2.circlepath", title: "Your Mac needs an update",
                          line: "This Mac doesn't send the plan to phones yet.")
            }
        }
    }

    private func stopped(_ b: LoopSummary.LastBuild) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(b.status == "paused" ? "The build is paused" : "The build stopped", systemImage: "exclamationmark.triangle.fill")
                .font(.headline).foregroundStyle(Theme.red)
            Text(b.text).font(.subheadline).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            if model.online {
                Button {
                    retrying = true
                    Task {
                        switch await model.ask(PhoneMethod.buildRetry, [.string(loop.name)]) {
                        case .success: retryNote = "Claude is building again."
                        case let .failure(.refused(m)): retryNote = m
                        case .failure: retryNote = "That didn't reach your Mac. Try again in a moment."
                        }
                        await model.refreshHome()
                        await model.refreshLoop(loop.name)
                        retrying = false
                    }
                } label: {
                    Label(retrying ? "Starting it again…" : "Retry the build", systemImage: "arrow.clockwise")
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(retrying)
                .accessibilityIdentifier("build-retry")
            } else {
                Text("Retry comes back when \(model.macName) is awake.").font(.footnote).foregroundStyle(Theme.ink3)
            }
            if let retryNote { Text(retryNote).font(.footnote).foregroundStyle(Theme.ink2) }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(light: .rgb(0xfbeae7), dark: .rgb(0x3a2422)), in: .rect(cornerRadius: 16, style: .continuous))
    }
}

/// "What good looks like": the loop's standard, in its own headings.
struct StandardCard: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                OpenOMark(size: 16)
                Text("The standard").font(.caption.weight(.semibold)).tracking(0.8).textCase(.uppercase)
                    .foregroundStyle(Theme.pine)
            }
            // Its first heading says what the label above already does.
            ForEach(Array(blocks.drop { $0.heading && $0.text == blocks.first?.text }.enumerated()), id: \.offset) { _, b in
                if b.heading {
                    Text(b.text).font(Theme.heading(.title3)).foregroundStyle(Theme.ink).padding(.top, 4)
                } else {
                    Text(b.text).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.pineSoft.opacity(0.55), in: .rect(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var blocks: [(heading: Bool, text: String)] {
        text.split(separator: "\n").compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty else { return nil }
            if line.hasPrefix("#") { return (true, line.trimmingCharacters(in: CharacterSet(charactersIn: "# "))) }
            let plain = line.hasPrefix("- ") || line.hasPrefix("* ") ? "• " + line.dropFirst(2) : line
            return (false, plain.replacingOccurrences(of: "**", with: ""))
        }
    }
}

/// One phase: its name, how far along, and each task with its state.
struct PhaseCard: View {
    let phase: LoopPlan.Phase

    var body: some View {
        let done = phase.tasks.filter(\.isDone).count
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(phase.title).font(.headline).foregroundStyle(Theme.ink)
                Spacer()
                Text("\(done) of \(phase.tasks.count)").font(.footnote.monospacedDigit()).foregroundStyle(Theme.ink3)
            }
            VStack(spacing: 0) {
                ForEach(Array(phase.tasks.enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Divider().overlay(Theme.line).padding(.leading, 34) }
                    TaskRow(task: t)
                }
            }
        }
        .card()
        .accessibilityElement(children: .contain)
    }
}

struct TaskRow: View {
    let task: LoopPlan.Task

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            glyph.frame(width: 22)
            Text(task.text).font(.subheadline)
                .foregroundStyle(task.status == "done" || task.status == "dropped" ? Theme.ink3 : Theme.ink)
                .strikethrough(task.status == "dropped", color: Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
        .accessibilityValue(words)
    }

    @ViewBuilder private var glyph: some View {
        switch task.status {
        case "done": Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.pine)
        case "doing": OpenOMark(size: 16, look: .working).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
        case "blocked": Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.red)
        case "dropped": Image(systemName: "minus.circle").foregroundStyle(Theme.ink3)
        default: Image(systemName: "circle").foregroundStyle(Theme.ink3.opacity(0.6))
        }
    }

    private var words: String {
        switch task.status {
        case "done": "Done"
        case "doing": "Claude is on it"
        case "blocked": "Stuck"
        case "dropped": "Dropped"
        default: "To do"
        }
    }
}

// MARK: - Minutes

/// What was decided, then each meeting: when, how long, what was decided and what Claude built.
struct LoopMinutesSection: View {
    let detail: LoopSnapshot?

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            if let detail {
                if let decisions = detail.decisions, !decisions.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionLabel(text: "Decided")
                        VStack(spacing: 0) {
                            ForEach(Array(decisions.prefix(20).enumerated()), id: \.element.id) { i, d in
                                if i > 0 { Divider().overlay(Theme.line).padding(.leading, 48) }
                                HStack(alignment: .top, spacing: 12) {
                                    Image(systemName: "checkmark.seal.fill").foregroundStyle(Theme.pine).font(.body)
                                        .frame(width: 22)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(d.text).font(.subheadline).foregroundStyle(Theme.ink)
                                            .fixedSize(horizontal: false, vertical: true)
                                        if let when = when(d.meeting) {
                                            Text(when).font(.caption).foregroundStyle(Theme.ink3)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(14)
                                .accessibilityElement(children: .combine)
                            }
                        }
                        .card(padding: 0)
                    }
                }
                if detail.meetings.isEmpty {
                    EmptyNote(symbol: "person.2.wave.2", title: "No meetings yet",
                              line: "After each one, what was decided and what Claude built lands here.")
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionLabel(text: "Meetings")
                        // The decisions are listed once, above, when the Mac sends them.
                        ForEach(detail.meetings) { m in MeetingCard(meeting: m, decisions: detail.decisions?.isEmpty ?? true) }
                    }
                }
            } else {
                LoadingNote()
            }
        }
    }

    private func when(_ meeting: String?) -> String? {
        guard let meeting, let m = detail?.meetings.first(where: { $0.id == meeting }), let at = m.ended else { return nil }
        return "In the meeting on \(Words.day(at))"
    }
}

struct MeetingCard: View {
    let meeting: MeetingRecord
    var decisions = true
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { withAnimation(.easeOut(duration: 0.2)) { open.toggle() } } label: {
                HStack(alignment: .firstTextBaseline) {
                    Text(meeting.ended.map(Words.day) ?? "Meeting").font(.headline).foregroundStyle(Theme.ink)
                    if let m = meeting.minutes { Text("\(m) min").font(.footnote).foregroundStyle(Theme.ink3) }
                    Spacer()
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? "Hides what was said" : "Shows what was said")
            ForEach(decisions ? meeting.decisions : [], id: \.self) { d in
                Label { Text(d).font(.subheadline).foregroundStyle(Theme.ink) } icon: {
                    Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(Theme.pine)
                }
            }
            if !meeting.built.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Built after").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                    FlowChips(items: meeting.built)
                }
            }
            if open, !meeting.excerpt.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(meeting.excerpt.enumerated()), id: \.offset) { _, line in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(line.who == "you" ? "You" : "Claude").font(.caption.weight(.semibold))
                                .foregroundStyle(line.who == "you" ? Theme.ink3 : Theme.pine)
                                .frame(minWidth: 46, alignment: .leading).fixedSize()
                            Text(line.text).font(.footnote).foregroundStyle(Theme.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.paper, in: .rect(cornerRadius: 12, style: .continuous))
            }
        }
        .card()
    }
}

/// Small rounded chips that wrap onto new lines.
struct FlowChips: View {
    let items: [String]

    var body: some View {
        ChipFlowLayout(spacing: 6) {
            ForEach(items, id: \.self) { item in
                Text(item).font(.caption.weight(.medium)).foregroundStyle(Theme.ink2)
                    .padding(.horizontal, 9).padding(.vertical, 5)
                    .background(Theme.paper, in: .capsule)
                    .overlay(Capsule().strokeBorder(Theme.line))
            }
        }
    }
}

struct ChipFlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.width, height: rows.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let rows = arrange(subviews, width: bounds.width)
        for (i, p) in rows.points.enumerated() {
            subviews[i].place(at: CGPoint(x: bounds.minX + p.x, y: bounds.minY + p.y), proposal: .unspecified)
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (points: [CGPoint], width: CGFloat, height: CGFloat) {
        var points: [CGPoint] = []
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { x = 0; y += line + spacing; line = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x)
        }
        return (points, widest, y + line)
    }
}

// MARK: - Shared

struct EmptyNote: View {
    let symbol: String
    let title: String
    let line: String

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: symbol).font(.title2).foregroundStyle(Theme.ink3)
            Text(title).font(.headline).foregroundStyle(Theme.ink)
            Text(line).font(.subheadline).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28).padding(.horizontal, 16)
        .background(Theme.card.opacity(0.5), in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }
}

struct LoadingNote: View {
    @Environment(AppModel.self) private var model
    @Environment(\.loopSettingUp) private var settingUp

    var body: some View {
        HStack(spacing: 10) {
            if model.online { ProgressView() }
            Text(settingUp ? "Setting up your loop on \(model.macName)…"
                 : model.online ? "Getting this from your Mac…" : "This shows once your Mac answers.")
                .font(.footnote).foregroundStyle(Theme.ink3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 12)
    }
}
