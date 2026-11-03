import Foundation

/// A question the meeting's host handed to a background Claude (ADR-093, ADR-095), as the phone
/// gets it: in a `job` event (`{ type: "job", job }`) and in `meeting:jobs`. `PhoneJob` in
/// src/phone/protocol.ts. Later revisions of the same id replace earlier ones (`rev`).
public struct PhoneJob: Sendable, Hashable {
    public enum State: String, Sendable, Hashable {
        /// Claude is looking into it.
        case working
        /// The answer is back and waits for a moment to be said (or for "Tell me").
        case ready
        /// The answer's line is being said now (`line`).
        case saying
        case said, failed, cancelled, filed

        /// Anything newer than this phone reads as working (the protocol says so).
        public init(wire: String) { self = State(rawValue: wire) ?? .working }

        /// Over: nothing more will happen to it (a failed one shows a moment first).
        public var settled: Bool { self == .said || self == .cancelled || self == .filed || self == .failed }
    }

    public struct Source: Sendable, Hashable {
        public var kind: String
        public var ref: String
        public init(kind: String, ref: String) { self.kind = kind; self.ref = ref }
    }

    public var id: String
    public var question: String
    public var state: State
    /// When it started, by the Mac's clock: the phone counts the time from it.
    public var since: Date?
    public var endedAt: Date?
    public var topic: String?
    /// "Still looking", "Waiting its turn".
    public var note: String?
    /// While `saying`: the exact line the phone will say for it (a `host` line follows).
    public var line: String?
    public var spoken: String?
    public var detail: String?
    public var sources: [Source]
    public var confidence: String?
    public var holds: String?
    public var rev: Int

    public init(id: String, question: String, state: State, since: Date? = nil, endedAt: Date? = nil, topic: String? = nil,
                note: String? = nil, line: String? = nil, spoken: String? = nil, detail: String? = nil, sources: [Source] = [],
                confidence: String? = nil, holds: String? = nil, rev: Int) {
        self.id = id; self.question = question; self.state = state; self.since = since; self.endedAt = endedAt
        self.topic = topic; self.note = note; self.line = line; self.spoken = spoken; self.detail = detail
        self.sources = sources; self.confidence = confidence; self.holds = holds; self.rev = rev
    }

    /// From the wire; nil without an id or a revision (it can't be ordered or acknowledged).
    public init?(_ v: JSONValue) {
        guard let id = v["id"]?.string, !id.isEmpty, let rev = v["rev"]?.int else { return nil }
        let text: (String) -> String? = { key in v[key]?.string.flatMap { $0.isEmpty ? nil : $0 } }
        let time: (String) -> Date? = { key in v[key]?.number.map { Date(timeIntervalSince1970: $0 / 1000) } }
        self.init(
            id: id, question: v["question"]?.string ?? "", state: State(wire: v["state"]?.string ?? ""),
            since: time("since"), endedAt: time("endedAt"), topic: text("topic"), note: text("note"), line: text("line"),
            spoken: text("spoken"), detail: text("detail"),
            sources: v["sources"]?.array?.compactMap { s in
                guard let ref = s["ref"]?.string, !ref.isEmpty else { return nil }
                return Source(kind: s["kind"]?.string ?? "", ref: ref)
            } ?? [],
            confidence: text("confidence"), holds: text("holds"), rev: rev)
    }

    /// `meeting:jobs`'s answer, `{ jobs: [PhoneJob] }`; anything unreadable is left out.
    public static func list(_ result: JSONValue?) -> [PhoneJob]? {
        result?["jobs"]?.array.map { $0.compactMap(PhoneJob.init) }
    }
}

/// The meeting's jobs as the phone knows them, by id, and the one chip that shows for them.
/// Pure: times come in with the calls.
public struct MeetingJobs: Sendable, Equatable {
    public struct Entry: Sendable, Equatable {
        public var job: PhoneJob
        /// When this phone got this revision.
        public var at: Date
        /// Arrival order, for jobs that started at the same moment.
        var order: Int
    }

    public private(set) var entries: [String: Entry] = [:]
    private var nextOrder = 0

    /// How long "Claude couldn't find that" stays before the chip goes.
    public static let failedShows: TimeInterval = 4

    public init() {}

    public enum Outcome: Sendable, Equatable {
        /// A job this phone hadn't heard of.
        case new
        /// A later revision: it replaced what was here.
        case updated(from: PhoneJob.State)
        /// The same revision again (the Mac resends until it's acknowledged).
        case repeated
        /// An older revision than the one here: ignored.
        case stale
    }

    public var isEmpty: Bool { entries.isEmpty }
    public subscript(id: String) -> PhoneJob? { entries[id]?.job }
    /// Every job, oldest first.
    public var all: [PhoneJob] { entries.values.sorted(by: Self.older).map(\.job) }

    /// A job event (or a job in an answer): kept when it's newer than what's here.
    @discardableResult
    public mutating func apply(_ job: PhoneJob, at: Date) -> Outcome {
        guard let had = entries[job.id] else {
            entries[job.id] = Entry(job: job, at: at, order: nextOrder)
            nextOrder += 1
            return .new
        }
        if job.rev < had.job.rev { return .stale }
        if job.rev == had.job.rev { return .repeated }
        entries[job.id] = Entry(job: job, at: at, order: had.order)
        return .updated(from: had.job.state)
    }

