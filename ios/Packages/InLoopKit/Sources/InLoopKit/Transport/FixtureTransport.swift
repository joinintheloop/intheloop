import Foundation

/// A Mac made of files: replays `ios/Fixtures` (written by `scripts/phone-fixtures.ts`) and, when
/// present, the richer demo set in `ios/Fixtures/demo/` (a few loops, a week, a scripted meeting).
/// For tests, screenshots and the recorded demo; it never touches the network.
///
/// It behaves like the Mac where that matters to the phone: a call id is applied once (a retry
/// gets `repeat: true`), feedback shows up in Today's inbox, an early answer leaves the question
/// list, and a meeting pauses at a decision until it's answered.
public actor FixtureTransport: MacTransport {
    public struct Options: Sendable {
        /// Behave like a Mac that's asleep: nothing answers.
        public var offline = false
        /// How the scripted meeting plays.
        public var replay: Replay = .onStart
        /// How long a call takes to answer, so "Waiting for your Mac" can be seen.
        public var latency: Duration = .zero
        /// Speeds the scripted meeting up (tests) or leaves it at the script's pace (1).
        public var speed: Double = 1
        /// Use the richer demo set in `demo/` when it's there (off: only the generated fixtures).
        public var demo = true
        /// How long a brain dump takes to sort (ADR-069); the Mac's cheap model takes 5–20 s.
        public var outerSort: Duration = .seconds(3)
        /// How long a loop made here stays out of the snapshots, as through Connect, where Today's
        /// document is written at most once a minute. Zero: at once, as on the Wi-Fi.
        public var snapshotLag: Duration = .zero

        public init(offline: Bool = false, replay: Replay = .onStart, latency: Duration = .zero, speed: Double = 1, demo: Bool = true,
                    outerSort: Duration = .seconds(3), snapshotLag: Duration = .zero) {
            self.offline = offline; self.replay = replay; self.demo = demo
            self.latency = latency; self.speed = speed; self.outerSort = outerSort; self.snapshotLag = snapshotLag
        }
    }

    public enum Replay: Sendable, Equatable {
        /// Plays when the phone calls `meeting:start`.
        case onStart
        /// Plays at once, at the script's pace.
        case now
        /// Jumps straight to the first step whose label is given (all before it at once), then
        /// stops there: a screenshot of a meeting in a known state.
        case jump(to: String)
        /// No scripted meeting; `events()` yields `events.json` once.
        case fixtureOnly
    }

    private let directory: URL
    private var options: Options
    private var home: JSONValue?
    private var loops: [String: JSONValue] = [:]
    /// The demo's stage pictures (`demo/stage/index.json`): file and element map per "key/part".
    private var pictures: [String: JSONValue] = [:]
    private var script: [Step] = []
    private var ledger: [String: CallResult] = [:]
    private var listeners: [UUID: AsyncThrowingStream<PhoneEnvelope, Error>.Continuation] = [:]
    private var seq = 0
    private var cursor = 0
    private var player: Task<Void, Never>?
    private var waitingForAnswer = false
    private var homeRev = 40
    private var published: [PhoneEnvelope] = []
    /// While the scripted meeting runs, Today says so (`live`), as the Mac's does.
    private var liveSince: Date?
    public private(set) var calls: [PhoneEnvelope] = []
    /// The You tab's settings, changed by its calls (FixtureSettings.swift).
    private var settings: FixtureSettings?
    /// The Outer Loop's brain dumps (FixtureOuter.swift).
    private var outer: FixtureOuter?
    /// When each loop made here shows in the snapshots (`Options.snapshotLag`).
    private var shownFrom: [String: ContinuousClock.Instant] = [:]
    /// Each loop's picture sheet (`demo/visuals.json`, ADR-080), changed by `visual:set`.
    private var visuals: [String: LoopVisualView] = [:]
    /// ADR-095: the meeting's background jobs, as last published (`inject` adds them).
    private var jobs: [String: JSONValue] = [:]

    struct Step: Sendable {
        var at: Double
        var label: String?
        var waitFor: String?
        var events: [JSONValue]
    }

    public init(directory: URL, options: Options = Options()) {
        self.directory = directory
        self.options = options
    }

    // MARK: MacTransport

    public func hello() async throws -> Hello {
        try await load()
        try check()
        return try envelope("hello.json").hello ?? Hello(mac: "Mac")
    }

    public func call(_ envelope: PhoneEnvelope) async throws -> CallResult {
        try await load()
        try check()
        if options.latency > .zero { try? await Task.sleep(for: options.latency) }
        try check()
        calls.append(envelope)
        if var done = ledger[envelope.id] {
            done.repeat = true
            return done
        }
        guard let call = envelope.call else {
            return CallResult(for: envelope.id, ok: false, error: "Not a call.")
        }
        let result = handle(call, id: envelope.id)
        ledger[envelope.id] = result
        return result
    }

    public func snapshot(_ request: SnapshotRequest) async throws -> PhoneEnvelope {
        try await load()
        try check()
        switch request {
        case .home:
            guard var home else { throw TransportError.badResponse("No home fixture.") }
            let hidden = Set(shownFrom.filter { $0.value > .now }.keys)
            if !hidden.isEmpty, case var .object(h) = home, case let .array(list)? = h["loops"] {
                h["loops"] = .array(list.filter { !hidden.contains($0["name"]?.string ?? "") })
                home = .object(h)
            }
            if let since = liveSince, case var .object(h) = home {
                let title = h["loops"]?.array?.first { $0["name"]?.string == "crumb" }?["title"]?.string ?? "Crumb and Co"
                h["live"] = ["project": "crumb", "title": .string(title), "startedAt": .string(ISODate.string(since))]
                home = .object(h)
            }
            return try snapshotEnvelope(name: "home", rev: homeRev, project: nil, data: home)
        case let .loop(name):
            guard let loop = loops[name], (shownFrom[name] ?? .now) <= .now else { throw TransportError.badResponse("No loop \(name) in the fixtures.") }
            return try snapshotEnvelope(name: "loop", rev: homeRev, project: name, data: loop)
        case .settings where settings != nil:
            return try settings!.envelope()
        case .moodboards, .board, .catalog, .settings:
            // ADR-067's snapshots: the checked-in fixture of each kind, when the demo has one.
            let name = switch request { case .board: "board"; default: request.key }
            // New loop's catalog: the demo's, made from the real templates (demo/catalog.json).
            if request == .catalog, let env = demoCatalog() { return env }
            // Track A: the demo's own moodboards and boards first (FixtureTransport+Moodboard.swift).
            guard let data = (options.demo ? Self.demoMoodboard(request, in: directory) : nil)
                ?? (try? Data(contentsOf: directory.appending(path: "snapshot-\(name).json"))),
                  let env = Wire.envelope(data) else {
                throw TransportError.badResponse("No \(request.key) in the fixtures.")
            }
            return env
        }
    }

    public nonisolated func events() -> AsyncThrowingStream<PhoneEnvelope, Error> {
        AsyncThrowingStream { continuation in
            let id = UUID()
            Task { await self.subscribe(id, continuation) }
            continuation.onTermination = { _ in Task { await self.unsubscribe(id) } }
        }
    }

    public func stageImage(key: String, part: String) async throws -> Data {
        try await load()
        try check()
        if options.latency > .zero { try? await Task.sleep(for: options.latency / 2) }
        guard let file = pictures["\(key)/\(part)"]?["file"]?.string else {
            throw TransportError.badResponse("No stage picture \(key)/\(part) in the fixtures.")
        }
        return try Data(contentsOf: directory.appending(path: "demo/stage").appending(path: file))
    }

    /// The Voice lab's Mac voices (ADR-073): silence as long as the line would take to say,
    /// after a wait that differs by voice, so the screen shows each one's time.
    public func labSpeech(_ line: String, voice: String) async throws -> Data {
        try await load()
        try check()
        let wait = 380 + abs(voice.unicodeScalars.reduce(0) { $0 &* 31 &+ Int($1.value) }) % 700
        try? await Task.sleep(for: .milliseconds(wait))
        let words = Double(line.split(separator: " ").count)
        return SpeechAudio.silence(seconds: 0.3 + words * 0.28)
    }

    // MARK: Test and demo controls

    public func setOffline(_ offline: Bool) {
        options.offline = offline
        if offline {
            for c in listeners.values { c.finish(throwing: TransportError.unreachable("Can't reach the Mac.")) }
            listeners = [:]
        }
    }

    /// Events sent to subscribers so far.
    public var sequence: Int { seq }

    // MARK: Internals

    private func check() throws {
        if options.offline { throw TransportError.unreachable("Can't reach the Mac.") }
    }

    private var loaded = false

    private func load() async throws {
        guard !loaded else { return }
        loaded = true
        let demo = directory.appending(path: options.demo ? "demo" : "no-demo")
        let homeEnv = try (try? raw(demo.appending(path: "home.json"))) ?? raw(directory.appending(path: "snapshot-home.json"))
        home = homeEnv["body"]?["data"]
        // Every loop: the demo's own files, else the one generated loop fixture.
        if let files = try? FileManager.default.contentsOfDirectory(at: demo, includingPropertiesForKeys: nil) {
            for f in files where f.lastPathComponent.hasPrefix("loop-") && f.pathExtension == "json" {
                let env = try raw(f)
                if let p = env["body"]?["project"]?.string, let data = env["body"]?["data"] { loops[p] = data }
            }
        }
        let loopEnv = try raw(directory.appending(path: "snapshot-loop.json"))
        if let p = loopEnv["body"]?["project"]?.string, loops[p] == nil, let data = loopEnv["body"]?["data"] {
            loops[p] = data
        }
        if case let .object(p)? = (try? raw(demo.appending(path: "stage/index.json")))?["pictures"] { pictures = p }
        if let data = try? Data(contentsOf: demo.appending(path: "visuals.json")),
           let v = try? Wire.decoder.decode([String: LoopVisualView].self, from: data) { visuals = v }
        var outer = FixtureOuter(sortDelay: options.outerSort)
        outer.loops = (home?["loops"]?.array ?? []).compactMap { l in
            guard let n = l["name"]?.string, l["parent"]?.string == nil else { return nil }
            return PhoneOuterView.Loop(name: n, title: l["title"]?.string ?? n)
        }
        self.outer = outer
        let settingsFile = [demo.appending(path: "settings.json"), directory.appending(path: "snapshot-settings.json")]
            .first { FileManager.default.fileExists(atPath: $0.path) }
        settings = settingsFile.flatMap { try? Wire.decoder.decode(PhoneEnvelope.self, from: Data(contentsOf: $0)) }.flatMap(FixtureSettings.init)
        // A screenshot of a meeting in progress: Today says it's on from the first snapshot, so a
        // snapshot that beats the event stream can't end the meeting the phone is showing.
        if case .jump = options.replay { liveSince = Date().addingTimeInterval(-6 * 60) }
        if let s = try? raw(demo.appending(path: "meeting.json")), let steps = s["steps"]?.array {
            script = steps.map { st in
                Step(at: st["at"]?.number ?? 0, label: st["label"]?.string, waitFor: st["waitFor"]?.string,
                     events: st["events"]?.array ?? [])
            }
        }
    }

    private func subscribe(_ id: UUID, _ c: AsyncThrowingStream<PhoneEnvelope, Error>.Continuation) async {
        do { try await load() } catch { c.finish(throwing: error); return }
        if options.offline { c.finish(throwing: TransportError.unreachable("Can't reach the Mac.")); return }
        listeners[id] = c
        switch options.replay {
        case .fixtureOnly:
            if let env = try? envelope("events.json") {
                c.yield(env)
                if let batch = env.events { seq = max(seq, batch.seq) }
            }
        case .now:
            if player == nil { play(from: 0, instant: false) }
        case let .jump(label):
            // A later subscriber (the app reconnected) catches up on the same moment.
            if player != nil {
                for env in published { c.yield(env) }
            }
            if player == nil, let target = script.firstIndex(where: { $0.label == label }) {
                liveSince = liveSince ?? Date().addingTimeInterval(-6 * 60)
                for step in script[..<target] { publish(step.events) }
                cursor = target
                publish(script[target].events)
                cursor = target + 1
                waitingForAnswer = script[target].waitFor == "answer"
                player = Task {} // stopped here on purpose
            }
        case .onStart:
            break
        }
    }

    private func unsubscribe(_ id: UUID) { listeners[id] = nil }

    /// Parts of screenshots so far, by id (`meeting:screen`, ADR-081).
    private var screenParts: [String: Set<Int>] = [:]

    /// A screenshot sent into the meeting, as the Mac does it: once every part is in, your line
    /// and "Your screen" on stage; then Claude, a moment later, pointing at part of it.
    private func screen(_ a: [JSONValue], id: String) -> CallResult {
        guard let p = a.first.flatMap({ try? $0.decode(ScreenPart.self) }), p.part >= 1, p.part <= p.of,
              !p.data.isEmpty else {
            return CallResult(for: id, ok: false, error: "That screenshot didn't read.")
        }
        guard liveSince != nil else { return CallResult(for: id, ok: false, error: "The meeting isn't running.") }
        screenParts[p.id, default: []].insert(p.part)
        let complete = screenParts[p.id]?.count == p.of
        if complete {
            screenParts[p.id] = nil
            let item: JSONValue = ["kind": "screen", "id": .string(p.id), "caption": "Your screen"]
            if p.from == .live {
                // A live frame (ADR-088): on stage, no line of the person's. Held ones go with the
                // line that follows; one sent alone gets a reply, as the Mac's host would give.
                publish([["type": "stage", "item": item],
                         ["type": "stage-image", "key": .string("screen-" + p.id), "parts": []]])
                if p.hold != true, p.why == .changed {
                    Task { [weak self] in
                        try? await Task.sleep(for: .milliseconds(1500))
                        await self?.screenReply(p.id)
                    }
                }
                return CallResult(for: id, ok: true, result: ["id": .string(p.id), "part": .number(Double(p.part)), "complete": .bool(true)])
            }
            publish([["type": "you", "text": .string(p.note ?? "Here's my screen."), "screen": .string(p.id)],
                     ["type": "stage", "item": item],
                     ["type": "stage-image", "key": .string("screen-" + p.id), "parts": []],
                     ["type": "presence", "presence": "thinking"]])
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                await self?.screenReply(p.id)
            }
        }
        return CallResult(for: id, ok: true, result: ["id": .string(p.id), "part": .number(Double(p.part)), "complete": .bool(complete)])
    }

    private func screenReply(_ screen: String) {
        let line = "I can see your screen. On a narrow phone the price wraps under the name, here in the menu."
        let item: JSONValue = ["kind": "screen", "id": .string(screen), "caption": "Your screen",
                               "box": ["x": .number(0.05), "y": .number(0.385), "w": .number(0.9), "h": .number(0.13)]]
        publish([["type": "stage", "item": item],
                 ["type": "stage-image", "key": .string("screen-" + screen + "-box"), "parts": []],
                 ["type": "presence", "presence": "speaking"],
                 ["type": "spoken", "text": .string(line)],
                 ["type": "host", "text": .string(line)],
                 ["type": "presence", "presence": "listening"]])
    }

    /// Fixture runs: events as if the Mac sent them now (a meeting state's own setup).
    public func inject(_ events: [JSONValue]) { publish(events) }

    private func publish(_ events: [JSONValue]) {
        guard !events.isEmpty else { return }
        if events.contains(where: { $0["type"]?.string == "meeting-ended" }) { liveSince = nil; homeRev += 1 }
        for e in events where e["type"]?.string == "job" {
            if let j = e["job"], let id = j["id"]?.string, (j["rev"]?.int ?? 0) >= (jobs[id]?["rev"]?.int ?? .min) { jobs[id] = j }
        }
        seq += 1
        let env = PhoneEnvelope(id: "fx-ev-\(seq)", from: .mac,
                                body: .events(EventBatch(seq: seq, boot: "fixture", events: events.map(PhoneEvent.init))))
        for c in listeners.values { c.yield(env) }
        if case .jump = options.replay { published.append(env) }
    }

    private func play(from index: Int, instant: Bool) {
        player?.cancel()
        if liveSince == nil { liveSince = Date(); homeRev += 1 }
        cursor = index
        waitingForAnswer = false
        player = Task { [weak self] in await self?.run(instant: instant) }
    }

    private func run(instant: Bool) async {
        while cursor < script.count, !Task.isCancelled {
            let step = script[cursor]
            let previous = cursor > 0 ? script[cursor - 1].at : step.at
            let wait = max(0, step.at - previous) / max(options.speed, 0.01)
            if !instant, wait > 0 { try? await Task.sleep(for: .milliseconds(Int(wait))) }
            if Task.isCancelled { return }
            publish(step.events)
            cursor += 1
            if step.waitFor == "answer" {
                waitingForAnswer = true
                return // resumes when the phone answers
            }
        }
    }

    /// `meeting:job` on the fixture Mac (ADR-095): Tell me says the answer (its line, then a
    /// `host` line with the same words); `heard` files it as said, with a detail for the chat;
    /// Cancel cancels. `seen` just answers.
    private func job(_ arg: JSONValue, id: String) -> CallResult {
        guard let jid = arg["id"]?.string, case var .object(j)? = jobs[jid] else {
            return CallResult(for: id, ok: false, error: "No job called that.")
        }
        let state = j["state"]?.string ?? "working"
        let next: (String) -> Void = { s in
            j["state"] = .string(s)
            j["rev"] = .number(Double((j["rev"]?.int ?? 0) + 1))
            j["note"] = nil
        }
        switch arg["action"]?.string {
        case "seen":
            return CallResult(for: id, ok: true, result: ["ok": true])
        case "tell" where state == "working" || state == "ready":
            let topic = j["topic"]?.string ?? "your question"
            let line = state == "ready"
                ? "Claude's back on \(topic). Your numbers don't split new customers by channel, so there's no exact figure yet."
                : "Here's what Claude has so far on \(topic): nothing certain yet."
            next("saying")
            j["line"] = .string(line)
            j["endedAt"] = .number((Date().timeIntervalSince1970 * 1000).rounded())
            publish([["type": "job", "job": .object(j)], ["type": "host", "text": .string(line)]])
        case "heard" where state == "saying":
            next("said")
            j["spoken"] = j["line"]
            j["line"] = nil
            j["detail"] = "numbers.csv has ad spend (£520) and net new customers (7) but not where each came from."
            j["sources"] = [["kind": "file", "ref": "site/board/numbers.csv"]]
            publish([["type": "job", "job": .object(j)]])
        case "cancel" where state == "working" || state == "ready":
            next("cancelled")
            publish([["type": "job", "job": .object(j)]])
        case "tell", "heard", "cancel":
            break
        default:
            return CallResult(for: id, ok: false, error: "Unknown job action.")
        }
        return CallResult(for: id, ok: true, result: ["ok": true, "job": .object(j)])
    }

    /// `visual:set` on the fixture Mac: the sheet and Today's card both change, as on a real one.
    private func changeVisual(project: String, change: JSONValue, id: String) -> CallResult {
        guard var v = visuals[project] else { return CallResult(for: id, ok: false, error: "No picture for that loop.") }
        var cur = v.current
        switch change["op"]?.string {
        case "pick":
            let pick = change["id"]?.string ?? ""
            guard let chosen = v.variants.first(where: { $0.id == pick }) else {
                return CallResult(for: id, ok: false, error: "That idea isn't there any more.")
            }
            for i in v.variants.indices { v.variants[i].chosen = v.variants[i].id == pick }
            cur.kind = "drawn"; cur.jpeg = chosen.jpeg; cur.idea = chosen.idea; cur.source = "you"; cur.emoji = nil
        case "color":
            let c = change["color"]?.string ?? ""
            guard let hex = v.colors.first(where: { $0.id == c })?.hex else {
                return CallResult(for: id, ok: false, error: "Pick one of the colours.")
            }
            // The fixture can't recolour a drawing (the Mac does); an emoji is drawn on the colour here.
            v.colorId = c; cur.color = hex; cur.source = "you"
        case "emoji":
            cur.kind = "emoji"; cur.emoji = change["emoji"]?.string; cur.jpeg = nil; cur.source = "you"; cur.locked = true
            for i in v.variants.indices { v.variants[i].chosen = false }
        case "lock":
            cur.locked = change["locked"]?.bool == true
        case "redo":
            cur.drawing = true
            v.asked = change["note"]?.string
        case "claude":
            cur.source = "claude"; cur.locked = false; cur.emoji = nil; v.colorId = ""
            if let first = v.variants.first { cur.kind = "drawn"; cur.jpeg = first.jpeg; cur.idea = first.idea }
            for i in v.variants.indices { v.variants[i].chosen = i == 0 }
        default:
            return CallResult(for: id, ok: false, error: "Unknown change to the picture.")
        }
        cur.version = "\(cur.version.split(separator: "+").first ?? "v")+\(id.suffix(6))"
        v.current = cur
        visuals[project] = v
        if case var .object(h)? = home, case var .array(list)? = h["loops"],
           let i = list.firstIndex(where: { $0["name"]?.string == project }),
           case var .object(loop) = list[i], let json = try? JSONValue.from(cur) {
            loop["visual"] = json
            list[i] = .object(loop)
            h["loops"] = .array(list)
            home = .object(h)
            if case var .object(detail)? = loops[project], case var .object(l)? = detail["loop"] {
                l["visual"] = json
                detail["loop"] = .object(l)
                loops[project] = .object(detail)
            }
            homeRev += 1
        }
        guard let json = try? JSONValue.from(v) else { return CallResult(for: id, ok: false, error: "No picture.") }
        return CallResult(for: id, ok: true, result: json)
    }

    private func handle(_ call: Call, id: String) -> CallResult {
        let a = call.args
        switch call.method {
        case PhoneMethod.workNote:
            let project = a.first?.string ?? ""
            let text = a.dropFirst().first?.string ?? ""
            guard !text.trimmingCharacters(in: .whitespaces).isEmpty else {
                return CallResult(for: id, ok: false, error: "There's nothing to send.")
            }
            let fb = "fb_" + String(id.suffix(6))
            addInbox(["kind": "feedback", "project": .string(project), "id": .string(fb), "text": .string(text),
                      "state": "queued", "at": .string(ISODate.string(.now))])
            return CallResult(for: id, ok: true, result: ["feedbackId": .string(fb), "taskId": .string("task_" + String(id.suffix(4)))])
        case PhoneMethod.moodboardSave:
            // Filed at once, as a Mac that sorts quickly would: Claude picks the bakery.
            guard let save = a.first.flatMap({ try? $0.decode(MoodboardSave.self) }) else {
                return CallResult(for: id, ok: false, error: "There's nothing to save.")
            }
            let filed: JSONValue = switch save.target {
            case .sort: ["project": "crumb", "title": "Crumb and Co", "by": "claude", "reason": "It looks like the bakery's site."]
            case .account: ["account": true, "by": "you"]
            case let .loop(p, _): ["project": .string(p), "by": "you"]
            }
            return CallResult(for: id, ok: true, result: ["inbox": .string(id + ".json"), "filed": filed])
        case PhoneMethod.answerQuestion:
            let qid = a.dropFirst().first?.string ?? ""
            removeQuestion(qid)
            return CallResult(for: id, ok: true, result: ["answered": .string(qid)])
        case PhoneMethod.meetingStart:
            if script.isEmpty { return CallResult(for: id, ok: true, result: .null) }
            play(from: 0, instant: false)
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingAnswer:
            let answer = a.first ?? .null
            let label = answerText(answer)
            publish([["type": "answered", "id": answer["id"] ?? "", "text": .string(label)]])
            if waitingForAnswer { play(from: cursor, instant: false) }
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingNext:
            if let next = script[min(cursor, script.count)...].firstIndex(where: { step in
                step.events.contains { $0["type"]?.string == "stage" }
            }) { play(from: next, instant: false) }
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingGo:
            // The section's stage, wherever it is in the script (a jump back included).
            let to = a.first?["to"]?.string
            if let at = script.firstIndex(where: { step in
                step.events.contains { $0["type"]?.string == "stage" && $0["segment"]?.string == to }
            }) { play(from: at, instant: false) }
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingSay:
            publish([["type": "you", "text": a.first ?? ""]])
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingScreen:
            return screen(a, id: id)
        case PhoneMethod.meetingLeave:
            if let wrap = script.firstIndex(where: { $0.label == "wrap" }), cursor <= wrap { play(from: wrap, instant: false) }
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingAway, PhoneMethod.meetingSharing, PhoneMethod.meetingFloor:
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.meetingJob:
            return job(a.first ?? .null, id: id)
        case PhoneMethod.meetingJobs:
            let list = jobs.values.sorted { ($0["since"]?.number ?? 0) < ($1["since"]?.number ?? 0) }
            return CallResult(for: id, ok: true, result: ["jobs": .array(list)])
        case PhoneMethod.stagePoint:
            return point(a, id: id)
        case PhoneMethod.visualGet:
            guard let v = visuals[a.first?.string ?? ""], let json = try? JSONValue.from(v) else {
                return CallResult(for: id, ok: false, error: "No picture for that loop.")
            }
            return CallResult(for: id, ok: true, result: json)
        case PhoneMethod.visualSet:
            return changeVisual(project: a.first?.string ?? "", change: a.dropFirst().first ?? .null, id: id)
        case PhoneMethod.workView:
            return workView(a, id: id)
        case PhoneMethod.workPoint:
            return workPoint(a, id: id)
        case PhoneMethod.workLibrary:
            // ADR-084: the demo's loops, searched as the phone searches what it keeps (titles,
            // kinds, loops); a real Mac also finds the words inside.
            let only = a.first?["project"]?.string
            let pairs: [(LoopSummary, [WorkPiece])] = loops.sorted { $0.key < $1.key }.compactMap { name, v in
                guard only == nil || only == name, let s = try? v.decode(LoopSnapshot.self) else { return nil }
                return (s.loop, s.work)
            }
            let found = WorkSearch.local(pairs, query: a.first?["query"]?.string ?? "")
            return CallResult(for: id, ok: true, result: (try? JSONValue.from(found)) ?? .null)
        case PhoneMethod.workExport:
            let path = a.dropFirst().first?.string ?? ""
            let app = path.hasSuffix(".csv") ? "Google Sheets" : path.hasSuffix(".slides.md") ? "Google Slides" : "Google Docs"
            return CallResult(for: id, ok: true, result: ["path": .string(path), "app": .string(app),
                                                          "url": "https://docs.google.com/document/d/demo",
                                                          "exportedAt": .string(ISODate.string(.now))])
        case PhoneMethod.buildRetry:
            return CallResult(for: id, ok: true, result: ["building": true])
        case PhoneMethod.sharingSeen:
            // ADR-091: Dismiss drops the "done on Sam's Mac" card from Today and the loop, as on a real Mac.
            seenElsewhere(a.first?.string ?? "")
            return CallResult(for: id, ok: true, result: ["ok": true])
        case PhoneMethod.createLoop, PhoneMethod.startingReview, PhoneMethod.startingStart, PhoneMethod.startingCancel,
             PhoneMethod.charterSet:
            return newLoopCall(call, id: id)
        case PhoneMethod.pin, PhoneMethod.moodboardAdd, PhoneMethod.moodboardChange, PhoneMethod.moodboardRead:
            return Self.moodboardCall(call, id: id, in: directory)
        case PhoneMethod.loop:
            // A live read answers what the Mac has now, ahead of any snapshot (as `phone:loop` does).
            guard let loop = a.first?.string.flatMap({ loops[$0] }) else { return CallResult(for: id, ok: false, error: "No loop called that.") }
            return CallResult(for: id, ok: true, result: loop)
        case PhoneMethod.home, PhoneMethod.joinInfo:
            return CallResult(for: id, ok: true, result: .null)
        case PhoneMethod.outerView, PhoneMethod.outerDump, PhoneMethod.outerDecide, PhoneMethod.outerRetry:
            guard outer != nil else { return CallResult(for: id, ok: false, error: "The phone can't do \(call.method).") }
            switch outer!.apply(call, now: Date()) {
            case let .ok(r): return CallResult(for: id, ok: true, result: r)
            case let .refused(why): return CallResult(for: id, ok: false, error: why)
            }
        case PhoneMethod.voiceRate:
            return CallResult(for: id, ok: true, result: ["recorded": true])
        case let m where FixtureSettings.methods.contains(m) && settings != nil:
            switch settings!.apply(call) {
            case let .ok(r): return CallResult(for: id, ok: true, result: r)
            case let .refused(why): return CallResult(for: id, ok: false, error: why)
            }
        default:
            return CallResult(for: id, ok: false, error: "The phone can't do \(call.method).")
        }
    }

    /// The demo's work at phone width (`demo/work/index.json`, from scripts/phone-work-shots.ts).
    private var work: JSONValue?

    private func workPiece(_ a: [JSONValue]) -> (path: String, piece: JSONValue)? {
        if work == nil { work = (try? raw(directory.appending(path: "demo/work/index.json")))?["pieces"] ?? .null }
        guard let path = a.dropFirst().first?.string, let piece = work?[path], piece != .null else { return nil }
        return (path, piece)
    }

    /// The Mac's `work:view`: a page of a piece, in one part (as on the Wi-Fi).
    private func workView(_ a: [JSONValue], id: String) -> CallResult {
        guard let (path, piece) = workPiece(a), let pages = piece["pages"]?.array, !pages.isEmpty else {
            return CallResult(for: id, ok: false, error: "That isn’t on this loop’s shelf.")
        }
        let want = Int(a.dropFirst(2).first?["page"]?.number ?? 1)
        let n = min(max(1, want), pages.count)
        let page = pages[n - 1]
        guard let file = page["file"]?.string,
              let data = try? Data(contentsOf: directory.appending(path: "demo/work").appending(path: file)) else {
            return CallResult(for: id, ok: false, error: "That page isn’t in the fixtures.")
        }
        let height = page["height"] ?? 844
        return CallResult(for: id, ok: true, result: [
            "path": .string(path), "kind": piece["kind"] ?? "page", "title": piece["title"] ?? "",
            "version": piece["version"] ?? "demo", "page": .number(Double(n)), "pages": .number(Double(pages.count)),
            "width": 390, "height": height, "parts": 1,
            "part": ["index": 0, "top": 0, "height": height, "jpeg": .string("data:image/jpeg;base64," + data.base64EncodedString())],
        ])
    }

    /// The Mac's `work:point`: the smallest element under the tap on that page.
    private func workPoint(_ a: [JSONValue], id: String) -> CallResult {
        guard a.count >= 6, let (path, piece) = workPiece(a), let n = a[3].number, let x = a[4].number, let y = a[5].number,
              let pages = piece["pages"]?.array, Int(n) >= 1, Int(n) <= pages.count else {
            return CallResult(for: id, ok: false, error: "That page isn’t there any more.")
        }
        guard a[2].string == piece["version"]?.string else {
            return CallResult(for: id, ok: false, error: "That piece changed since you opened it. Pull down to see it as it is now.")
        }
        let page = pages[Int(n) - 1]
        let hits = (page["elements"]?.array ?? []).filter { e in
            guard let ex = e["x"]?.number, let ey = e["y"]?.number, let w = e["w"]?.number, let h = e["h"]?.number else { return false }
            return x >= ex && x <= ex + w && y >= ey && y <= ey + h
        }
        let area: (JSONValue) -> Double = { ($0["w"]?.number ?? 0) * ($0["h"]?.number ?? 0) }
        guard let el = hits.min(by: { area($0) < area($1) }) else {
            return CallResult(for: id, ok: false, error: "Nothing to point at there.")
        }
        let text = (el["text"]?.string ?? "").replacingOccurrences(of: "\n", with: " ")
        let deck = piece["kind"]?.string == "slides"
        let anchor: JSONValue = ["page": .string(deck ? "\(path)#\(Int(n))" : path), "selector": el["selector"] ?? "",
                                 "text": .string(String(text.prefix(120))), "pinned": true]
        let anchorText = (try? String(data: Wire.encoder().encode(anchor), encoding: .utf8)) ?? "{}"
        return CallResult(for: id, ok: true, result: [
            "anchor": .string(anchorText), "text": .string(String(text.prefix(120))),
            "box": ["x": el["x"] ?? 0, "y": el["y"] ?? 0, "w": el["w"] ?? 0, "h": el["h"] ?? 0],
        ])
    }

    /// The Mac's `stage:point`: the smallest element under the tap, as the anchor a line carries.
    private func point(_ a: [JSONValue], id: String) -> CallResult {
        guard a.count >= 4, let key = a[0].string, let part = a[1].string, let x = a[2].number, let y = a[3].number,
              let pic = pictures["\(key)/\(part)"] else {
            return CallResult(for: id, ok: false, error: "That picture of the stage is out of date.")
        }
        let hits = (pic["elements"]?.array ?? []).filter { e in
            guard let ex = e["x"]?.number, let ey = e["y"]?.number, let w = e["w"]?.number, let h = e["h"]?.number else { return false }
            return x >= ex && x <= ex + w && y >= ey && y <= ey + h
        }
        let area: (JSONValue) -> Double = { ($0["w"]?.number ?? 0) * ($0["h"]?.number ?? 0) }
        guard let el = hits.min(by: { area($0) < area($1) }) else {
            return CallResult(for: id, ok: false, error: "Nothing to point at there.")
        }
        let text = (el["text"]?.string ?? "").replacingOccurrences(of: "\n", with: " ")
        let height = pic["pageHeight"]?.number ?? 1
        let scroll = ((pic["top"]?.number ?? 0) + y) / max(height, 1)
        let anchor: JSONValue = ["page": "index.html", "selector": el["selector"] ?? "", "text": .string(text),
                                 "scroll": .number((scroll * 100).rounded() / 100), "pinned": true]
        let anchorText = (try? String(data: Wire.encoder().encode(anchor), encoding: .utf8)) ?? "{}"
        return CallResult(for: id, ok: true, result: [
            "anchor": .string(anchorText), "text": .string(text),
            "box": ["x": el["x"] ?? 0, "y": el["y"] ?? 0, "w": el["w"] ?? 0, "h": el["h"] ?? 0],
        ])
    }

    private func answerText(_ answer: JSONValue) -> String {
        switch answer["kind"]?.string {
        case "choice":
            let opt = answer["optionId"]?.string
            for step in script { for e in step.events where e["type"]?.string == "ask" {
                if let label = e["ask"]?["options"]?.array?.first(where: { $0["id"]?.string == opt })?["label"]?.string { return label }
            } }
            return opt ?? ""
        case "confirm": return answer["yes"]?.bool == true ? "Yes" : "No"
        default: return ""
        }
    }

    private func addInbox(_ item: JSONValue) {
        guard case var .object(h) = home, case var .array(inbox) = h["inbox"] ?? .array([]) else { return }
        inbox.insert(item, at: 0)
        h["inbox"] = .array(inbox)
        home = .object(h)
        homeRev += 1
    }

    /// `sharing:seen`: the loop's `shared.elsewhere` goes, in Today and in its detail.
    private func seenElsewhere(_ project: String) {
        func drop(_ loop: JSONValue) -> JSONValue {
            guard case var .object(l) = loop, case var .object(shared)? = l["shared"] else { return loop }
            shared["elsewhere"] = nil
            l["shared"] = .object(shared)
            return .object(l)
        }
        if case var .object(h)? = home, case var .array(list)? = h["loops"],
           let i = list.firstIndex(where: { $0["name"]?.string == project }) {
            list[i] = drop(list[i])
            h["loops"] = .array(list)
            home = .object(h)
        }
        if case var .object(detail)? = loops[project], let l = detail["loop"] {
            detail["loop"] = drop(l)
            loops[project] = .object(detail)
        }
        homeRev += 1
    }

    private func removeQuestion(_ qid: String) {
        if case var .object(h) = home, case let .array(inbox) = h["inbox"] ?? .array([]) {
            h["inbox"] = .array(inbox.filter { $0["id"]?.string != qid })
            home = .object(h)
        }
        for (name, loop) in loops {
            if case var .object(l) = loop, case let .array(qs) = l["questions"] ?? .array([]) {
                l["questions"] = .array(qs.filter { $0["id"]?.string != qid })
                loops[name] = .object(l)
            }
        }
        homeRev += 1
    }

    private func snapshotEnvelope(name: String, rev: Int, project: String?, data: JSONValue) throws -> PhoneEnvelope {
        var body: [String: JSONValue] = ["kind": "snapshot", "name": .string(name), "rev": .number(Double(rev)), "data": data]
        if let project { body["project"] = .string(project) }
        let env: JSONValue = ["v": .number(Double(phoneProtocol)), "id": .string("fx-snap-\(name)-\(rev)"),
                              "ts": .number(Double(PhoneEnvelope.now())), "from": "mac", "body": .object(body)]
        return try env.decode(PhoneEnvelope.self)
    }

    private func envelope(_ file: String) throws -> PhoneEnvelope {
        try Wire.decoder.decode(PhoneEnvelope.self, from: Data(contentsOf: directory.appending(path: file)))
    }

    private func raw(_ url: URL) throws -> JSONValue {
        try Wire.decoder.decode(JSONValue.self, from: Data(contentsOf: url))
    }
}

