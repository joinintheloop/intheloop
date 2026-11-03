import InLoopKit
import SwiftUI

/// A sorted brain dump's review (ADR-069): Claude's suggestions grouped by where they'd go, each
/// with why, where it goes (Move changes that), and Keep or Skip. Every tap goes to the Mac at
/// once; nothing is written until Keep, and Skip can be undone.
struct BrainDumpReview: View {
    @Environment(AppModel.self) private var model
    let dumpId: String
    let done: () -> Void
    @State private var busy: Set<String> = []
    @State private var problem: String?

    private var view: PhoneOuterView? { model.outer.view }
    private var dump: PhoneOuterDump? { view?.dump(dumpId) }

    var body: some View {
        if let dump, let view {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    header(dump)
                    if dump.items.isEmpty {
                        Text("Claude didn\u{2019}t find anything new to keep in this one.")
                            .font(.body).foregroundStyle(Theme.ink2).card()
                    }
                    ForEach(dump.groups, id: \.dest) { group in
                        VStack(alignment: .leading, spacing: 10) {
                            GroupHeading(dest: group.dest, count: group.items.filter(\.isPending).count)
                            ForEach(group.items) { item in
                                OuterItemCard(item: item, view: view, busy: busy.contains(item.id)) { decision in
                                    await decide(item, decision)
                                }
                            }
                        }
                    }
                    Text("Everything you said is kept, word for word, on your Mac.")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
                .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 24)
                .animation(.spring(duration: 0.35), value: dump)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { footer(dump) }
        }
    }

    private func header(_ d: PhoneOuterDump) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(d.pending == 0 && !d.items.isEmpty ? "All gone through" : "Here\u{2019}s how Claude sorted it")
                .font(Theme.heading(.title)).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(d.pending == 0
                 ? "What you kept is in place. Skipped ones stay here if you change your mind."
                 : "Keep what\u{2019}s right, skip the rest. Nothing is saved until you press Keep.")
                .font(.subheadline).foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
            SaidQuote(text: d.excerpt, lines: 2, label: "\(d.name) \u{B7} \(WaitingDump.when(d, now: model.now))")
        }
    }

    private func footer(_ d: PhoneOuterDump) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem { ProblemNote(text: problem) }
            if d.pending == 0 {
                Button("Done", action: done).buttonStyle(PrimaryButtonStyle())
            } else {
                Button(action: done) {
                    Text(d.pending == 1 ? "Done for now \u{B7} 1 left" : "Done for now \u{B7} \(d.pending) left")
                }
                .buttonStyle(QuietButtonStyle())
                Text("The rest wait in You, under Outer Loop.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
        .padding(.horizontal, 20).padding(.top, 10).padding(.bottom, 12)
        .background {
            Theme.paper.ignoresSafeArea()
                .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
        }
    }

    /// True when the Mac took it.
    private func decide(_ item: PhoneOuterItem, _ decision: OuterDecision) async -> Bool {
        guard !busy.contains(item.id) else { return false }
        busy.insert(item.id)
        problem = await model.outer.decide(dumpId, item.id, decision, model)
        busy.remove(item.id)
        return problem == nil
    }
}

/// A destination's heading: its glyph, the Mac's words, and how many still wait there.
private struct GroupHeading: View {
    let dest: String
    let count: Int

