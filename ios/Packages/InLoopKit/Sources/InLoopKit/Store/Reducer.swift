import Foundation

/// Something that happened: the Mac said something, the connection changed, or the person did
/// something the screen should show before the Mac answers.
public enum Action: Sendable {
    case connecting
    case connected(Hello, at: Date, route: AppState.Route = .lan)
    case disconnected(TransportError, at: Date)
    case unpaired
    case received(PhoneEnvelope, at: Date)
    /// A snapshot from the cache at launch, before the Mac has answered.
    case restored(SnapshotCache.Entry)
    /// The phone started a meeting (`meeting:start` with the phone channel).
    case startingMeeting(project: String, title: String, at: Date)
    /// The Mac said no to starting it: forget the meeting the phone drew in advance.
    case startRefused
    /// The phone is following a meeting it saw on Today's live banner.
    case following(project: String, title: String)
    /// The person typed a line in the meeting (shown at once; the Mac's echo is folded in).
    case said(String)
    /// A quiet line from this phone in the meeting's chat (Claude's voice changed, ADR-082).
    case noted(String)
    /// This phone cut Claude off mid-reply: mark the line (the Mac is told with `meeting:cut`).
    case cut(text: String, said: String, unsaid: String)
    case answering(askId: String)
    case answerFailed(askId: String, message: String)
    case rated(Int)
    case meetingProblem(String?)
    /// The person closed the After card.
    case closeMeeting
    /// The Mac answered `phone:hello`: this phone's name there (ADR-067).
    case welcomed(PhoneWelcome)
    /// The Mac made a loop this phone asked for: show it from the answer until Today has it.
    case loopMade(LoopSummary, at: Date)
    /// The Mac's answer to `meeting:job` (tell, cancel): the job as it is now (ADR-095).
    case jobAnswered(PhoneJob, at: Date)
    /// `meeting:jobs`' answer after (re)connecting: the meeting's jobs as the Mac has them now.
    case jobsFetched([PhoneJob], at: Date)
}

/// What the app should do after an action. The reducer stays pure; `AppModel` runs these.
public enum Effect: Sendable, Equatable {
    case refreshHome
    case refreshLoop(String)
    /// Read a snapshot again (ADR-067): a board whose pins changed, say.
    case refresh(SnapshotRequest)
}

/// The app's one state transition. Pure: no I/O, no clock; times come in with the actions.
@discardableResult
public func reduce(_ state: inout AppState, _ action: Action) -> [Effect] {
    switch action {
    case .connecting:
        if case .online = state.connection { return [] }
        state.connection = .connecting
        return []

    case let .connected(hello, at, route):
        state.connection = .online(since: at, route: route)
        state.macName = hello.mac
        state.lastContact = at
        state.macAway = nil
        state.meeting?.stale = false
        return [.refreshHome]

    case let .disconnected(error, at):
        let reason: AppState.OfflineReason = switch error {
        case .unreachable, .relayed, .betterRoute, .tooLarge: .unreachable
        case .unpaired: .unpaired
        case let .badResponse(m): .incompatible(m)
        case .asleep: .asleep
        case .removed: .removed
        }
        if case let .asleep(since?) = error {
            // The Mac's own last word, from the relay: "asleep since 9:40".
            state.connection = .offline(since: since, reason: .asleep)
        } else if case let .offline(since, old) = state.connection, old == reason {
            state.connection = .offline(since: since, reason: reason)
        } else {
            state.connection = .offline(since: state.lastContact ?? at, reason: reason)
        }
        state.meeting?.stale = true
        state.stream = nil
        return []

    case .unpaired:
        state = AppState()
        return []

    case let .restored(entry):
        apply(snapshot: entry.envelope, at: entry.receivedAt, to: &state, fromCache: true)
        return []

    case let .received(env, at):
        state.lastContact = at
        switch env.body {
        case .snapshot:
            apply(snapshot: env, at: at, to: &state, fromCache: false)
            return []
        case let .events(batch):
            return apply(batch: batch, at: at, to: &state)
        case let .hello(h):
            state.macName = h.mac
            return []
        case .result, .call, .other:
            return []
        }

    case let .startingMeeting(project, title, at):
        state.meeting = LiveMeeting(project: project, title: title, fromPhone: true, startedAt: at)
        return []

    case .startRefused:
        if state.meeting?.fromPhone == true, state.meeting?.transcript.isEmpty == true { state.meeting = nil }
        return [.refreshHome]

    case let .following(project, title):
        if state.meeting == nil || state.meeting?.ended == true {
            state.meeting = LiveMeeting(project: project, title: title)
        }
        return []

    case let .cut(text, said, unsaid):
        state.meeting?.markCut(text, said: said, unsaid: unsaid)
        return []

    case let .said(text):
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        state.meeting?.add(.you, t)
        state.meeting?.echoes.append(t)
        return []

    case let .noted(text):
        state.meeting?.add(.note, text)
        return []

    case let .answering(id):
        state.meeting?.answering = id
        return []

    case let .answerFailed(id, message):
        if state.meeting?.answering == id { state.meeting?.answering = nil }
        state.meeting?.problem = message
        return []

    case let .rated(score):
        state.meeting?.rated = score
        if case let .rate(id)? = state.meeting?.ask {
            state.meeting?.ratedAsk = id
            state.meeting?.ask = nil
        }
        return []

    case let .meetingProblem(message):
        state.meeting?.problem = message
        return []

    case let .welcomed(w):
        state.welcome = w
        return []

    case let .loopMade(loop, at):
        if state.home?.value.loops.contains(where: { $0.name == loop.name }) != true {
            state.made[loop.name] = Stamped(value: loop, rev: 0, receivedAt: at)
        }
        return []

    case let .jobAnswered(job, at):
        state.meeting?.apply(job: job, at: at)
        return []

    case let .jobsFetched(jobs, at):
        state.meeting?.replaceJobs(with: jobs, at: at)
        return []

    case .closeMeeting:
        state.meeting = nil
        return [.refreshHome]
    }
}

