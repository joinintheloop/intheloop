import InLoopKit
import SwiftUI

/// The charter, to change by hand between meetings (the Mac's `CharterEditor`): how Claude works
/// with you (role, step size, what you decide) and every part. Saves through `charter:set`. A
/// refusal is shown in the Mac's words and the edit stays; with the Mac asleep the edit waits on
/// this iPhone and goes when it's back (`charter:set` is one of `PhoneMethod.parityQueueable`).
struct CharterEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let project: String
    let charter: PhoneCharter

    @State private var draft: [String: String] = [:]
    @State private var role: String?
    @State private var step: String?
    @State private var involve: String?
    @State private var saving = false
    @State private var error: String?

    /// What this iPhone already has waiting for the Mac, if anything.
    private var waiting: CharterPending.Patch? { CharterPending.shared.patch(project, model: model) }
    /// The charter as it will be once that lands: the editor starts from it.
    private var base: PhoneCharter { CharterPending.applied(charter, waiting) }

    private var choices: CatalogSnapshot.Choices? { model.state.catalog?.value.choices }
    private var shownRole: String { role ?? base.role }
    /// A newly picked role brings its own step and say, as in a meeting, until you pick one.
    private var shownStep: String { step ?? (role.flatMap { r in choices?.roles.first { $0.id == r }?.step } ?? base.step) }
    private var shownInvolve: String { involve ?? (role.flatMap { r in choices?.roles.first { $0.id == r }?.involve } ?? base.involve) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    if let from = charter.startedFrom { StartedFromNote(from: from) }
                    howClaudeWorks
                    ForEach(groups, id: \.self) { g in
                        VStack(alignment: .leading, spacing: 12) {
                            SectionLabel(text: g.isEmpty ? "Details" : g)
                            ForEach(charter.parts.filter { $0.group == g }) { p in field(p) }
                        }
                    }
                    Text("Claude reads this before every meeting and build.")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let error {
                    Label(error, systemImage: "exclamationmark.circle.fill")
                        .font(.subheadline.weight(.medium)).foregroundStyle(Theme.red)
                        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                        .background(.bar)
                        .accessibilityIdentifier("charter-error")
                }
            }
            .navigationTitle("Charter")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Save") { Task { await save() } }.fontWeight(.semibold)
                            .accessibilityIdentifier("charter-save")
                    }
                }
            }
            .interactiveDismissDisabled(!patch.isEmpty)
        }
        .tint(Theme.pine)
    }

    // MARK: How Claude works with you

    private var howClaudeWorks: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionLabel(text: "How Claude works with you")
            ScrollView(.horizontal) {
                HStack(spacing: 10) {
                    ForEach(RoleCards.ordered(choices?.roles ?? [], suggested: nil)) { r in
                        tile(on: shownRole == r.id, label: RoleCards.name(r.id, fallback: r.label)) {
                            LoopGlyph(kind: .role, id: r.id, size: 40)
                        } action: {
                            // Re-picking the saved role keeps the step and say saved with it.
                            role = r.id == base.role ? nil : r.id
                            step = nil; involve = nil
                        }
                        .frame(width: 84)
                        .accessibilityIdentifier("charter-role-\(r.id)")
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollIndicators(.hidden)
            .scrollClipDisabled()
            if let line = choices?.roles.first(where: { $0.id == shownRole })?.line {
                Text(line).font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            }
            Text("How far before checking in").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3).padding(.top, 4)
            row(choices?.steps ?? []) { s in
                tile(on: shownStep == s.id, label: s.label) { StepLap(at: s.id, size: 36) } action: { step = s.id }
            }
            Text("What you decide").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3).padding(.top, 4)
            row(choices?.involves ?? []) { x in
                tile(on: shownInvolve == x.id, label: x.label) { SayDots(n: RoleCards.say(x.id)).frame(height: 36) } action: { involve = x.id }
            }
            if choices == nil {
                Text("The choices come from your Mac; they show once it’s answered.").font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }

    private func row(_ items: [PhoneChoice], @ViewBuilder _ cell: @escaping (PhoneChoice) -> some View) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 10, alignment: .top)], spacing: 10) {
            ForEach(items) { cell($0) }
        }
    }

    private func tile(on: Bool, label: String, @ViewBuilder art: () -> some View, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { action() }
        } label: {
            VStack(spacing: 8) {
                art()
                Text(label).font(.caption.weight(.semibold)).foregroundStyle(on ? Theme.ink : Theme.ink2)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 12).padding(.horizontal, 6)
            .frame(maxWidth: .infinity, minHeight: 96, alignment: .top)
            .background(on ? Theme.pineSoft.opacity(0.55) : Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(on ? Theme.pine : Theme.line, lineWidth: on ? 2 : 1))
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }

    // MARK: The parts

    private var groups: [String] {
        var out: [String] = []
        for p in charter.parts where !out.contains(p.group) { out.append(p.group) }
        return out
    }

    private func field(_ p: PhoneCharter.Part) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(p.heading).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            TextField(p.hint, text: Binding(
                get: { draft[p.field] ?? (base.parts.first { $0.field == p.field }?.text ?? p.text) },
                set: { draft[p.field] = String($0.prefix(500)) }), axis: .vertical)
                .lineLimit(2...8)
                .font(.body)
                .padding(12)
                .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                .accessibilityLabel(p.heading)
                .accessibilityIdentifier("charter-part-\(p.field)")
        }
    }

    // MARK: Saving

    /// The whole edit against the Mac's charter: what waited, with this sheet's changes on top
    /// (a part changed back to what the Mac has drops out of it).
    private var patch: CharterPending.Patch {
        var out = CharterPending.Patch()
        for p in charter.parts {
            let now = draft[p.field] ?? base.parts.first { $0.field == p.field }?.text ?? p.text
            if now != p.text { out.parts[p.field] = now }
        }
        if shownRole != charter.role { out.role = shownRole }
        if shownStep != charter.step { out.step = shownStep }
        if shownInvolve != charter.involve { out.involve = shownInvolve }
        // Saving a draft, even unchanged, checks it (as the Mac's sheet does).
        if charter.startedFrom?.draft == true { out.confirm = true }
        return out
    }

    private func save() async {
        let patch = patch
        let waits = PhoneMethod.parityQueueable.contains(PhoneMethod.charterSet)
        guard !patch.isEmpty else {
            // Back to what the Mac has: nothing waits any more.
            if waiting != nil { CharterPending.shared.keep(project, patch, model: model) }
            dismiss()
            return
        }
        if !model.online, waits {
            CharterPending.shared.keep(project, patch, model: model)
            dismiss()
            return
        }
        saving = true
        error = nil
        defer { saving = false }
        switch await model.ask(PhoneMethod.charterSet, [.string(project), patch.json]) {
        case .success:
            if waiting != nil { CharterPending.shared.keep(project, CharterPending.Patch(), model: model) }
            await model.refresh(.loop(project))
            dismiss()
        case let .failure(.refused(m)):
            error = "Your Mac didn’t save it: \(m)"
        case let .failure(.notDelivered(m)):
            if waits {
                CharterPending.shared.keep(project, patch, model: model)
                dismiss()
            } else {
                error = m
            }
        }
    }
}

