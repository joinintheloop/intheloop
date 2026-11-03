import InLoopKit
import SwiftUI

/// What needs you, Linear-inbox style: questions you can answer now, decisions waiting for the
/// next meeting, and the notes you sent with where they are. The count is the app's one badge.
struct ForYou: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let items = rows
        // With nothing to list it says so once there are loops; before that the hero speaks.
        if !items.isEmpty || !(model.state.home?.value.loops.isEmpty ?? true) {
            TodaySection(title: "For you", count: needsYou) {
                if items.isEmpty {
                    // Said once, quietly, so the section's place is learnt before it's needed.
                    HStack(spacing: 12) {
                        InboxGlyph(symbol: "checkmark", fill: Theme.pineSoft, ink: Theme.pine)
                        Text("Nothing needs you. When Claude has a question, it waits here.")
                            .font(.subheadline).foregroundStyle(Theme.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .card(padding: 14)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { i, kind in
                            if i > 0 { Divider().overlay(Theme.line).padding(.leading, 62) }
                            InboxRow(kind: kind)
                        }
                    }
                    .card(padding: 0)
                }
            }
        }
    }

    private var needsYou: Int {
        (model.state.home?.value.inbox ?? []).filter { $0.state == "open" && ($0.kind == "question" || $0.kind == "decision") && !answered($0) }.count
    }

    private func answered(_ item: InboxItem) -> Bool {
        model.outbox.contains { $0.questionId == item.id && $0.state != .rejected }
    }

    private var rows: [InboxKind] {
        let inbox = model.state.home?.value.inbox ?? []
        var out: [InboxKind] = []
        // Asks first: questions you can answer now, then decisions for the next meeting.
        for item in inbox where item.state == "open" && !answered(item) {
            if item.kind == "question" { out.append(.question(item)) }
        }
        for item in inbox where item.state == "open" && item.kind == "decision" { out.append(.decision(item)) }
        // Then what you sent: still on its way first, then what the Mac has. Only the latest
        // few: the asks are what this list is for, and each loop keeps its own notes.
        var sent: [InboxKind] = model.pendingOutbox().map { .outgoing($0) }
        for item in inbox where item.kind == "feedback" {
            // The Mac's own record replaces the phone's once it has it.
            if !model.pendingOutbox().contains(where: { $0.result?["feedbackId"]?.string == item.id }) {
                sent.append(.feedback(item))
            }
        }
        return out + sent.prefix(max(3, model.pendingOutbox().count))
    }
}

enum InboxKind: Identifiable {
    case question(InboxItem), decision(InboxItem), feedback(InboxItem), outgoing(OutboxItem)

    var id: String {
        switch self {
        // Ids are per loop (every first meeting's plan has a "mode" decision), so the loop is
        // part of the row's identity (Codex review).
        case let .question(i), let .decision(i), let .feedback(i): "\(i.project)/\(i.kind)-\(i.id)"
        case let .outgoing(o): "out-\(o.id)"
        }
    }
}

struct InboxRow: View {
    @Environment(AppModel.self) private var model
    let kind: InboxKind

    var body: some View {
        Button(action: tap) {
            HStack(alignment: .top, spacing: 12) {
                InboxGlyph(symbol: symbol, fill: glyphFill, ink: symbolColor)
                VStack(alignment: .leading, spacing: 3) {
                    // The loop first, small, like a sender in Linear's inbox; then the ask itself.
                    Text(loopTitle).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3).lineLimit(1)
                    Text(text).font(ask ? .body.weight(.medium) : .callout).foregroundStyle(ask ? Theme.ink : Theme.ink2)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(detail).font(ask ? .footnote.weight(.semibold) : .footnote).foregroundStyle(detailColor)
                }
                Spacer(minLength: 0)
                if tappable {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.6))
                        .padding(.top, 5)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 14)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!tappable)
        .accessibilityElement(children: .combine)
        .accessibilityHint(hint)
    }

    private var loopTitle: String {
        let name: String = switch kind {
        case let .question(i), let .decision(i), let .feedback(i): i.project
        case let .outgoing(o): o.project
        }
        return model.state.loop(name)?.title ?? name
    }

    private var symbol: String {
        switch kind {
        case .question: "questionmark"
        case .decision: "arrow.triangle.branch"
        case let .feedback(i): i.state == "done" ? "checkmark" : i.state == "dropped" ? "minus" : "tray.full"
        case let .outgoing(o): Words.outbox(o, online: model.online, reach: model.reach).symbol
        }
    }

    /// Questions and decisions: yours to do. Notes you sent read quieter.
    private var ask: Bool {
        switch kind {
        case .question, .decision: true
        default: false
        }
    }

    private var glyphFill: Color {
        switch kind {
        case .question, .decision: Theme.amberSoft
        case let .feedback(i) where i.state == "done": Theme.pineSoft
        default: Theme.line.opacity(0.6)
        }
    }

    private var symbolColor: Color {
        switch kind {
        case .question, .decision: Theme.amberInk
        case let .feedback(i): i.state == "done" ? Theme.pine : Theme.ink3
        case let .outgoing(o): Words.outbox(o, online: model.online, reach: model.reach).color
        }
    }

    private var text: String {
        switch kind {
        case let .question(i), let .decision(i): i.text
        case let .feedback(i): "\u{201C}\(i.text)\u{201D}"
        case let .outgoing(o): "\u{201C}\(o.text)\u{201D}"
        }
    }

    private var detail: String {
        switch kind {
        case .question: return "Answer now"
        case .decision:
            return "For your next meeting"
        case let .feedback(i):
            let status = switch i.state {
            case "done": "Built"
            case "dropped": "Set aside"
            default: "Waiting to be built"
            }
            return "You sent this · \(status.lowercasedFirst)"
        case let .outgoing(o):
            return Words.outbox(o, online: model.online, reach: model.reach).text
        }
    }

    private var detailColor: Color {
        if case let .outgoing(o) = kind { return Words.outbox(o, online: model.online, reach: model.reach).color }
        if case .question = kind { return Theme.pine }
        return Theme.ink3
    }

    private var tappable: Bool {
        switch kind {
        case .question, .decision: true
        case .feedback, .outgoing: true
        }
    }

    private var hint: String {
        switch kind {
        case .question: "Answer it now"
        default: "Opens \(loopTitle)"
        }
    }

    private func tap() {
        switch kind {
        case let .question(i): model.answering = i
        case let .decision(i), let .feedback(i): model.path.append(.loop(i.project))
        case let .outgoing(o): model.path.append(.loop(o.project))
        }
    }
}

