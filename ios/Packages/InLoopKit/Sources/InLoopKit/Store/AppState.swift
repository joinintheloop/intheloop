import Foundation

/// Everything the app shows, as plain values. Only `reduce` changes it, so a live meeting can be
/// replayed from a fixture in a test with no network and no views.
public struct AppState: Sendable, Equatable {
    public var connection: Connection = .unpaired
    /// The Mac's name: from hello, else the snapshot, else the pairing link.
    public var macName: String?
    public var home: Stamped<HomeSnapshot>?
    public var loops: [String: Stamped<LoopSnapshot>] = [:]
    /// Loops this phone just made (`projects:create`, `starting:start`), as the Mac's answer
    /// described them, until Today's snapshot has them. Through Connect Today's document is
    /// written at most once a minute, so a new loop can be missing from it for that long; the
    /// page and the lists show it from this meanwhile.
    public var made: [String: Stamped<LoopSummary>] = [:]
    // ADR-067: the Moodboard, New loop and You tabs, as the Mac last sent them.
    public var moodboards: Stamped<MoodboardsSnapshot>?
    /// Open boards, by key ("" for the account's).
    public var boards: [String: Stamped<BoardSnapshot>] = [:]
    public var catalog: Stamped<CatalogSnapshot>?
    public var settings: Stamped<SettingsSnapshot>?
    /// The words the person corrected (ADR-111), as the meeting's events last sent them. Newer
    /// than Settings' copy during a meeting: a correction made in it arrives here first.
    public var says: [SayAs]?
    /// Words the recognizer listens for in this meeting (B23): the loop's names, plan, charter and
    /// stage words, from the Mac's `hears` event. Cleared when the meeting ends.
    public var hears: [String] = []
    /// Names the Mac's voice says from its own dictionary (ADR-143), by lowercased word, as this
    /// meeting's `names` events sent them. Cleared when the meeting ends.
    public var names: [String: NameIpa] = [:]
    /// This phone as the Mac knows it (`phone:hello`'s answer): its name there.
    public var welcome: PhoneWelcome?
    public var meeting: LiveMeeting?
    /// Where the event stream is, to notice a gap or a restarted Mac.
    public var stream: StreamPosition?
    /// The last time the Mac answered anything.
    public var lastContact: Date?
    /// The Mac's last word on the Wi-Fi before it went (ADR-074): going to sleep, or In the
    /// Loop quitting. Cleared when it answers again. Nil from an older Mac, which never says.
    public var macAway: MacAway?

    public init() {}

    public enum Connection: Sendable, Equatable {
        case unpaired
        case connecting
        case online(since: Date, route: Route = .lan)
        case offline(since: Date, reason: OfflineReason)

        public var isOnline: Bool { if case .online = self { return true }; return false }
        /// The Mac can't run anything now, but Connect still has what it last published and
        /// keeps notes for it.
        public var relayOnly: Bool { if case .offline(_, .asleep) = self { return true }; return false }
        public var route: Route? { if case let .online(_, r) = self { return r }; return nil }
    }

    /// How the phone reached the Mac: on the same Wi-Fi, or through Connect from anywhere.
    public enum Route: String, Sendable, Equatable { case lan, cloud }

    public enum OfflineReason: Sendable, Equatable {
        /// No answer: the Mac is asleep, off, or on another network. The usual case.
        case unreachable
        /// The Mac doesn't know this phone any more.
        case unpaired
        /// The Mac answered with something this app can't use (an older Mac, say).
        case incompatible(String)
        /// Through Connect: the Mac is asleep (since the connection's `since`). Today and loops
        /// read from the relay; notes wait there for it.
        case asleep
        /// Connect shut this phone out (removed on the Mac, or Connect turned off there).
        case removed
    }

    /// Why the Mac said it was going (`mac-away`'s `why`).
    public enum MacAway: String, Sendable, Equatable { case sleep, quit }

    public struct StreamPosition: Sendable, Equatable {
        public var boot: String
        public var seq: Int
    }

    /// The loops, soonest meeting first, as Today lists them.
    public var loopsByNext: [LoopSummary] {
        let listed = home?.value.loops ?? []
        let names = Set(listed.map(\.name))
        let arriving = made.values.map(\.value).filter { !names.contains($0.name) }
        return (listed + arriving).sorted {
            switch ($0.next, $1.next) {
            case let (a?, b?): a < b
            case (_?, nil): true
            case (nil, _?): false
            default: $0.title < $1.title
            }
        }
    }

    /// What this Mac can serve (Today's capabilities); nil from an older Mac.
    public var capabilities: Set<String>? { home?.value.mac.capabilities.map(Set.init) }

    /// A board as last sent, by key (nil: the account's).
    public func board(_ key: String?) -> BoardSnapshot? { boards[key ?? ""]?.value }