/// Charter edits made while the Mac was asleep, kept on this iPhone until it's back. Kept per
/// pairing, so an edit never goes to a different Mac that has a loop of the same name. Each is a
/// whole patch (setting a part twice is harmless), so sending one again never doubles anything.
@MainActor @Observable
final class CharterPending {
    static let shared = CharterPending()

    struct Patch: Codable, Equatable {
        var parts: [String: String] = [:]
        var role: String?
        var step: String?
        var involve: String?
        /// Send `parts` even when empty: saving checks a drafted charter ("check it").
        var confirm = false

        var isEmpty: Bool { parts.isEmpty && role == nil && step == nil && involve == nil && !confirm }

        var json: JSONValue {
            var o: [String: JSONValue] = [:]
            if !parts.isEmpty || confirm { o["parts"] = .object(parts.mapValues(JSONValue.string)) }
            if let role { o["role"] = .string(role) }
            if let step { o["step"] = .string(step) }
            if let involve { o["involve"] = .string(involve) }
            return .object(o)
        }

        /// A later edit on top of an earlier one.
        func merged(_ later: Patch) -> Patch {
            Patch(parts: parts.merging(later.parts) { _, b in b }, role: later.role ?? role,
                  step: later.step ?? step, involve: later.involve ?? involve, confirm: confirm || later.confirm)
        }
    }

    /// By pairing id, then loop.
    private var all: [String: [String: Patch]] = [:]
    private var sending = false
    private var retry: Task<Void, Never>?
    private static let key = "charter-pending"

    init() {
        if let data = UserDefaults.standard.data(forKey: Self.key),
           let saved = try? JSONDecoder().decode([String: [String: Patch]].self, from: data) { all = saved }
    }

    private static func mac(_ model: AppModel) -> String? { model.pairing?.id }

    func patch(_ project: String, model: AppModel) -> Patch? {
        Self.mac(model).flatMap { all[$0]?[project] }
    }

    /// Keeps an edit (replacing what waited for this loop: the editor sends the whole edit made
    /// on top of it), and sends it now if the Mac's there.
    func keep(_ project: String, _ patch: Patch, model: AppModel) {
        guard let mac = Self.mac(model) else { return }
        all[mac, default: [:]][project] = patch.isEmpty ? nil : patch
        persist()
        Task { await send(model) }
    }

    /// Sends what waited. A refusal is said on the loop's page; anything that still didn't reach
    /// the Mac goes again in half a minute while it's reachable, and on every reconnect.
    func send(_ model: AppModel) async {
        guard !sending, model.online, let mac = Self.mac(model) else { return }
        sending = true
        defer { sending = false }
        var missed = false
        for (project, patch) in all[mac] ?? [:] {
            switch await model.ask(PhoneMethod.charterSet, [.string(project), patch.json]) {
            case .success:
                // Only what was sent: an edit kept while it was on its way stays, and goes next.
                if all[mac]?[project] == patch { all[mac]?[project] = nil }
                await model.refresh(.loop(project))
            case let .failure(.refused(m)):
                if all[mac]?[project] == patch { all[mac]?[project] = nil }
                CharterNotes.shared.note[project] = "Your charter edit didn’t save: \(m)"
            case .failure(.notDelivered):
                missed = true
            }
        }
        persist()
        if missed || !(all[mac] ?? [:]).isEmpty {
            retry?.cancel()
            retry = Task { [weak self] in
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled else { return }
                await self?.send(model)
            }
        }
    }

    /// Forgets everything kept (unpairing).
    func clear() {
        all = [:]
        persist()
    }

    /// The charter as it will be once the edit lands, to show meanwhile.
    static func applied(_ c: PhoneCharter, _ p: Patch?) -> PhoneCharter {
        guard let p else { return c }
        var out = c
        out.parts = c.parts.map { part in
            var x = part
            if let t = p.parts[part.field] { x.text = t }
            return x
        }
        if let r = p.role { out.role = r; out.roleChosen = true }
        if let s = p.step { out.step = s }
        if let i = p.involve { out.involve = i }
        return out
    }

    private func persist() {
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: Self.key) }
    }
}