private func apply(snapshot env: PhoneEnvelope, at: Date, to state: inout AppState, fromCache: Bool) {
    guard let snap = env.snapshot else { return }
    switch snap.content {
    case let .home(home):
        // A cached copy never replaces a newer one; from the Mac, a lower rev means it restarted.
        if fromCache, let current = state.home, current.receivedAt >= at { return }
        state.home = Stamped(value: home, rev: snap.rev, receivedAt: at)
        if state.macName == nil { state.macName = home.mac.name }
        guard !fromCache else { return }
        // A loop made here is Today's once it's listed; one the Mac never lists goes after a while.
        let listed = Set(home.loops.map(\.name))
        state.made = state.made.filter { !listed.contains($0.key) && at.timeIntervalSince($0.value.receivedAt) < 10 * 60 }
        reconcile(&state, live: home.live, at: at)
    case let .loop(loop):
        let name = snap.project ?? loop.loop.name
        if fromCache, let current = state.loops[name], current.receivedAt >= at { return }
        state.loops[name] = Stamped(value: loop, rev: snap.rev, receivedAt: at)
    case let .moodboards(m):
        if fromCache, let current = state.moodboards, current.receivedAt >= at { return }
        state.moodboards = Stamped(value: m, rev: snap.rev, receivedAt: at)
    case let .board(b):
        let key = snap.board ?? b.key ?? ""
        if fromCache, let current = state.boards[key], current.receivedAt >= at { return }
        state.boards[key] = Stamped(value: b, rev: snap.rev, receivedAt: at)
    case let .catalog(c):
        if fromCache, let current = state.catalog, current.receivedAt >= at { return }
        state.catalog = Stamped(value: c, rev: snap.rev, receivedAt: at)
    case let .settings(x):
        if fromCache, let current = state.settings, current.receivedAt >= at { return }
        state.settings = Stamped(value: x, rev: snap.rev, receivedAt: at)
    case .other:
        break
    }
}

private func apply(batch: EventBatch, at: Date, to state: inout AppState) -> [Effect] {
    var effects: [Effect] = []
    if let pos = state.stream {
        if pos.boot != batch.boot || batch.seq > pos.seq + 1 {
            // A restarted Mac or missed batches: what's on screen may be behind. Re-read Today.
            effects.append(.refreshHome)
        } else if batch.seq <= pos.seq {
            return [] // already seen (a replay after reconnecting)
        }
    }
    state.stream = .init(boot: batch.boot, seq: batch.seq)
    for e in batch.events {
        effects += apply(event: e, at: at, to: &state)
    }
    var seen = Set<Effect>()
    return effects.filter { seen.insert($0).inserted }
}

extension Effect: Hashable {}

