import InLoopKit
import SwiftUI

/// The Outer Loop on the iPhone (ADR-069): "you, and everything around your loops". A brain
/// dump is said or typed here and sorted on the Mac (the phone holds no model credential); the
/// review's Keep, Skip and Move go to the Mac as they're tapped. Nothing is written until Keep.
///
/// A dump goes live, never through the outbox: the review follows its id while Claude sorts, so
/// one that doesn't reach the Mac stays in the sheet, word for word, to send again.
@MainActor @Observable
final class OuterLoop {
    /// The Outer Loop's page as the Mac last answered it.
    private(set) var view: PhoneOuterView?
    /// What's being written in the Brain dump sheet: kept while it's closed and when it didn't go.
    var draft = ""
    /// Bumped when the paired Mac changes: an answer to a request made before is dropped.
    private var generation = 0

    /// A different Mac, or none: the old one's dumps and an unsent draft are never shown to (or
    /// sent to) the next one.
    func reset() {
        generation += 1
        view = nil
        draft = ""
    }

    /// This Mac sorts brain dumps (`outer` in Today's capabilities). An older Mac doesn't, so
    /// nothing offers it.
    func supported(_ model: AppModel) -> Bool { model.state.capabilities?.contains("outer") == true }

    /// Dumps still waiting for the person (sorting, failed, or with suggestions to review).
    var waiting: [PhoneOuterDump] { view?.toReview ?? [] }

    func refresh(_ model: AppModel) async {
        guard supported(model), model.reachable else { return }
        let asked = generation
        if case let .success(v) = await model.ask(PhoneMethod.outerView, as: PhoneOuterView.self), asked == generation { view = v }
    }

    /// Sends a brain dump: its id, or why it didn't go (the words stay in `draft`).
    func send(_ text: String, _ model: AppModel) async -> Result<String, AppModel.ParityError> {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let asked = generation
        switch await model.ask(PhoneMethod.outerDump, [.string(t)]) {
        case let .success(v):
            guard let id = v?["id"]?.string else { return .failure(.refused("Your Mac's answer didn't read.")) }
            guard asked == generation else { return .failure(.refused("Your iPhone is paired with a different Mac now.")) }
            draft = ""
            // Shown sorting at once; the Mac's own copy replaces it on the next look.
            let flat = t.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            view = (view ?? PhoneOuterView()).replacing(PhoneOuterDump(
                id: id, from: "phone", at: ISODate.string(model.now), status: PhoneOuterDump.sorting,
                excerpt: String(flat.prefix(160)), pending: 0, items: []))
            return .success(id)
        case let .failure(e):
            return .failure(e)
        }
    }

    /// Asks the Mac every 3 seconds, for about 90, until that dump is sorted (or failed). Nil
    /// while it's still sorting: no event is relayed for it.
    func waitForSort(_ id: String, _ model: AppModel) async -> PhoneOuterDump? {
        let end = Date().addingTimeInterval(90)
        while Date() < end, !Task.isCancelled {
            try? await Task.sleep(for: .seconds(view?.dump(id) == nil ? 0.5 : 3))
            await refresh(model)
            if let d = view?.dump(id), !d.isSorting { return d }
        }
        return nil
    }

    /// Keep, Skip, Undo or Move one suggestion. Nil when it's done, else what to say.
    func decide(_ dump: String, _ item: String, _ decision: OuterDecision, _ model: AppModel) async -> String? {
        let asked = generation
        switch await model.ask(PhoneMethod.outerDecide, [.string(dump), .string(item), decision.json], as: PhoneOuterDump.self) {
        case let .success(after):
            guard asked == generation else { return nil }
            view = (view ?? PhoneOuterView()).replacing(after)
            // A kept one can change About me, what Claude remembers, a board or the loops.
            if case .keep = decision { Task { await model.refresh(.settings); await model.refreshHome() } }
            return nil
        case let .failure(.refused(why)): return why
        case .failure(.notDelivered): return OuterLoop.needsMac
        }
    }

    /// Sorts a failed dump again.
    func retry(_ id: String, _ model: AppModel) async -> String? {
        switch await model.ask(PhoneMethod.outerRetry, [.string(id)]) {
        case .success:
            if var d = view?.dump(id) {
                d.status = PhoneOuterDump.sorting
                d.error = nil
                view = view?.replacing(d)
            }
            return nil
        case let .failure(.refused(why)): return why
        case .failure(.notDelivered): return OuterLoop.needsMac
        }
    }

    static let needsMac = "This needs your Mac, and it didn\u{2019}t answer. Nothing changed; try again when it\u{2019}s awake."
}

/// The Brain dump sheet: a new one, or the review of one already sent.
struct BrainDumpOpen: Identifiable, Equatable {
    let id = UUID()
    /// The dump to review; nil to write a new one.
    var dump: String?
}

// MARK: - Where it's offered