    var body: some View {
        HStack(spacing: 10) {
            GlyphTile(OuterGlyph.of(dest))
            Text((OuterDest(rawValue: dest)?.label ?? "Something else").uppercased())
                .font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.pine)
            Spacer(minLength: 0)
            if count > 0 { CountPill(count: count) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

enum OuterGlyph {
    static func of(_ dest: String) -> SettingsGlyph {
        switch OuterDest(rawValue: dest) {
        case .about: .me
        case .memory: .remembers
        case .pin: .pin
        case .note: .note
        case .loop: .newLoop
        case nil: .dump
        }
    }
}

/// One suggestion: what would be written, why, where it goes, and what Keep does, said first.
struct OuterItemCard: View {
    let item: PhoneOuterItem
    let view: PhoneOuterView
    var busy = false
    /// True when the Mac took it; the card keeps an edit until then.
    let decide: (OuterDecision) async -> Bool
    @State private var editing: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                if item.pinKind == "color", let c = Color(hex: item.color) {
                    Circle().fill(c).frame(width: 34, height: 34)
                        .overlay(Circle().strokeBorder(Theme.ink.opacity(0.12)))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 5) {
                    if item.destination == .loop, let title = item.title {
                        Text(title).font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                    }
                    if let editing {
                        editor(editing)
                    } else {
                        words
                    }
                    if let url = item.url {
                        Text(url.replacingOccurrences(of: "^https?://(www\\.)?", with: "", options: .regularExpression))
                            .font(.footnote).foregroundStyle(Theme.pine).lineLimit(1)
                    }
                    Text(item.why)
                        .font(.footnote).foregroundStyle(Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            if item.isPending { pendingControls } else if item.isKept { keptLine } else { skippedLine }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(item.isKept ? Theme.pineSoft.opacity(0.45) : Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
            .strokeBorder(item.isKept ? Theme.pine.opacity(0.35) : Theme.line, lineWidth: 1))
        .opacity(item.isSkipped ? 0.62 : 1)
        .overlay(alignment: .topTrailing) {
            if busy { ProgressView().padding(12) }
        }
    }

    private var words: some View {
        Group {
            if item.memoryKind == "dont" {
                Text("\(Text("Don\u{2019}t: ").fontWeight(.semibold))\(item.text)")
            } else {
                Text(item.text)
            }
        }
        .font(.body).foregroundStyle(Theme.ink)
        .strikethrough(item.isSkipped, color: Theme.ink3)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func editor(_ value: String) -> some View {
        TextField("", text: Binding(get: { editing ?? value }, set: { editing = String($0.prefix(OuterWords.proposalMax)) }), axis: .vertical)
            .lineLimit(2...8)
            .focused($focused)
            .padding(10)
            .background(Theme.paper, in: .rect(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.pine.opacity(0.6)))
            .accessibilityLabel("Change the words, then keep it")
    }

    // MARK: Pending: where it goes, what Keep does, and the buttons

    @ViewBuilder private var pendingControls: some View {
        VStack(alignment: .leading, spacing: 10) {
            MoveMenu(item: item, view: view, disabled: busy || editing != nil) { to in Task { _ = await decide(.move(to)) } }
            if let keep = item.destination?.keep {
                Text(keep).font(.footnote).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                if editing != nil {
                    Button("Cancel") { editing = nil; focused = false }.buttonStyle(SmallButtonStyle())
                    Spacer(minLength: 0)
                    // Save keeps the new words without keeping it, so it can be moved after.
                    Button("Save") {
                        let t = editing?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        Task { if await decide(.edit(text: t)) { editing = nil; focused = false } }
                    }
                    .buttonStyle(SmallButtonStyle())
                    .disabled(editing?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    .accessibilityHint("Saves the new words without keeping it, so you can move it first")
                    Button {
                        let t = editing?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        // The words stay in the editor until the Mac has them.
                        Task { if await decide(.keep(text: t)) { editing = nil; focused = false } }
                    } label: { Label("Keep", systemImage: "checkmark") }
                        .buttonStyle(SmallButtonStyle(primary: true))
                        .disabled(editing?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                } else {
                    Button("Skip") { Task { _ = await decide(.skip) } }
                        .buttonStyle(SmallButtonStyle())
                        .accessibilityHint("Leaves it out. You can undo it.")
                    Button("Edit") { editing = item.text; focused = true }
                        .buttonStyle(SmallButtonStyle())
                        .accessibilityHint("Change the words before keeping it")
                    Spacer(minLength: 0)
                    Button { Task { _ = await decide(.keep()) } } label: { Label("Keep", systemImage: "checkmark") }
                        .buttonStyle(SmallButtonStyle(primary: true))
                        .accessibilityHint(item.destination?.keep ?? "")
                }
            }
            .disabled(busy)
        }
    }

    private var keptLine: some View {
        Label {
            Text(item.result ?? "Kept").font(.subheadline.weight(.semibold))
        } icon: {
            Image(systemName: "checkmark.circle.fill")
        }
        .foregroundStyle(Theme.pine)
        .accessibilityElement(children: .combine)
    }

    private var skippedLine: some View {
        HStack(spacing: 10) {
            Text("Skipped").font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink3)
            Button("Undo") { Task { _ = await decide(.undoSkip) } }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                .disabled(busy)
                .accessibilityLabel("Undo skip")
            Spacer(minLength: 0)
        }
    }
}

/// Where a suggestion goes, as a menu: tap to send it somewhere else (Move).
private struct MoveMenu: View {
    let item: PhoneOuterItem
    let view: PhoneOuterView
    var disabled = false
    let move: (OuterMoveTo) -> Void

    var body: some View {
        Menu {
            Section("About you") { option("About me", .about) }
            Section("For Claude to remember") {
                option("How I like to work", .memory(.do))
                option("Don\u{2019}t do this", .memory(.dont))
            }
            if !view.boards.isEmpty {
                Section("Pin on a moodboard") {
                    ForEach(view.boards) { b in option(b.key == nil ? OuterWords.accountBoard : b.title, .pin(board: b.key)) }
                }
            }
            if !view.loops.isEmpty {
                Section("Tell Claude in a loop") {
                    ForEach(view.loops) { l in option(l.title, .note(loop: l.name)) }
                }
            }
            Section("New loop") { option("Start it as a new loop", .loop) }
        } label: {
            HStack(spacing: 8) {
                GlyphView(glyph: OuterGlyph.of(item.dest), size: 16)
                Text(whereLabel).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold)).foregroundStyle(Theme.pine.opacity(0.7))
            }
            .padding(.horizontal, 12).frame(minHeight: 34)
            .background(Theme.pineSoft.opacity(0.7), in: .capsule)
            .contentShape(.capsule)
        }
        .disabled(disabled)
        .accessibilityLabel("Goes to \(whereLabel)")
        .accessibilityHint("Pick somewhere else for it")
    }

    private func option(_ title: String, _ to: OuterMoveTo) -> some View {
        Button { if to != item.whereTo { move(to) } } label: {
            if to == item.whereTo { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
    }

    /// Where it goes now, in words.
    private var whereLabel: String {
        switch item.destination {
        case .about: "About me"
        case .memory: item.memoryKind == "dont" ? "Remember: don\u{2019}t do this" : "Remember: how you like to work"
        case .pin: "Moodboard: \(view.boardTitle(item.board))"
        case .note: "Loop: \(view.loopTitle(item.loop) ?? "pick one")"
        case .loop: "A new loop"
        case nil: "Somewhere new"
        }
    }
}

/// The review's small buttons: Keep in pine, Skip and Edit quiet.
struct SmallButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(primary ? (enabled ? Theme.onPine : Theme.ink3) : Theme.ink)
            .padding(.horizontal, primary ? 18 : 14).frame(minHeight: 38)
            .background {
                if primary {
                    Capsule().fill(enabled ? Theme.pine.opacity(configuration.isPressed ? 0.8 : 1) : Theme.line)
                } else {
                    Capsule().fill(Theme.paper.opacity(configuration.isPressed ? 0.5 : 1))
                        .overlay(Capsule().strokeBorder(Theme.line))
                }
            }
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
