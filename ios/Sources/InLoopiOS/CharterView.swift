import InLoopKit
import SwiftUI

/// The loop charter on the phone (ADR-055, ADR-067): how Claude works with you as a band on the
/// pine field, then each part as a card. Read-only, with Edit opening the editor; the loop page's
/// Charter segment embeds `CharterSection`. The words are the Mac's (`loop.charter`); a part
/// that just changed gets one soft wash, so the change is seen.
struct CharterSection: View {
    @Environment(AppModel.self) private var model
    let project: String
    var editable = true
    @State private var editing = false

    private var charter: PhoneCharter? { model.state.loops[project]?.value.charter }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text("Charter").font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if editable, charter != nil {
                    Button { editing = true } label: { Label("Edit", systemImage: "pencil") }
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(Theme.pine)
                        .accessibilityHint("Change how Claude works with you, or any part")
                        .accessibilityIdentifier("charter-edit")
                }
            }
            if let charter {
                CharterCard(project: project, charter: charter)
            } else if model.state.loops[project] != nil {
                // The loop came, without a charter: an older Mac.
                Text("Your Mac needs an update to show the charter here.")
                    .font(.subheadline).foregroundStyle(Theme.ink3).card(padding: 14)
            } else {
                CharterLoading()
            }
        }
        .sheet(isPresented: $editing) {
            if let charter { CharterEditor(project: project, charter: charter) }
        }
        .task {
            if NewLoopLaunch.current.editCharter, charter != nil { editing = true }
        }
        .onChange(of: charter != nil) { _, has in
            if has, NewLoopLaunch.current.editCharter, !editing { editing = true }
        }
    }
}

/// The charter, read-only: where it came from, the role band, then the parts by group.
struct CharterCard: View {
    @Environment(AppModel.self) private var model
    let project: String
    let charter: PhoneCharter

    @State private var fresh: Set<String> = []
    @State private var before: [String: String]?

    var body: some View {
        let pending = CharterPending.shared.patch(project, model: model)
        let shown = CharterPending.applied(charter, pending)
        VStack(alignment: .leading, spacing: 16) {
            if pending != nil {
                Label(model.online ? "Sending your edit to your Mac…" : "Your edit is on this iPhone. It goes to your Mac when it’s awake.",
                      systemImage: model.online ? "arrow.up.circle" : "clock")
                    .font(.footnote.weight(.medium)).foregroundStyle(Theme.ink2)
                    .accessibilityIdentifier("charter-pending")
            }
            if let from = shown.startedFrom { StartedFromNote(from: from) }
            RoleBand(charter: shown)
            ForEach(Array(groups(shown).enumerated()), id: \.element.title) { gi, g in
                VStack(alignment: .leading, spacing: 10) {
                    SectionLabel(text: g.title)
                    // Only the short details sit two to a row; the loop's own sentences take the width.
                    let compact = g.parts.count > 3
                    if compact {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                            ForEach(Array(g.parts.enumerated()), id: \.element.id) { i, p in
                                PartCard(part: p, fresh: fresh.contains(p.field), index: gi * 3 + i)
                            }
                        }
                    } else {
                        ForEach(Array(g.parts.enumerated()), id: \.element.id) { i, p in
                            PartCard(part: p, fresh: fresh.contains(p.field), index: gi * 3 + i)
                        }
                    }
                }
            }
            Text("Claude reads this before every meeting and build, and keeps it up to date when you change something in a meeting.")
                .font(.footnote).foregroundStyle(Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onChange(of: charter.parts, initial: true) { _, parts in
            let now = Dictionary(parts.map { ($0.field, $0.text) }, uniquingKeysWith: { a, _ in a })
            defer { before = now }
            guard let was = before else { return }
            let changed = Set(parts.filter { !$0.text.isEmpty && $0.text != was[$0.field] }.map(\.field))
            guard !changed.isEmpty else { return }
            fresh = changed
            Task {
                try? await Task.sleep(for: .seconds(1.6))
                withAnimation(.easeOut(duration: 0.6)) { fresh = [] }
            }
        }
    }

    private func groups(_ c: PhoneCharter) -> [(title: String, parts: [PhoneCharter.Part])] {
        var order: [String] = []
        for p in c.parts where !order.contains(p.group) { order.append(p.group) }
        return order.map { g in (g.isEmpty ? "Details" : g, c.parts.filter { $0.group == g }) }
    }
}

/// "Drafted from …, check it": a loop that began as someone's starting point, your past work or
/// Claude's idea. While it's still that draft, the words are someone else's until you agree them.
struct StartedFromNote: View {
    let from: PhoneCharter.StartedFrom

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Group {
                switch from.kind {
                case "starting-point": LoopGlyph(kind: .template, id: "starting-point", size: 28)
                case "past-work": Image(systemName: "folder").font(.body).foregroundStyle(Theme.pine)
                default: Image(systemName: "sparkles").font(.body).foregroundStyle(Theme.pine)
                }
            }
            .frame(width: 28)
            words.font(.subheadline).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(from.draft ? Theme.amberSoft : Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(from.draft ? Theme.amber.opacity(0.45) : Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("charter-started-from")
    }

    private var words: Text {
        let name = from.name.map { "“\($0)”" }
        switch from.kind {
        case "starting-point":
            let source = [name, from.repo.map { "(\($0))" }].compactMap { $0 }.joined(separator: " ")
            return from.draft
                ? Text("Drafted from \(source.isEmpty ? "a starting point" : source), check it. ").bold()
                    + Text("These parts are someone else’s words until you agree them.")
                : Text("Started from \(source.isEmpty ? "a starting point" : source)")
        case "past-work":
            return from.draft
                ? Text("Drafted from your past work, check it. ").bold() + Text("Claude wrote these parts from your notes; that folder stays as it is.")
                : Text("Started from your past work")
        default:
            return from.draft
                ? Text("Drafted from an idea Claude suggested, check it. ").bold() + Text("These parts are Claude’s draft until you agree them.")
                : Text("Started from an idea Claude suggested")
        }
    }
}

/// How Claude works with you, as a band on the pine field: the role's picture and name, the
/// step size as a lap of the loop, and what you decide as dots. "Suggested" until it's picked.
struct RoleBand: View {
    @Environment(AppModel.self) private var model
    let charter: PhoneCharter

