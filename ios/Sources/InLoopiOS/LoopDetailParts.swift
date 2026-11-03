import InLoopKit
import SwiftUI

/// Claude's open questions for this loop, answerable early: one row that opens, so the work
/// stays above the fold.
struct OpenQuestions: View {
    @Environment(AppModel.self) private var model
    let items: [InboxItem]
    @State private var open = false

    var body: some View {
        VStack(spacing: 0) {
            Button { withAnimation(.easeOut(duration: 0.22)) { open.toggle() } } label: {
                HStack(spacing: 12) {
                    Text("\(items.count)").font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.amberInk)
                        .frame(minWidth: 28, minHeight: 28).background(Theme.amberSoft, in: .circle)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(items.count == 1 ? "Claude asks you something" : "Claude asks you \(items.count) things")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                        if !open, let first = items.first {
                            Text(first.text).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .padding(14)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? "Hides the questions" : "Shows the questions")
            .accessibilityIdentifier("loop-questions")
            if open {
                ForEach(items) { q in
                    Divider().overlay(Theme.line).padding(.leading, 14)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(q.text).font(.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                        HStack {
                            // Only Claude's questions can be answered early; a decision is the
                            // next meeting's to ask.
                            Text(q.kind == "decision" ? "Your call, in the next meeting" : "Answer now, or in the meeting")
                                .font(.footnote).foregroundStyle(Theme.ink3)
                            Spacer()
                            if q.kind == "question" {
                                Button("Answer") { model.answering = q }
                                    .font(.subheadline.weight(.semibold))
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.capsule)
                                    .tint(Theme.pine)
                            }
                        }
                    }
                    .padding(14)
                    .transition(.opacity)
                }
            }
        }
        .card(padding: 0)
    }
}

/// Tell Claude, at the foot of the loop page like a message composer: written offline it waits
/// in the outbox; what became of it shows under Work.
struct TellClaudeBar: View {
    @Environment(AppModel.self) private var model
    let project: String
    @FocusState private var focused: Bool

    private var empty: Bool { (model.drafts[project] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            Divider().overlay(Theme.line)
            HStack(alignment: .bottom, spacing: 8) {
                TextField("", text: Binding(get: { model.drafts[project] ?? "" }, set: { model.drafts[project] = $0 }),
                          prompt: Text(model.online ? "Tell Claude what to change" : "Tell Claude · it waits for your Mac")
                            .foregroundStyle(Theme.ink3),
                          axis: .vertical)
                    .lineLimit(1...5)
                    .font(.body)
                    .focused($focused)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Theme.card, in: .rect(cornerRadius: 20, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line))
                    .accessibilityLabel("Note for Claude")
                    .accessibilityIdentifier("tell-claude")
                Button {
                    focused = false
                    let text = model.drafts[project] ?? ""
                    Task { await model.sendNote(text, to: project) }
                } label: {
                    Image(systemName: model.online ? "arrow.up" : "clock.arrow.circlepath")
                        .font(.body.weight(.bold))
                        .foregroundStyle(empty ? Theme.ink3 : Theme.onPine)
                        .frame(width: 40, height: 40)
                        .background(empty ? Theme.line : Theme.pine, in: .circle)
                }
                .disabled(empty)
                .accessibilityLabel(model.online ? "Send to Claude" : "Queue for Claude")
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(.bar)
        }
    }
}

struct OutboxLine: View {
    @Environment(AppModel.self) private var model
    let item: OutboxItem

    var body: some View {
        let w = Words.outbox(item, online: model.online, reach: model.reach)
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: item.pointed ? "mappin.circle.fill" : w.symbol).foregroundStyle(w.color)
                .font(.subheadline.weight(.semibold)).frame(width: 20)
            VStack(alignment: .leading, spacing: 3) {
                Text("\u{201C}\(item.text)\u{201D}").font(.subheadline).foregroundStyle(Theme.ink).lineLimit(3)
                Text(w.text).font(.footnote).foregroundStyle(w.color)
            }
            Spacer(minLength: 0)
            if item.state == .rejected || item.state == .queued && !model.online {
                Button { Task { await model.discard(item) } } label: {
                    Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                        .frame(width: 28, height: 28)
                }
                .accessibilityLabel("Remove this note")
            }
        }
        .accessibilityElement(children: .combine)
        .transition(.opacity)
        .animation(.easeOut(duration: 0.2), value: item.state)
    }
}