    /// `meeting:jobs`' answer: the list as the Mac has it now. A revision that came on the stream
    /// while the answer was on its way, newer than the answer's, stays.
    public mutating func replace(with jobs: [PhoneJob], at: Date) {
        keepOnly(Set(jobs.map(\.id)))
        for j in jobs { apply(j, at: at) }
    }

    /// Forgets every job but these.
    public mutating func keepOnly(_ ids: Set<String>) {
        entries = entries.filter { ids.contains($0.key) }
    }

    /// The chip: the newest job still open (working, ready or being said), or one that just
    /// failed (for `failedShows`), with how many others are still open.
    public func chip(at now: Date) -> JobChip? {
        let showing = entries.values.filter { e in
            !e.job.state.settled || (e.job.state == .failed && now.timeIntervalSince(e.at) < Self.failedShows)
        }
        guard let top = showing.max(by: Self.older) else { return nil }
        let others = entries.values.filter { $0.job.id != top.job.id && !$0.job.state.settled }.count
        return JobChip(job: top.job, more: others)
    }

    /// The next moment the chip changes by itself (a failed one going), if any.
    public func nextChange(after now: Date) -> Date? {
        entries.values.filter { $0.job.state == .failed }.map { $0.at.addingTimeInterval(Self.failedShows) }
            .filter { $0 > now }.min()
    }

    private static func older(_ a: Entry, _ b: Entry) -> Bool {
        switch (a.job.since, b.job.since) {
        case let (x?, y?) where x != y: x < y
        default: a.order < b.order
        }
    }
}

/// What the meeting's job chip shows: one job, and "+n" for the other open ones.
public struct JobChip: Sendable, Equatable {
    public var job: PhoneJob
    public var more: Int

    /// The chip's first line.
    public var title: String {
        switch job.state {
        case .working: "Claude is looking into: \(job.question)"
        case .ready: "Claude\u{2019}s answer is ready"
        case .saying: "Claude\u{2019}s answer"
        case .failed: "Claude couldn\u{2019}t find that"
        case .said, .cancelled, .filed: ""
        }
    }

    /// A second, quieter line: the note while it works, the topic once it's back.
    public var subtitle: String? {
        switch job.state {
        case .working: job.note
        case .ready, .saying: job.topic
        default: nil
        }
    }

    /// "Tell me now" while it works, "Tell me" once it's back.
    public var tell: String? {
        switch job.state {
        case .working: "Tell me now"
        case .ready: "Tell me"
        default: nil
        }
    }

    public var cancellable: Bool { job.state == .working }
    /// The elapsed time counts while Claude looks.
    public var counts: Bool { job.state == .working }
}

/// "m:ss" from `since` to `now` (never negative): a job's time on its chip.
public func jobElapsed(since: Date, now: Date) -> String {
    let s = max(0, Int(now.timeIntervalSince(since)))
    return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
}

/// What the phone tells the Mac about jobs it was sent (ADR-095), as plain values:
/// - `seen` with the revision, for every job event that arrives. The Mac resends one it hasn't
///   heard about every few seconds, so a repeat is acknowledged again.
/// - `heard`, once, when the line said for a job (`line`, while `saying`) has played to the end
///   on this phone. A line cut off isn't heard: `meeting:cut` says where it stopped.
public struct JobReceipts: Sendable, Equatable {
    public struct Ack: Sendable, Equatable, Hashable {
        public var id: String
        public var rev: Int
        public init(id: String, rev: Int) { self.id = id; self.rev = rev }
    }

    /// The line to be said for each job being said, trimmed, by job id.
    public private(set) var lines: [String: String] = [:]
    /// Jobs already reported heard.
    public private(set) var heard: Set<String> = []
    /// The newest revision seen of each job.
    private var revs: [String: Int] = [:]

    public init() {}

    /// A batch's job events: each one to acknowledge, in order.
    public mutating func received(_ events: [PhoneEvent]) -> [Ack] {
        events.compactMap { e in
            guard case let .job(job) = e.kind else { return nil }
            note(job)
            return Ack(id: job.id, rev: job.rev)
        }
    }

    /// A job as it is now: its line is listened for while it's being said.
    public mutating func note(_ job: PhoneJob) {
        // An older revision (a resend that crossed a newer one) changes nothing.
        guard job.rev >= (revs[job.id] ?? .min) else { return }
        revs[job.id] = job.rev
        let line = job.line?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        lines[job.id] = job.state == .saying && !line.isEmpty ? line : nil
    }

    /// A reply finished playing to the end on this phone: the job it was said for, once.
    public mutating func finished(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let id = lines.first(where: { $0.value == t })?.key, !heard.contains(id) else { return nil }
        heard.insert(id)
        lines[id] = nil
        return id
    }

    /// The meeting is over: nothing carries into the next.
    public mutating func reset() { self = JobReceipts() }
}