    /// A board the phone has is older than the moodboards list says it is: read it again.
    public func boardIsStale(_ key: String?) -> Bool {
        guard let have = boards[key ?? ""] else { return true }
        guard let all = moodboards?.value.boards, let listed = all.first(where: { $0.key == key }) else { return false }
        // A sub-loop's board shows its loop's pins too: it's stale when either changed.
        let parent = listed.parent.flatMap { p in all.first { $0.key == p } }
        let changed = [listed.updatedAt, parent?.updatedAt].compactMap { $0.flatMap(ISODate.parse) }
        return changed.contains { $0 > have.receivedAt }
    }

    /// A loop's summary from whichever snapshot is newer: Today's arrives on every change (a
    /// build's progress), a loop's only when it's asked for.
    public func loop(_ name: String) -> LoopSummary? {
        let fromHome = home?.value.loops.first { $0.name == name }
        guard let detail = loops[name] else { return fromHome ?? made[name]?.value }
        if let fromHome, let h = home, h.receivedAt > detail.receivedAt { return fromHome }
        return detail.value.loop
    }
}

/// What a loop's page can show for a name.
public enum LoopPage: Sendable, Equatable {
    case ready(LoopSummary)
    /// Not here yet: the Mac hasn't answered since the page opened, or the loop was just made
    /// here and Today hasn't caught up.
    case arriving
    /// The Mac answered since the page opened, and it has no loop by that name.
    case missing
}

extension AppState {
    /// How long a loop just made may stay missing from what the Mac sends before the page gives up
    /// on it. Connect writes Today at most once a minute; this is twice that.
    public static let madeGrace: TimeInterval = 120

    /// The page for `name`, opened at `openedAt`. "Not on this Mac" only once the Mac has answered
    /// without it (a cached Today doesn't count), and for a loop just made (`fresh`) only after
    /// `madeGrace` of answers without it.
    public func loopPage(_ name: String, fresh: Bool, openedAt: Date) -> LoopPage {
        if let l = loop(name) { return .ready(l) }
        guard let home else { return .arriving }
        let since = fresh ? openedAt.addingTimeInterval(Self.madeGrace) : openedAt
        return home.receivedAt >= since ? .missing : .arriving
    }

    /// Made here, and the Mac hasn't sent its detail yet: the page says it's being set up.
    public func settingUp(_ name: String) -> Bool { made[name] != nil && loops[name] == nil }
}

/// Why the phone can't start a meeting on a loop right now.
public enum MeetingBlock: Sendable, Equatable {
    /// The Mac isn't answering: meetings run there.
    case macAway
    /// The Mac doesn't run meetings for a phone (an older one).
    case macTooOld
    /// Another meeting is on, on the Mac or on this phone: its loop's title.
    case busy(title: String)
}

extension AppState {
    /// Whether this phone can start a meeting on `name` now (New loop's "Start the first meeting");
    /// nil when it can. The Mac still has the last word: `meeting:start` may be refused.
    public func meetingBlock(for name: String) -> MeetingBlock? {
        guard connection.isOnline else { return .macAway }
        if let caps = capabilities, !caps.contains("meetings") { return .macTooOld }
        if let m = meeting, !m.ended, let p = m.project, p != name {
            return .busy(title: m.title ?? loop(p)?.title ?? p)
        }
        if let live = home?.value.live, live.project != name { return .busy(title: live.title) }
        return nil
    }
}

/// A value from the Mac and when the phone got it.
public struct Stamped<Value: Sendable & Equatable>: Sendable, Equatable {
    public var value: Value
    public var rev: Int
    public var receivedAt: Date

    public init(value: Value, rev: Int, receivedAt: Date) {
        self.value = value; self.rev = rev; self.receivedAt = receivedAt
    }
}