private func apply(event: PhoneEvent, at: Date, to state: inout AppState) -> [Effect] {
    // The loop's words are this meeting's only (B23), whether or not this phone followed it.
    if case .meetingEnded = event.kind { state.hears = []; state.names = [:] }
    switch event.kind {
    case .projectsChanged:
        var effects: [Effect] = [.refreshHome]
        if let p = state.meeting?.project { effects.append(.refreshLoop(p)) }
        return effects
    case let .build(status, text, project):
        if var m = state.meeting, m.isWrappingUp, project == nil || project == m.project {
            if !text.isEmpty, m.builds.last != text { m.builds.append(text) }
            m.buildStatus = status
            state.meeting = m
        }
        return status == "done" || status == "failed" ? [.refreshHome] : []
    case let .hears(words):
        state.hears = words
        return []
    case let .names(list):
        // Each reply's names join the meeting's; a sentence said again later still has them.
        for n in list { state.names[NameIpa.key(n.word)] = n }
        if state.names.count > 400 { state.names = Dictionary(list.map { (NameIpa.key($0.word), $0) }, uniquingKeysWith: { _, last in last }) }
        return []
    case let .says(list):
        // Not about one meeting: kept for the next too, until the Mac sends a newer list.
        state.says = list
        return []
    case .other, .error:
        if case let .error(message) = event.kind { state.meeting?.problem = message }
        // ADR-074: the Mac's last word before it sleeps or In the Loop quits.
        if event.type == "mac-away" { state.macAway = AppState.MacAway(rawValue: event.raw["why"]?.string ?? "") ?? .sleep }
        return []
    default:
        break
    }

    // Everything else is about the meeting: start following one if this is the first word of it.
    if state.meeting == nil || (state.meeting?.ended == true && startsMeeting(event.kind)) {
        guard startsMeeting(event.kind) else { return [] }
        let live = state.home?.value.live
        state.meeting = LiveMeeting(project: live?.project, title: live?.title)
    }
    guard var m = state.meeting else { return [] }
    switch event.kind {
    case let .host(text):
        m.add(.claude, text)
        // With Claude's voice off (every meeting the phone takes) no `spoken` events come, so the
        // caption is the reply's last sentence: the one that asks or lands.
        if !m.voiced { m.caption = lastSentence(text) }
    case let .bridge(text):
        m.bridge = text
        m.bridgeSeq += 1
    case let .spoken(text):
        m.caption = text
        m.voiced = true
    case let .hostCut(text, said, unsaid):
        m.markCut(text, said: said, unsaid: unsaid)
    case let .you(text):
        // The phone shows a typed line at once; the Mac's echo of it is the same line.
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let i = m.echoes.firstIndex(of: t) { m.echoes.remove(at: i) } else { m.add(.you, t) }
    case let .note(text):
        m.add(.note, text.replacingOccurrences(of: "[builder] ", with: ""))
    case let .stage(item, segment):
        // A decision comes with its ask and shows as a sheet; the stage keeps the work behind it.
        if case .decision = item {
            m.decisionOnStage = true
        } else {
            m.stage = item
            m.decisionOnStage = false
            // A page keeps the last picture up until its own arrives (no flash of nothing); a
            // slide or a note is drawn on the phone, so an old picture would be wrong.
            m.stagePicturePending = item.hasPicture
            if !item.hasPicture { m.stagePicture = nil }
        }
        if let segment { m.segment = segment; m.seen.insert(segment) }
    case let .segment(segment):
        m.segment = segment
        m.seen.insert(segment)
    case let .stageImage(image):
        // The decision's own (empty) picture mustn't take the work from behind the sheet.
        guard !m.decisionOnStage else { break }
        m.stagePicture = image.parts.isEmpty ? nil : image
        m.stagePicturePending = false
    case let .presence(p):
        m.presence = p
    case let .ask(ask):
        m.ask = ask
        m.answering = nil
        m.problem = nil
        if case .rate = ask { m.wrapping = true }
    case let .answered(id, text):
        if let ask = m.ask, ask.id == id {
            if case let .choice(_, question, options) = ask {
                let answer = text.isEmpty ? nil : chosenLabel(text, options)
                if let answer { m.decided.append(.init(question: question, answer: answer)) }
            } else if case let .confirm(_, summary) = ask, !text.isEmpty {
                m.decided.append(.init(question: summary, answer: text))
            } else if case .rate = ask {
                m.ratedAsk = id
            }
            m.ask = nil
        }
        if m.answering == id { m.answering = nil }
    case let .plan(plan):
        m.plan = plan
    case let .booked(id, when):
        m.booked = .init(meetingId: id, when: when)
    case let .meetingEnded(id):
        m.ended = true
        m.endedMeetingId = id ?? "ended"
        if case .rate = m.ask {} else { m.ask = nil }
        m.presence = .idle
    case let .speaking(on):
        if !on { m.voiced = false }
    case let .job(job):
        // Only for the meeting on now: a job never starts one.
        m.apply(job: job, at: at)
    default:
        break
    }
    state.meeting = m
    if case .meetingEnded = event.kind {
        var effects: [Effect] = [.refreshHome]
        if let p = m.project { effects.append(.refreshLoop(p)) }
        return effects
    }
    return []
}