/// Your loops, soonest first, each a card: where it stands, what Claude is doing now, when you
/// meet next, and the role Claude plays in it.
struct YourLoops: View {
    @Environment(AppModel.self) private var model
    @Environment(\.todayActions) private var actions

    var body: some View {
        let loops = model.state.loopsByNext
        // With no loops yet the hero has New loop, so this section stays out of the way.
        if !loops.isEmpty {
            TodaySection(title: "Your loops") {
                TodayAccessoryButton(title: "New loop", systemImage: "plus") { actions.newLoop() }
                    .accessibilityIdentifier("today-new-loop")
                    .accessibilityHint("Pick what it starts from and how Claude works with you")
            } content: {
                VStack(spacing: 12) {
                    ForEach(loops) { loop in
                        Button { model.path.append(.loop(loop.name)) } label: { LoopCard(loop: loop) }
                            .buttonStyle(PressableStyle())
                            .accessibilityIdentifier("today-loop-\(loop.name)")
                    }
                }
            }
        }
    }
}

/// One loop: its picture with the status dot, the title in Figtree, where it
/// stands, what Claude is doing now, and a footer with the next meeting and the role.
struct LoopCard: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                LoopMonogram(loop: loop)
                VStack(alignment: .leading, spacing: 3) {
                    Text(loop.title).font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(Words.status(loop))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(loop.state == .ready ? Theme.amberInk : loop.state == .building || loop.state == .planning ? Theme.pine : Theme.ink3)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.6))
            }
            if let doing {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if loop.state == .building {
                        OpenOMark(size: 14, look: .working, arc: Theme.pine, dot: Theme.pine)
                            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                    }
                    Text(doing).font(.subheadline).foregroundStyle(Theme.ink2)
                        .multilineTextAlignment(.leading)
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if loop.state == .building, let p = loop.progress, p.total > 0 {
                ProgressBar(value: p.done / p.total, track: Theme.line, fill: Theme.pine)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { footer; Spacer(minLength: 0); role }
                VStack(alignment: .leading, spacing: 8) { footer; role }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.04), radius: 8, y: 3)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the loop")
    }

    /// What Claude is doing now, in a sentence, when there's more to say than the status.
    private var doing: String? {
        switch loop.state {
        case .building:
            if let c = loop.progress?.current, !c.isEmpty { return "Building the \(c.lowercasedFirst) now" }
            return nil
        case .ready: return loop.prepared?.story
        case .new: return "Your first meeting sets it up."
        default: return loop.goal.isEmpty ? nil : loop.goal
        }
    }

    @ViewBuilder private var footer: some View {
        HStack(spacing: 14) {
            Label(loop.next.map { Words.when($0, now: model.now) } ?? "No meeting booked", systemImage: "calendar")
                .foregroundStyle(loop.next == nil ? Theme.ink3 : Theme.ink2)
            if let q = loop.openQuestions, q > 0 {
                Label(Words.plural(q, "question"), systemImage: "questionmark.circle.fill")
                    .foregroundStyle(Theme.amberInk)
            }
        }
        .font(.footnote.weight(.medium))
        .labelStyle(TightLabel())
    }

    @ViewBuilder private var role: some View {
        if let chip = loop.modeChip, !chip.isEmpty {
            Text(chip)
                .font(.caption.weight(.semibold)).foregroundStyle(Theme.pine)
                .padding(.horizontal, 10).padding(.vertical, 3).frame(minHeight: 24)
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.pine.opacity(0.35), lineWidth: 1))
        }
    }
}

/// An icon and its words, closer together than a stock Label.
struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) { configuration.icon; configuration.title }
    }
}

/// A loop's picture (ADR-080), with its status dot in the corner.
struct LoopMonogram: View {
    let loop: LoopSummary

    var body: some View {
        LoopVisualTile(loop: loop, size: 42)
            .overlay(alignment: .bottomTrailing) {
                Circle().fill(dot).frame(width: 12, height: 12)
                    .overlay(Circle().strokeBorder(Theme.card, lineWidth: 2.5))
                    .offset(x: 3, y: 3)
            }
            .accessibilityHidden(true)
    }

    private var dot: Color {
        switch loop.state {
        case .ready: Theme.amber
        case .building, .planning: Color.rgb(0x67b8a4)
        case .inMeeting: Theme.red
        default: Color.rgb(0xb5c0bb)
        }
    }
}

/// An inbox row's icon on its own tinted square.
struct InboxGlyph: View {
    let symbol: String
    let fill: Color
    let ink: Color

    var body: some View {
        Image(systemName: symbol)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ink)
            .frame(width: 34, height: 34)
            .background(fill, in: .rect(cornerRadius: 10, style: .continuous))
            .accessibilityHidden(true)
    }
}
