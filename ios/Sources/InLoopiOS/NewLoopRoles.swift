import InLoopKit
import SwiftUI

// New loop's second half, on the pine field: who Claude is to you (the role cards, the Mac's
// kickoff design), how far it goes before checking in (a lap of the loop), and what you decide.

/// A page on the field: its eyebrow, title and line, then its content.
private struct FieldPage<Content: View>: View {
    let eyebrow: String
    let title: String
    let line: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 10) {
                    FieldEyebrow(text: eyebrow)
                    Text(title).font(Theme.heading(.title)).foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(line).font(.subheadline).foregroundStyle(.white.opacity(0.8))
                        .fixedSize(horizontal: false, vertical: true)
                }
                content()
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
    }
}

// MARK: - The role

struct NewLoopRolePage: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow

    private var catalog: CatalogSnapshot? { model.state.catalog?.value }

    var body: some View {
        let suggested = flow.suggestedRole(catalog)
        FieldPage(eyebrow: "How Claude works with you", title: "How do you want Claude involved?",
                  line: "Like hiring for a project: pick who Claude is to you. You can change it any time.") {
            let roles = RoleCards.ordered(catalog?.choices.roles ?? [], suggested: suggested)
            if roles.isEmpty {
                FieldNote(symbol: "ellipsis.circle", text: "The roles come from your Mac. You can decide in the first meeting instead.")
            }
            ForEach(Array(roles.enumerated()), id: \.element.id) { i, r in
                RoleCardView(choice: r, suggested: r.id == suggested, on: flow.role == r.id, othersPicked: flow.role != nil, index: i) {
                    withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { flow.pick(role: r.id, in: catalog?.choices) }
                }
            }
        }
        // The picked role's rhythm and what it's good for, in one place that changes with the pick.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let role = flow.role, let card = RoleCards.all[role] {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text("CHECKS IN").font(.caption2.weight(.semibold)).tracking(0.7).foregroundStyle(.white.opacity(0.7))
                        RhythmDots(n: card.rhythm, color: .rgb(0xe8b03a), line: .white.opacity(0.3))
                        Text(card.checks).font(.footnote).foregroundStyle(.white)
                    }
                    (Text("Good for ").foregroundStyle(.white.opacity(0.75))
                        + Text(card.goodFor).font(.system(.subheadline, design: .serif).italic()).foregroundStyle(.white))
                        .font(.subheadline)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20).padding(.vertical, 10)
                .background(Color.rgb(0x1d4a40).opacity(0.97))
                .id(role)
                .transition(.opacity)
                .animation(.easeInOut(duration: 0.2), value: role)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// A role as a picture card: what Claude does, what you do, how often it checks in, what it's good for.