/// Today's quiet entry: one slim card under what needs you. "Brain dump" starts one; when
/// suggestions are waiting, a second line opens their review.
struct BrainDumpEntry: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.outer.supported(model) {
            let waiting = model.outer.waiting.first
            VStack(alignment: .leading, spacing: 0) {
                Button { model.brainDump = BrainDumpOpen() } label: {
                    HStack(spacing: 14) {
                        BrainDumpTile(working: waiting?.isSorting == true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Brain dump").font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                            Text("Say everything on your mind. Claude sorts it across your loops.")
                                .font(.subheadline).foregroundStyle(Theme.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.footnote.weight(.bold)).foregroundStyle(Theme.ink3)
                    }
                    .padding(14)
                    .contentShape(.rect)
                }
                .buttonStyle(PressableStyle())
                .accessibilityIdentifier("today-braindump")
                .accessibilityHint("Opens a big box to type or dictate into. Nothing is saved until you keep it.")
                if let waiting {
                    Rectangle().fill(Theme.line).frame(height: 1).padding(.leading, 72)
                    Button { model.brainDump = BrainDumpOpen(dump: waiting.id) } label: {
                        HStack(spacing: 10) {
                            Text(WaitingDump.line(waiting))
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 4)
                            if waiting.pending > 0 { CountPill(count: waiting.pending) }
                        }
                        .padding(.leading, 72).padding(.trailing, 14).padding(.vertical, 12)
                        .contentShape(.rect)
                    }
                    .buttonStyle(PressableStyle())
                    .accessibilityIdentifier("today-braindump-review")
                }
            }
            .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
            // A dump closed while Claude sorts it: follow it here, so the line says when it's ready.
            .task(id: "\(waiting?.id ?? "")-\(waiting?.isSorting ?? false)-\(model.brainDump == nil)") {
                guard let waiting, waiting.isSorting, model.brainDump == nil else { return }
                _ = await model.outer.waitForSort(waiting.id, model)
            }
        }
    }
}

/// The brain dump's mark: the Open O on a small sage field, turning while Claude sorts.
struct BrainDumpTile: View {
    var working = false
    var side: CGFloat = 44

    var body: some View {
        RoundedRectangle(cornerRadius: side * 0.3, style: .continuous)
            .fill(LinearGradient(colors: [Theme.fieldLit, Theme.field, Theme.fieldDeep], startPoint: .topLeading, endPoint: .bottomTrailing))
            .frame(width: side, height: side)
            .overlay {
                OpenOMark(size: side * 0.52, look: working ? .working : .rest, arc: Theme.onField, dot: Theme.amber)
            }
            .accessibilityHidden(true)
    }
}

/// An amber count, as Today's sections show what needs you.
struct CountPill: View {
    let count: Int
    var body: some View {
        Text("\(count)")
            .font(.caption.weight(.bold).monospacedDigit())
            .foregroundStyle(Theme.amberInk)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Theme.amberSoft, in: .capsule)
            .accessibilityLabel("\(count) to review")
    }
}

enum WaitingDump {
    /// One line about a dump that wants something.
    static func line(_ d: PhoneOuterDump) -> String {
        if d.isSorting { return "Claude is sorting your brain dump\u{2026}" }
        if d.isFailed { return "Claude couldn\u{2019}t sort one yet. Try again" }
        return d.pending == 1 ? "1 suggestion to review" : "\(d.pending) suggestions to review"
    }

    /// Where it came from and when: "From your iPhone · 2 hours ago".
    static func when(_ d: PhoneOuterDump, now: Date) -> String {
        let from = d.from == "phone" ? "From your iPhone" : "From your Mac"
        guard let at = d.date else { return from }
        return "\(from) \u{B7} \(Words.ago(at, now: now))"
    }
}

/// The You tab's Outer Loop: Brain dump, and any dump still waiting for its review.
struct OuterLoopSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.outer.supported(model) {
            Section {
                Button { model.brainDump = BrainDumpOpen() } label: {
                    HStack(spacing: 0) {
                        SettingsRow(glyph: .dump, title: "Brain dump", subtitle: "Say a lot at once. Claude sorts it.")
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.7))
                    }
                }
                .foregroundStyle(Theme.ink)
                .accessibilityIdentifier("you-braindump")
                .youRow()
                ForEach(model.outer.waiting) { d in
                    Button { model.brainDump = BrainDumpOpen(dump: d.id) } label: {
                        HStack(spacing: 14) {
                            BrainDumpTile(working: d.isSorting, side: 30)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\u{201C}\(d.excerpt)\u{201D}").font(.body).foregroundStyle(Theme.ink).lineLimit(2)
                                Text("\(WaitingDump.when(d, now: model.now)) \u{B7} \(WaitingDump.line(d))")
                                    .font(.subheadline).foregroundStyle(Theme.ink3).lineLimit(2)
                            }
                            Spacer(minLength: 8)
                            if d.pending > 0 { CountPill(count: d.pending) }
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.7))
                        }
                        .padding(.vertical, 3)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("Opens its review")
                    .youRow()
                }
            } header: {
                YouSectionHeader("Outer Loop")
            } footer: {
                Text("You, and everything around your loops. Nothing Claude sorts is saved until you keep it.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }
}