/// A meeting, as the phone follows or takes it.
public struct LiveMeeting: Sendable, Equatable {
    public var project: String?
    public var title: String?
    /// The phone started it (taking the meeting), rather than following one on the Mac.
    public var fromPhone = false
    public var startedAt: Date?
    public var stage: StageItem?
    /// The Mac's picture of the stage at phone width (`stage-image`), when it has one.
    public var stagePicture: StageImage?
    /// The stage changed to something with a picture that hasn't arrived yet.
    public var stagePicturePending = false
    /// A decision is on the Mac's stage; the phone shows it as a sheet over the work.
    var decisionOnStage = false
    public var segment: String?
    /// The sections the meeting has been to, as the Mac's agenda marks them: covered ones show a
    /// check in the phone's list (the owner, Nov 1: "items already covered show empty circles").
    public var seen: Set<String> = []
    /// The Mac's latest bridge line for this phone to say while Claude writes (ADR-088), and
    /// how many have come, so each is said at most once.
    public var bridge: String?
    public var bridgeSeq = 0
    /// The one sentence Claude is saying now.
    public var caption = ""
    public var presence: Presence = .idle
    public var transcript: [Line] = []
    public var ask: Ask?
    /// The ask the phone has answered and is waiting on the Mac for.
    public var answering: String?
    public var decided: [Decision] = []
    public var plan: MeetingPlan?
    public var booked: Booking?
    public var ended = false
    public var endedMeetingId: String?
    /// The rating given on the After card, once the Mac took it.
    public var rated: Int?
    /// The rating's ask, kept once it's answered: a changed score goes to the same ask, and the
    /// Mac replaces the first with it.
    public var ratedAsk: String?
    /// What Claude says it's building now, after the meeting.
    public var builds: [String] = []
    public var buildStatus: String?
    /// The connection dropped mid-meeting; what's shown may be behind.
    public var stale = false
    /// Claude asked for a rating: the meeting is wrapping up, so the After card shows.
    public var wrapping = false
    public var problem: String?
    /// Questions Claude is looking into in the background (ADR-095), for the job chip.
    public var jobs = MeetingJobs()
    private var nextLine = 0
    /// Lines this phone typed that the Mac hasn't echoed yet.
    var echoes: [String] = []
    /// Claude's voice is on: captions come from `spoken`, not from whole replies.
    var voiced = false
    /// How long a start the phone asked for may be missing from Today before it counts as failed.
    public static let startGrace: TimeInterval = 45

    public init(project: String? = nil, title: String? = nil, fromPhone: Bool = false, startedAt: Date? = nil) {
        self.project = project; self.title = title; self.fromPhone = fromPhone; self.startedAt = startedAt
    }

    public struct Line: Sendable, Equatable, Identifiable {
        public enum Who: String, Sendable { case claude, you, note }
        public var id: Int
        public var who: Who
        public var text: String
        /// Claude's line, cut off: what was said of it, and what never was (ADR-079).
        public var cut: Cut?
        /// Where it came from (a background answer's sources, ADR-095), in small text under it.
        public var refs: [String] = []
        /// For the chat only: never said aloud or captioned (a background answer's detail).
        public var aside = false

        public struct Cut: Sendable, Equatable {
            public var said: String
            public var unsaid: String
            public init(said: String, unsaid: String) { self.said = said; self.unsaid = unsaid }
        }
    }

    public struct Decision: Sendable, Equatable {
        public var question: String
        public var answer: String
    }

    public struct Booking: Sendable, Equatable {
        public var meetingId: String
        public var when: String
        public var date: Date? { ISODate.parse(when) }
    }

    /// Claude was cut off: the latest of its lines with these words is marked with what was said
    /// of it (the first mark stays: it's the cut that happened).
    public mutating func markCut(_ text: String, said: String, unsaid: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let i = transcript.lastIndex(where: { $0.who == .claude && $0.text == t }), transcript[i].cut == nil else { return }
        transcript[i].cut = Line.Cut(said: said, unsaid: unsaid)
    }

    mutating func add(_ who: Line.Who, _ text: String, refs: [String] = [], aside: Bool = false) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        transcript.append(Line(id: nextLine, who: who, text: t, refs: refs, aside: aside))
        nextLine += 1
    }

    /// A job's latest revision (an event, or an answer from the Mac). A job just said puts its
    /// detail in the chat, as Claude's, with its sources (ADR-095).
    @discardableResult
    public mutating func apply(job: PhoneJob, at: Date) -> MeetingJobs.Outcome {
        let outcome = jobs.apply(job, at: at)
        let fresh: Bool = switch outcome {
        case .new: true
        case let .updated(from): from != .said
        case .repeated, .stale: false
        }
        if fresh, job.state == .said, let detail = job.detail {
            add(.claude, detail, refs: job.sources.map(\.ref), aside: true)
        }
        return outcome
    }

    /// `meeting:jobs`' answer: the jobs as the Mac has them now replace the phone's.
    public mutating func replaceJobs(with list: [PhoneJob], at: Date) {
        jobs.keepOnly(Set(list.map(\.id)))
        for j in list { apply(job: j, at: at) }
    }

    /// Where the meeting is in its plan: "2 of 5" and the segment's title.
    public var position: (index: Int, count: Int, title: String)? {
        guard let plan, let segment, let i = plan.segments.firstIndex(where: { $0.id == segment }) else { return nil }
        return (i + 1, plan.segments.count, plan.segments[i].title)
    }

    /// Where a rating goes: the rating ask that's open, or the one already answered (to change it).
    public var rateAskId: String? {
        if case let .rate(id)? = ask { return id }
        return ratedAsk
    }

    /// The After card shows once the meeting ended or Claude asked for a rating (its last ask).
    public var isWrappingUp: Bool { ended || wrapping }
}