// MARK: - Shared loops (ADR-091, a beta)

/// A person in a shared loop: their look's colour with their initial, as on the Mac.
struct PersonDisc: View {
    let person: SharedPerson
    var size: CGFloat = 22
    /// The ring that separates stacked discs: the surface they sit on.
    var ring: Color = Theme.card

    var body: some View {
        Circle().fill(color)
            .overlay {
                Text(person.initial)
                    .font(.system(size: size * 0.46, weight: .bold, design: .rounded))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
            }
            .frame(width: size, height: size)
            .overlay(Circle().strokeBorder(ring, lineWidth: max(1.5, size * 0.09)))
            .accessibilityLabel(person.name)
    }

    private var color: Color {
        guard let c = person.rgb else { return Theme.ink3 }
        return Color(red: c.r, green: c.g, blue: c.b)
    }
}

/// Everyone in a shared loop as small stacked discs: the others first, you last.
struct PersonDiscs: View {
    let people: [SharedPerson]
    var size: CGFloat = 22
    var ring: Color = Theme.card

    var body: some View {
        let ordered = people.filter { !$0.isYou } + people.filter(\.isYou)
        HStack(spacing: -size * 0.3) {
            ForEach(ordered.prefix(3)) { PersonDisc(person: $0, size: size, ring: ring) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(SharedWords.with(people))
    }
}

/// The words for a shared loop: who it's with, and what's happening on it on another Mac.
enum SharedWords {
    struct Line: Equatable {
        let symbol: String
        let text: String
        /// Another Mac is at work: the line's mark turns.
        var working = false
        /// Something to look at (a loop that needs attention, a builder gone quiet).
        var problem = false
    }

    /// "With Sam", "With Sam and Alex", "With Sam and 2 others".
    static func with(_ people: [SharedPerson]) -> String {
        let others = people.filter { !$0.isYou }.map(\.name)
        switch others.count {
        case 0: return "Shared"
        case 1: return "With \(others[0])"
        case 2: return "With \(others[0]) and \(others[1])"
        default: return "With \(others[0]) and \(others.count - 1) others"
        }
    }

    /// The quiet line a paused shared loop shows: the Mac turned the beta off.
    static let paused = Line(symbol: "pause.circle", text: "Shared loop: sync is off (Beta in Settings)")

    /// What's happening on the loop elsewhere, most pressing first, or nil. `on`: shared loops are
    /// on in the Mac's Settings; off, only a paused loop's line shows.
    static func now(_ shared: SharedLoop?, on: Bool) -> Line? {
        guard let s = shared else { return nil }
        if s.paused { return paused }
        guard on else { return nil }
        if let m = s.meeting {
            return Line(symbol: "video.fill", text: "\(m.person.name) is in a meeting on this loop now")
        }
        if let b = s.building {
            if b.quiet == true {
                return Line(symbol: "exclamationmark.triangle.fill",
                            text: "No word from \(b.person.name)’s Mac for a while. It has the work from their meeting.",
                            problem: true)
            }
            let after = s.isQueued ? " Your meeting’s work starts after." : ""
            return Line(symbol: "hammer", text: "\(b.person.name)’s Mac is building.\(after)", working: true)
        }
        if s.isQueued { return Line(symbol: "clock", text: "Your meeting’s work starts when the other Mac is done") }
        switch s.sync.kind {
        case .attention:
            return Line(symbol: "exclamationmark.triangle.fill",
                        text: s.sync.note ?? "Something in this loop needs a look on your Mac", problem: true)
        case .signedOut:
            return Line(symbol: "person.crop.circle.badge.exclamationmark",
                        text: "Sign in to GitHub on your Mac to keep this loop in step")
        default: return nil
        }
    }
}

/// "Done on Sam's Mac" (ADR-091): another Mac took the meeting and did the work, and this Mac
/// pulled it in. What was built and decided, a short catch-up meeting to see it, and Dismiss.
/// `compact`: the Loops tab's version, the headline and summary with the two buttons.
struct ElsewhereCard: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary
    let card: SharedElsewhere
    var compact = false
    @State private var starting = false
    @State private var dismissing = false
    @State private var note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 10 : 14) {
            label
            VStack(alignment: .leading, spacing: 4) {
                Text(card.headline)
                    .font(compact ? .subheadline.weight(.semibold) : Theme.heading(.title3))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if !card.summary.isEmpty {
                    Text(card.summary).font(compact ? .footnote : .subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if !compact {
                list("Built", card.built, limit: 4)
                list("Decided", card.decisions, limit: 3)
            }
            actions
            if let note { Text(note).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(compact ? "elsewhere-\(loop.name)" : "elsewhere-card")
    }

    private var label: some View {
        HStack(spacing: 8) {
            PersonDisc(person: card.person, size: compact ? 18 : 22)
            Text(card.finished ? "Done on \(card.person.name)’s Mac" : "Building on \(card.person.name)’s Mac")
                .font(.caption.weight(.semibold)).tracking(0.4).textCase(.uppercase)
                .foregroundStyle(Theme.ink3)
            if let at = ISODate.parse(card.at) {
                Text("· \(Words.ago(at, now: model.now))").font(.caption).foregroundStyle(Theme.ink3)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func list(_ title: String, _ items: [String], limit: Int) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(title.uppercased()).font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
                ForEach(Array(items.prefix(limit).enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle().fill(Theme.pine.opacity(0.6)).frame(width: 5, height: 5)
                            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                        Text(item).font(.subheadline).foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if items.count > limit {
                    Text("and \(items.count - limit) more").font(.footnote).foregroundStyle(Theme.ink3).padding(.leading, 13)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var actions: some View {
        if model.online {
            // Side by side; stacked when big text doesn't fit both on one line.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons }
                VStack(alignment: .leading, spacing: 10) { buttons }
            }
        } else {
            Text("Catch up comes back when \(model.macName) is awake.").font(.footnote).foregroundStyle(Theme.ink3)
        }
    }

    @ViewBuilder private var buttons: some View {
        if model.macCatchesUp, !model.liveMeeting(on: loop.name) {
            Button {
                starting = true
                Task { await model.startMeeting(loop, catchUp: true); starting = false }
            } label: {
                Label(starting ? "Starting…" : "Catch up · 5 min", systemImage: "video.fill")
                    .lineLimit(1).minimumScaleFactor(0.85)
            }
            .buttonStyle(SharedButtonStyle(primary: true, compact: compact))
            .disabled(starting)
            .accessibilityIdentifier("catch-up")
            .accessibilityHint("A short meeting where Claude walks you through what \(card.person.name)’s Mac did")
        }
        Button("Dismiss") {
            dismissing = true
            note = nil
            Task { note = await model.dismissElsewhere(loop); dismissing = false }
        }
        .buttonStyle(SharedButtonStyle(primary: false, compact: compact))
        .disabled(dismissing)
        .accessibilityIdentifier("elsewhere-dismiss")
        .accessibilityHint("Marks this work as seen")
    }
}

/// The card's two buttons: pine for Catch up, outlined for Dismiss; smaller on the Loops tab.
private struct SharedButtonStyle: ButtonStyle {
    let primary: Bool
    var compact = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font((compact ? Font.subheadline : .body).weight(primary ? .semibold : .medium))
            .foregroundStyle(primary ? Theme.onPine : Theme.ink)
            .padding(.horizontal, compact ? 14 : 18)
            .frame(minHeight: compact ? 38 : 46)
            .frame(maxWidth: primary && !compact ? .infinity : nil)
            .background {
                if primary {
                    Capsule().fill(Theme.pine.opacity(enabled ? (configuration.isPressed ? 0.8 : 1) : 0.5))
                } else {
                    Capsule().strokeBorder(Theme.line, lineWidth: 1)
                }
            }
            .contentShape(.capsule)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
            .fixedSize(horizontal: !primary || compact, vertical: false)
    }
}

/// A shared loop's state on the loop page, under the header: one quiet line.
struct SharedNowLine: View {
    let line: SharedWords.Line

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Group {
                if line.working {
                    OpenOMark(size: 14, look: .working, arc: Theme.pine, dot: Theme.amber)
                } else {
                    Image(systemName: line.symbol).font(.footnote)
                }
            }
            .foregroundStyle(line.problem ? Theme.amberInk : Theme.ink3)
            .frame(width: 18)
            Text(line.text).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("shared-now")
    }
}