private func startsMeeting(_ kind: PhoneEvent.Kind) -> Bool {
    switch kind {
    case .host, .spoken, .stage, .ask, .plan, .you: true
    default: false
    }
}

/// Squares the phone's meeting with what the Mac says is on (Today's `live`), after a gap or a
/// race: fills in a meeting that started from its events alone, ends one that ended while the
/// phone was away, and drops one that never got going.
private func reconcile(_ state: inout AppState, live: HomeSnapshot.Live?, at: Date) {
    if let live {
        let liveStart = ISODate.parse(live.startedAt)
        if var m = state.meeting, !m.ended, sameMeeting(m, live: live, liveStart: liveStart) {
            m.project = live.project
            if m.title == nil { m.title = live.title }
            if m.startedAt == nil { m.startedAt = liveStart }
            // Taken over on the Mac (or not): Leave and Claude's voice follow where it runs now.
            if let channel = live.channel { m.fromPhone = channel == "phone" }
            state.meeting = m
        } else {
            // Nothing here, one that ended, or another meeting altogether (it ended while the
            // phone was away and a new one started): the Mac's is the one on (Codex review).
            state.meeting = LiveMeeting(project: live.project, title: live.title,
                                        fromPhone: live.channel == "phone", startedAt: liveStart)
        }
        return
    }
    guard var m = state.meeting, !m.ended else { return }
    defer { if state.meeting?.ended != false { state.hears = []; state.names = [:] } }
    // A start the phone just asked for may not show in Today yet: give it a moment.
    if m.fromPhone, let started = m.startedAt, at.timeIntervalSince(started) < LiveMeeting.startGrace { return }
    if m.transcript.isEmpty && m.ask == nil && m.stage == nil {
        state.meeting = nil
    } else {
        m.ended = true
        m.endedMeetingId = m.endedMeetingId ?? "ended"
        if case .rate = m.ask {} else { m.ask = nil }
        m.presence = .idle
        state.meeting = m
    }
}

/// The phone's meeting is the one Today says is on: the same loop, started at about the same time
/// (the phone stamps a meeting it starts with its own clock, so a little apart is still the same).
private func sameMeeting(_ m: LiveMeeting, live: HomeSnapshot.Live, liveStart: Date?) -> Bool {
    guard let project = m.project else { return true }
    guard project == live.project else { return false }
    guard let a = m.startedAt, let b = liveStart else { return true }
    return abs(a.timeIntervalSince(b)) < 120
}

/// The last sentence of a reply, for the one-line caption.
func lastSentence(_ text: String) -> String {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    var sentences: [String] = []
    t.enumerateSubstrings(in: t.startIndex..., options: .bySentences) { s, _, _, _ in
        if let s = s?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { sentences.append(s) }
    }
    return sentences.last ?? t
}

/// The option an `answered` names, as its label. The Mac says "Decided: B, Keep the drawn emblem"
/// (its demo just "Decided: B"); older builds sent the label or the id alone.
func chosenLabel(_ text: String, _ options: [AskOption]) -> String {
    var t = text.trimmingCharacters(in: .whitespaces)
    if t.hasPrefix("Decided:") { t = String(t.dropFirst("Decided:".count)).trimmingCharacters(in: .whitespaces) }
    if let o = options.first(where: { $0.label == t || $0.id == t }) { return o.label }
    if let comma = t.firstIndex(of: ","), let o = options.first(where: { $0.id == String(t[..<comma]) }) { return o.label }
    if let comma = t.firstIndex(of: ",") { return String(t[t.index(after: comma)...]).trimmingCharacters(in: .whitespaces) }
    return t
}