// MARK: - New loop and the charter (ADR-067's phase B)

extension FixtureTransport {
    /// The demo's catalog (the real templates and featured starting points), when it's there.
    private func demoCatalog() -> PhoneEnvelope? {
        guard options.demo, let data = try? Data(contentsOf: directory.appending(path: "demo/catalog.json")) else { return nil }
        return Wire.envelope(data)
    }

    /// Making a loop, checking a starting point and changing a charter, as the Mac does them:
    /// the new loop shows up in Today's snapshot with its own loop snapshot and charter.
    fileprivate func newLoopCall(_ call: Call, id: String) -> CallResult {
        let a = call.args
        switch call.method {
        case PhoneMethod.createLoop, PhoneMethod.startingStart:
            let starting = call.method == PhoneMethod.startingStart
            let opts = a.dropFirst().first ?? .null
            guard let name = starting ? opts["name"]?.string : a.first?.string,
                  name.range(of: #"^[a-z0-9][a-z0-9-]{0,62}$"#, options: .regularExpression) != nil else {
                return CallResult(for: id, ok: false, error: "not a loop name")
            }
            let taken = home?["loops"]?.array?.contains { $0["name"]?.string == name } ?? false
            if taken { return CallResult(for: id, ok: false, error: "There’s already a loop called \(name).") }
            let catalog = demoCatalog()?.snapshot.flatMap { s -> CatalogSnapshot? in
                if case let .catalog(c) = s.content { return c }
                return nil
            }
            let template = opts["loop"]?.string
            let role = template.flatMap { t in catalog?.starters.first { $0.id == t }?.role?.id } ?? "employee"
            let choice = catalog?.choices.roles.first { $0.id == role }
            let next = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: .now))!.addingTimeInterval(10 * 3600)
            var summary: [String: JSONValue] = [
                "name": .string(name), "title": .string(opts["title"]?.string ?? name),
                "goal": .string(opts["description"]?.string ?? ""), "status": "new", "openTasks": 0, "doneTasks": 0,
                "workCount": 0, "changes": 0, "nextMeeting": .string(ISODate.string(next)),
                "nextMeetingId": .string("mtg_new_\(name)"), "role": .string(role), "loop": .string(template ?? "open"),
            ]
            if let parent = opts["parent"]?.string { summary["parent"] = .string(parent) }
            var parts: [String: String] = ["what": opts["description"]?.string ?? ""]
            var from: JSONValue = .null
            if starting {
                parts = ["what": "A shared grocery list on your phone, sorted by aisle, with what’s for dinner this week.",
                         "goals": "One list the whole house adds to; dinners planned on Sunday.",
                         "audience": "The four of us at home"]
                from = ["kind": "starting-point", "name": "Household groceries", "repo": "jackinthesandbox/inloop-grocery-list", "draft": true]
            }
            let charter = Self.charter(role: role, step: choice?.step ?? "day", involve: choice?.involve ?? "taste",
                                       chosen: false, parts: parts, from: from)
            if case var .object(h)? = home, case var .array(list)? = h["loops"] {
                list.append(.object(summary))
                h["loops"] = .array(list)
                home = .object(h)
            }
            loops[name] = ["loop": .object(summary), "work": [], "meetings": [], "questions": [], "charter": charter]
            if options.snapshotLag > .zero { shownFrom[name] = .now + options.snapshotLag }
            homeRev += 1
            return CallResult(for: id, ok: true, result: .object(summary))
        case PhoneMethod.startingReview:
            guard var review = (try? envelope("result-starting-review.json"))?.result?.result,
                  case var .object(r) = review else { return CallResult(for: id, ok: false, error: "No review in the fixtures.") }
            if let featured = a.first?["featured"]?.string {
                let f = demoCatalog()?.snapshot.flatMap { s -> PhoneFeatured? in
                    if case let .catalog(c) = s.content { return c.featured.first { $0.id == featured } }
                    return nil
                }
                guard let f else { return CallResult(for: id, ok: false, error: "That starting point isn’t featured any more.") }
                let parts = f.repo.split(separator: "/").map(String.init)
                r["tier"] = "featured"
                r["name"] = .string(f.name)
                r["promise"] = .string(f.promise)
                if let after = f.after { r["after"] = .string(after) }
                r["reviewed"] = ["by": .string(f.reviewed.by), "date": .string(f.reviewed.date)]
                r["source"] = ["owner": .string(parts.first ?? ""), "repo": .string(parts.last ?? ""), "url": .string("https://github.com/\(f.repo)"),
                               "stars": 12, "updatedAt": "2026-10-30T18:00:00.000Z"]
                r["kept"] = ["files": 9, "work": ["index.html", "list.json"], "pictures": 0]
                r["charter"] = ["what": "A shared grocery list", "goals": "One list for the house", "audience": "Your household"]
                r["kickoff"] = ["Which shop do you go to most?", "Who else adds to the list?"]
                r["role"] = ["id": "collaborator", "label": "A coworker", "step": "A day’s work"]
            }
            review = .object(r)
            return CallResult(for: id, ok: true, result: review)
        case PhoneMethod.startingCancel:
            return CallResult(for: id, ok: true, result: ["cancelled": true])
        case PhoneMethod.charterSet:
            guard let project = a.first?.string, case var .object(l)? = loops[project], case var .object(c)? = l["charter"] else {
                return CallResult(for: id, ok: false, error: "No loop called that.")
            }
            let patch = a.dropFirst().first ?? .null
            for key in ["role", "step", "involve"] { if let v = patch[key]?.string { c[key] = .string(v) } }
            if patch["role"]?.string != nil { c["roleChosen"] = true }
            if case let .object(edits)? = patch["parts"], case var .array(ps)? = c["parts"] {
                ps = ps.map { p in
                    guard case var .object(o) = p, let f = o["field"]?.string, let t = edits[f]?.string else { return p }
                    o["text"] = .string(t)
                    return .object(o)
                }
                c["parts"] = .array(ps)
                if case var .object(from)? = c["startedFrom"] { from["draft"] = false; c["startedFrom"] = .object(from) }
            }
            l["charter"] = .object(c)
            if let role = patch["role"]?.string, case var .object(summary)? = l["loop"] {
                summary["role"] = .string(role)
                l["loop"] = .object(summary)
                if case var .object(h)? = home, case let .array(list)? = h["loops"] {
                    h["loops"] = .array(list.map { x in
                        guard case var .object(o) = x, o["name"]?.string == project else { return x }
                        o["role"] = .string(role)
                        return .object(o)
                    })
                    home = .object(h)
                }
            }
            loops[project] = .object(l)
            homeRev += 1
            return CallResult(for: id, ok: true, result: .object(c))
        default:
            return CallResult(for: id, ok: false, error: "The phone can't do \(call.method).")
        }
    }

    /// A charter as the Mac sends it: every part, with its heading, hint and group.
    static func charter(role: String, step: String, involve: String, chosen: Bool, parts: [String: String], from: JSONValue) -> JSONValue {
        let all: [(String, String, String, String)] = [
            ("what", "What it is", "What this loop is about, in a sentence", "The loop"),
            ("goals", "End goals", "What you want to have at the end", "The loop"),
            ("done", "Done when", "How you’ll know it’s finished", "The loop"),
            ("look", "Look and feel", "What you like the look of: links, names, images", "The look"),
            ("audience", "Who it’s for", "The people it’s for", "Details"),
            ("constraints", "Constraints", "What it must or mustn’t be", "Details"),
            ("dates", "Dates", "Deadlines and key dates", "Details"),
            ("budget", "Budget", "What you can spend, if anything", "Details"),
            ("assets", "What you already have", "Logos, photos, files, accounts, drafts", "Details"),
        ]
        var c: [String: JSONValue] = [
            "role": .string(role), "step": .string(step), "involve": .string(involve), "roleChosen": .bool(chosen),
            "parts": .array(all.map { f in
                ["field": .string(f.0), "heading": .string(f.1), "hint": .string(f.2), "group": .string(f.3), "text": .string(parts[f.0] ?? "")]
            }),
        ]
        if from != .null { c["startedFrom"] = from }
        return .object(c)
    }
}