    private var choices: CatalogSnapshot.Choices? { model.state.catalog?.value.choices }

    var body: some View {
        let role = choices?.roles.first { $0.id == charter.role }
        let card = RoleCards.all[charter.role]
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 10) {
                LoopGlyph(kind: .role, id: charter.role, size: 40, ink: .onField)
                    .frame(width: 56, height: 56)
                    .background(.white.opacity(0.1), in: .rect(cornerRadius: 16, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text("HOW CLAUDE WORKS WITH YOU").font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(.white.opacity(0.7))
                        if !charter.roleChosen { SuggestedBadge() }
                    }
                    Text(role?.label ?? card.map { "A \($0.name.lowercased())" } ?? charter.role.capitalized)
                        .font(Theme.heading(.title2)).foregroundStyle(.white)
                    Text(role?.line ?? card?.claude ?? "")
                        .font(.footnote).foregroundStyle(.white.opacity(0.8))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            Rectangle().fill(.white.opacity(0.12)).frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) { facts(divider: true) }
                VStack(alignment: .leading, spacing: 0) { facts(divider: false) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .pineField(radius: 20)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("charter-role")
    }

    @ViewBuilder private func facts(divider: Bool) -> some View {
        fact(kicker: "Checks in after", value: choices?.steps.first { $0.id == charter.step }?.label ?? RoleCards.stepLabel(charter.step)) {
            StepLap(at: charter.step, size: 34, road: .white.opacity(0.18), done: .rgb(0xe6f2ed), stop: .rgb(0x2a6559), you: .rgb(0xe8b03a))
        }
        if divider { Rectangle().fill(.white.opacity(0.12)).frame(width: 1) } else { Rectangle().fill(.white.opacity(0.12)).frame(height: 1) }
        fact(kicker: "You decide", value: choices?.involves.first { $0.id == charter.involve }?.label ?? RoleCards.involveLabel(charter.involve)) {
            SayDots(n: RoleCards.say(charter.involve), on: .rgb(0xe8b03a), off: .white.opacity(0.4))
        }
    }

    private func fact(kicker: String, value: String, @ViewBuilder art: () -> some View) -> some View {
        HStack(spacing: 10) {
            art().frame(width: 56)
            VStack(alignment: .leading, spacing: 1) {
                Text(kicker.uppercased()).font(.caption2.weight(.semibold)).tracking(0.7).foregroundStyle(.white.opacity(0.65))
                Text(value).font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One part of the charter: its heading, and its words or what goes there. It settles in when it
/// first shows, and washes amber once when it's just changed.
private struct PartCard: View {
    let part: PhoneCharter.Part
    let fresh: Bool
    let index: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var settled = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(part.heading).font(.footnote.weight(.semibold)).foregroundStyle(Theme.pine)
            if part.text.isEmpty {
                Text(part.hint).font(.subheadline).italic().foregroundStyle(Theme.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(part.text).font(.body).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(fresh ? Theme.amberSoft : (part.text.isEmpty ? Theme.paper : Theme.card), in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
            .strokeBorder(part.text.isEmpty ? Theme.line : Theme.line.opacity(0.8), style: StrokeStyle(lineWidth: 1, dash: part.text.isEmpty ? [4, 4] : [])))
        .opacity(settled || reduceMotion ? 1 : 0)
        .offset(y: settled || reduceMotion ? 0 : 12)
        .scaleEffect(settled || reduceMotion ? 1 : 0.98, anchor: .top)
        .onAppear {
            withAnimation(.spring(response: 0.55, dampingFraction: 0.82).delay(min(0.5, Double(index) * 0.045))) { settled = true }
        }
        .animation(.easeOut(duration: 0.3), value: fresh)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(part.text.isEmpty ? "\(part.heading): not set yet. \(part.hint)" : "\(part.heading): \(part.text)")
    }
}

private struct CharterLoading: View {
    @Environment(AppModel.self) private var model
    @Environment(\.loopSettingUp) private var settingUp

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if settingUp {
                // Just made: the Mac has it, and its charter follows in a moment.
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Setting up your loop on \(model.macName)…").font(.footnote).foregroundStyle(Theme.ink3)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("charter-setting-up")
            }
            VStack(alignment: .leading, spacing: 12) {
                RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.pineSoft).frame(height: 128)
                RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card).frame(height: 70)
                RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card).frame(height: 70)
            }
            .redacted(reason: .placeholder)
            .accessibilityElement()
            .accessibilityLabel("Opening the charter")
        }
    }
}

extension RoleCards {
    /// The step and involvement labels (role-info.ts), for when the catalog hasn't come yet.
    static func stepLabel(_ id: String) -> String {
        ["small": "A small step", "day": "A day’s work", "v1": "A finished first version"][id] ?? id
    }

    static func involveLabel(_ id: String) -> String {
        ["taste": "Taste and the big calls", "approve": "Approve each piece", "everything": "Everything"][id] ?? id
    }
}
