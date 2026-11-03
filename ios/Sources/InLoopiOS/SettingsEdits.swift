import InLoopKit
import SwiftUI

/// The You tab's writes (ADR-067): About me, what Claude remembers, keeping a loop out, the
/// voice. Each is a command the Mac applies once, and each may wait for a sleeping Mac
/// (`PhoneMethod.parityQueueable`), so they go into an outbox of their own, on disk, and drain
/// whenever the Mac answers. Their own outbox, not the notes', so Today never lists a voice
/// change as feedback. Until the Mac has them, the screens show them applied to the last
/// snapshot (`youSettings`) and say they're waiting.
@MainActor @Observable
final class SettingsEdits {
    /// As last read from the outbox (the actor owns the real list).
    private(set) var items: [OutboxItem] = []
    @ObservationIgnored let box: Outbox
    @ObservationIgnored var draining = false
    @ObservationIgnored var retry: Task<Void, Never>?

    init(store: FileStore?) {
        box = Outbox(store: store, accepts: PhoneMethod.parityQueueable)
        Task { await reload() }
    }

    func reload() async { items = await box.items }

    func remove(_ id: String) async {
        await box.remove(id)
        await reload()
    }

    /// A different Mac, or unpaired: what was waiting belonged to the old one.
    func clear() async {
        retry?.cancel()
        await box.clear()
        items = []
    }

    /// Not yet answered by the Mac.
    var pending: [OutboxItem] { items.filter { $0.state == .queued || $0.state == .waiting } }

    /// The Mac said no; shown until the person has seen it.
    var refused: [OutboxItem] { items.filter { $0.state == .rejected } }

    /// The pending edits a row cares about.
    func pending(_ method: String, where match: (JSONValue) -> Bool = { _ in true }) -> Bool {
        pending.contains { $0.method == method && match($0.envelope.call?.args.first ?? .null) }
    }
}

extension AppModel {
    enum EditOutcome: Equatable {
        /// The Mac has it.
        case done
        /// Kept on this iPhone; it goes when the Mac answers.
        case waiting
        /// The Mac said no, in its words.
        case refused(String)
        /// This iPhone couldn't keep it (out of space).
        case notSaved
    }

    /// Settings as the Mac last sent them, with this phone's edits that haven't reached it yet
    /// shown applied, in order. Nil until the first snapshot.
    var youSettings: SettingsSnapshot? {
        guard let s = state.settings else { return nil }
        var v = s.value
        for item in edits.items {
            let waiting = item.state == .queued || item.state == .waiting
            // Applied on the Mac, but its new snapshot may not be here yet (Connect publishes at
            // most once a minute, so a later download can still be the old one): show it a
            // while. Applying it again to a snapshot that has it changes nothing.
            let landed = item.state == .sent && Self.recent(item, now: now)
            if waiting || landed, let call = item.envelope.call { _ = v.apply(call) }
        }
        return v
    }

    /// An edit the Mac took within the last two minutes.
    static func recent(_ item: OutboxItem, now: Date) -> Bool {
        guard let at = item.answeredAt else { return false }
        return now.timeIntervalSince(at) < 120
    }

    /// The About me revision a new edit is made from: the one an edit the Mac just took answered
    /// with, else the one a still-waiting edit was made from (the new one replaces it), else the
    /// snapshot's.
    var aboutMeBase: String? {
        guard let s = state.settings else { return nil }
        let mine = edits.items.filter { $0.method == PhoneMethod.aboutMeSet }
        if let r = mine.last(where: { $0.state == .sent && Self.recent($0, now: now) })?.result?["aboutMeRev"]?.string {
            return r
        }
        if let r = mine.last(where: { $0.state == .queued })?.envelope.call?.args.dropFirst().first?.string { return r }
        return s.value.aboutMeRev
    }

    /// Sends a Settings change, or keeps it for the Mac. `replacing` drops earlier edits still
    /// waiting here that this one supersedes (a second About me edit replaces the first).
    @discardableResult
    func edit(_ method: String, _ args: [JSONValue], replacing: (OutboxItem) -> Bool = { _ in false }) async -> EditOutcome {
        precondition(PhoneMethod.parityQueueable.contains(method), "\(method) can't wait for the Mac")
        let superseded = edits.items.filter { $0.state == .queued && $0.relayed != true && replacing($0) }.map(\.id)
        let env = PhoneEnvelope.call(method, args, at: now)
        // The new one is kept first: if this iPhone can't keep it, the old one still waits.
        do { try await edits.box.enqueue(env, at: now) } catch { return .notSaved }
        for id in superseded { _ = await edits.box.withdraw(id) }
        await edits.reload()
        await drainEdits(force: true)
        guard let item = edits.items.first(where: { $0.id == env.id }) else { return .done }
        switch item.state {
        case .sent: return .done
        case .rejected: return .refused(item.message ?? "Your Mac couldn't do that.")
        case .queued, .waiting: return .waiting
        }
    }

    /// Takes back an edit that hasn't left this iPhone. False if it's already on its way.
    func takeBack(_ id: String) async -> Bool {
        let taken = await edits.box.withdraw(id)
        await edits.reload()
        return taken
    }

    /// Sends what's waiting, in order, when the Mac is there (called with the notes' outbox).
    func drainEdits(force: Bool = false) async {
        guard online, let transport, !edits.draining, !(await edits.box.pending.isEmpty) else { return }
        edits.draining = true
        defer { edits.draining = false }
        let before = Set(edits.items.filter { $0.state != .queued && $0.state != .waiting }.map(\.id))
        let clock: @Sendable () -> Date = { [clockOffset] in Date().addingTimeInterval(clockOffset) }
        await edits.box.drain(via: transport, at: clock, ignoreBackoff: force)
        await edits.reload()
        // Applied or refused: either way the Mac's Settings are worth reading again (a refused
        // About me needs the Mac's words and revision for the person to choose between).
        if edits.items.contains(where: { ($0.state == .sent || $0.state == .rejected) && !before.contains($0.id) }) {
            await refresh(.settings)
        }
        scheduleEditsRetry()
    }

    private func scheduleEditsRetry() {
        edits.retry?.cancel()
        edits.retry = Task { [weak self] in
            guard let self, let next = await self.edits.box.nextAttemptDate() else { return }
            try? await Task.sleep(for: .seconds(max(0.5, next.timeIntervalSince(self.now))))
            guard !Task.isCancelled else { return }
            await self.drainEdits()
        }
    }
}