struct RoleCardView: View {
    let choice: PhoneChoice
    let suggested: Bool
    let on: Bool
    /// Another card is picked (see `OptionRow.othersPicked`).
    var othersPicked = false
    var index = 0
    let action: () -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    var body: some View {
        let card = RoleCards.all[choice.id]
        Button(action: action) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 14) {
                    LoopGlyphTile(kind: .role, id: choice.id, tone: .mist, size: 64)
                    VStack(alignment: .leading, spacing: 6) {
                        if suggested { SuggestedBadge() }
                        Text(card?.name ?? choice.label).font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                        if let card {
                            line("Claude", card.claude)
                            line("You", card.you)
                        } else {
                            Text(choice.line).font(.subheadline).foregroundStyle(Theme.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                    PickMark(on: on)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PickCard.fill(on: on, scheme: scheme), in: .rect(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(on ? Theme.pine : .clear, lineWidth: 2.5))
            .shadow(color: .black.opacity(on ? 0.3 : 0.14), radius: on ? 20 : 8, y: on ? 12 : 5)
            .scaleEffect(on ? 1 : 0.985)
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .opacity(shown || reduceMotion ? (on || !othersPicked ? 1 : 0.82) : 0)
        .offset(y: shown || reduceMotion ? 0 : 14)
        .onAppear {
            withAnimation(.spring(response: 0.5, dampingFraction: 0.85).delay(Double(index) * 0.05)) { shown = true }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibility(card))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("role-\(choice.id)")
    }

    private func line(_ who: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(who.uppercased()).font(.caption2.weight(.semibold)).tracking(0.7).foregroundStyle(Theme.pine)
            Text(text).font(.subheadline).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func accessibility(_ card: RoleCards.Card?) -> String {
        guard let card else { return "\(choice.label). \(choice.line)" }
        return "\(card.name)\(suggested ? ", suggested" : ""). Claude: \(card.claude) You: \(card.you) Checks in: \(card.checks). Good for \(card.goodFor)."
    }
}

struct SuggestedBadge: View {
    var body: some View {
        Text("Suggested")
            .font(.caption2.weight(.bold))
            .foregroundStyle(Color.rgb(0x5a3a05))
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Color.rgb(0xe8b03a), in: .capsule)
    }
}

// MARK: - The step size

struct NewLoopStepPage: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow

    private var choices: CatalogSnapshot.Choices? { model.state.catalog?.value.choices }

    var body: some View {
        let suggested = choices?.roles.first { $0.id == flow.role }?.step
        FieldPage(eyebrow: "Checking in", title: "How far should Claude go before checking in?",
                  line: "The loop is one lap: Claude sets off from the break, and the dot is where it stops to show you.") {
            VStack(spacing: 6) {
                StepLap(at: flow.step, size: 124, road: .white.opacity(0.16), done: .rgb(0xe6f2ed), stop: .rgb(0x2a6559), you: .rgb(0xe8b03a))
                Text(choices?.steps.first { $0.id == flow.step }?.label ?? " ")
                    .font(Theme.heading(.title3)).foregroundStyle(.white)
                    .contentTransition(.opacity)
                    .animation(.easeInOut(duration: 0.2), value: flow.step)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            ForEach(choices?.steps ?? []) { s in
                OptionRow(label: s.label, line: s.line, on: flow.step == s.id, suggested: s.id == suggested) {
                    StepLap(at: s.id, size: 40)
                } action: {
                    withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { flow.step = s.id }
                }
                .accessibilityIdentifier("step-\(s.id)")
            }
        }
    }
}

// MARK: - What you decide, and Create

struct NewLoopInvolvePage: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow

    private var catalog: CatalogSnapshot? { model.state.catalog?.value }

    var body: some View {
        let suggested = catalog?.choices.roles.first { $0.id == flow.role }?.involve
        FieldPage(eyebrow: flow.roleSkipped ? "Ready" : "You decide",
                  title: flow.roleSkipped ? "Ready to start" : "What do you want to decide?",
                  line: flow.roleSkipped ? "Claude asks how you want it involved in your first meeting."
                      : "Claude decides the rest, and says what it decided.") {
            if !flow.roleSkipped {
                ForEach(Array((catalog?.choices.involves ?? []).enumerated()), id: \.element.id) { i, x in
                    OptionRow(label: x.label, line: x.line, on: flow.involve == x.id, suggested: x.id == suggested) {
                        SayDots(n: i + 1).frame(width: 40)
                    } action: {
                        withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { flow.involve = x.id }
                    }
                    .accessibilityIdentifier("involve-\(x.id)")
                }
            }
            YourLoop(flow: flow)
        }
    }
}

/// The new loop at a glance before it's made: its name (yours to change), what it starts from,
/// how Claude works with you, and whether it's part of another loop.
private struct YourLoop: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    @Bindable var flow: NewLoopFlow

    private var catalog: CatalogSnapshot? { model.state.catalog?.value }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionLabel(text: "Your loop")
            VStack(alignment: .leading, spacing: 4) {
                Text("Called").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                TextField("Named from what you wrote", text: Binding(
                    get: { flow.nameEdited ?? flow.title(catalog) },
                    set: { flow.nameEdited = String($0.prefix(80)) }))
                    .font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                    .submitLabel(.done)
                    .padding(.horizontal, 12).frame(minHeight: 46)
                    .background(Theme.paper, in: .rect(cornerRadius: 12, style: .continuous))
                    .accessibilityLabel("Called")
                    .accessibilityIdentifier("new-loop-name")
            }
            fact(glyph: (.template, start.glyph), title: start.title, detail: start.detail)
            if let role = flow.role, !flow.roleSkipped {
                fact(glyph: (.role, role), title: RoleCards.name(role, fallback: catalog?.choices.roles.first { $0.id == role }?.label),
                     detail: [catalog?.choices.steps.first { $0.id == flow.step }?.label, catalog?.choices.involves.first { $0.id == flow.involve }?.label]
                        .compactMap { $0 }.joined(separator: " · "))
            } else {
                fact(glyph: (.template, "open"), title: "How Claude works", detail: "You decide together in the first meeting")
            }
            if flow.review == nil, !parents.isEmpty {
                Menu {
                    Picker("Part of", selection: $flow.parent) {
                        Text("It stands alone").tag("")
                        ForEach(parents) { p in Text("Part of \(p.title)").tag(p.name) }
                    }
                } label: {
                    HStack {
                        Text("Part of").font(.subheadline).foregroundStyle(Theme.ink3)
                        Spacer()
                        Text(parents.first { $0.name == flow.parent }?.title ?? "It stands alone")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Theme.pine)
                    }
                    .frame(minHeight: 44)
                }
                .accessibilityHint("A part shares that loop’s notes and sits under it")
            }
            if !model.online {
                // ADR-074: which case it is, and a way into what fixes it.
                ReachButton(identifier: "new-loop-reach") {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Label("\(model.reach?.headline ?? "\(model.macName) isn\u{2019}t answering"). Making a loop needs it, so this waits for it; nothing is sent until it answers.",
                              systemImage: model.reach?.symbol ?? "moon.zzz")
                            .font(.footnote).foregroundStyle(Theme.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                    }
                }
            }
        }
        .padding(16)
        .background(scheme == .dark ? Theme.card : .rgb(0xfffdf9), in: .rect(cornerRadius: 20, style: .continuous))
        .shadow(color: .black.opacity(0.16), radius: 10, y: 6)
        .padding(.top, 6)
    }

    private var parents: [LoopSummary] { (model.state.home?.value.loops ?? []).filter { $0.parent == nil } }

    private var start: (glyph: String, title: String, detail: String) {
        if let r = flow.review { return ("starting-point", "From \(r.name)", "\(r.source.owner)/\(r.source.repo)") }
        if let s = flow.picked(catalog) { return (s.id, s.label, s.promise ?? s.blurb) }
        return ("open", "From scratch", "You set it up together in your first meeting")
    }

    private func fact(glyph: (LoopGlyph.Kind, String), title: String, detail: String) -> some View {
        HStack(spacing: 12) {
            LoopGlyphTile(kind: glyph.0, id: glyph.1, tone: glyph.0 == .role ? .mist : TemplateTone.of(glyph.1), size: 40)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

/// One choice on the field: a small picture, its name and line, picked or not.
struct OptionRow<Art: View>: View {
    let label: String
    let line: String
    let on: Bool
    var suggested = false
    /// Another row is picked: this one steps back a little, so the pick reads at a glance.
    var othersPicked = true
    @ViewBuilder var art: () -> Art
    let action: () -> Void

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 14) {
                art().frame(width: 44)
                VStack(alignment: .leading, spacing: 3) {
                    if suggested { SuggestedBadge() }
                    Text(label).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text(line).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                PickMark(on: on)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PickCard.fill(on: on, scheme: scheme), in: .rect(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(on ? Theme.pine : .clear, lineWidth: 2.5))
            .shadow(color: .black.opacity(on ? 0.28 : 0.1), radius: on ? 16 : 6, y: on ? 8 : 4)
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .opacity(on || !othersPicked ? 1 : 0.82)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }
}


/// The picked card's fill: a sage tint, so the pick reads before you find its mark.
enum PickCard {
    static func fill(on: Bool, scheme: ColorScheme) -> Color {
        if scheme == .dark { return on ? .rgb(0x21403a) : Theme.card }
        return on ? .rgb(0xe9f3ee) : .rgb(0xfffdf9)
    }
}

/// Picked or not, at the end of a choice: an empty ring, or a filled pine circle with a check.
/// Both are always there and only fade and scale, so moving the pick never inserts or removes a
/// view (a removal transition here once left a grey snapshot tile on the row being left).
struct PickMark: View {
    let on: Bool

    var body: some View {
        ZStack {
            Circle().strokeBorder(Theme.line, lineWidth: 2)
                .opacity(on ? 0 : 1)
            Circle().fill(Theme.pine)
                .overlay(Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.onPine))
                .scaleEffect(on ? 1 : 0.5)
                .opacity(on ? 1 : 0)
        }
        .frame(width: 26, height: 26)
        .accessibilityHidden(true)
    }
}
