import Foundation

// Codable mirrors of the snapshot types in src/phone/protocol.ts. Optional where the Mac may
// leave a field out; unknown fields are ignored, so the Mac can add some within a version.

/// A loop as the Mac reports it (`LoopSummary`).
public struct LoopSummary: Codable, Sendable, Hashable, Identifiable {
    public var name: String
    public var title: String
    public var goal: String
    public var status: String
    public var openTasks: Int
    public var doneTasks: Int
    public var workCount: Int
    public var changes: Int
    public var openQuestions: Int?
    public var lastMeeting: String?
    public var nextMeeting: String?
    public var nextMeetingId: String?
    public var progress: Progress?
    public var prepared: Prepared?
    /// The role Claude plays in this loop (ADR-055): board, manager, collaborator, employee,
    /// intern. Older Macs leave it out.
    public var role: String? = nil
    /// How Claude works on it and the chip's words ("Coaching you") (ADR-042).
    public var mode: String? = nil
    public var modeChip: String? = nil
    /// Its loop, when it's a sub-loop.
    public var parent: String? = nil
    /// The template it was started from (`ProjectSummary.loop`: "open" for From scratch), so the
    /// phone can say what the first meeting leads to. The Mac has always sent it; older phones
    /// ignored it.
    public var loop: String? = nil
    /// The last build stopped ("failed") or paused, and nothing has run since.
    public var lastBuild: LastBuild? = nil
    /// Its picture (ADR-080). Older Macs leave it out; the phone draws the pattern from the name.
    public var visual: LoopVisual? = nil
    /// A shared loop (ADR-091): who's in it, someone meeting or building on another Mac, and the
    /// "done on Sam's Mac" card. Absent for a loop only on the Mac, and from older Macs.
    public var shared: SharedLoop? = nil
    /// Connect only: the opaque id of this loop's snapshot document in the relay (the name
    /// stays inside the ciphertext).
    public var cloudId: String?

    public var id: String { name }

    public struct Progress: Codable, Sendable, Hashable {
        public var done: Double
        public var total: Double
        public var current: String?
    }

    public struct LastBuild: Codable, Sendable, Hashable {
        public var status: String
        public var text: String
    }

    public struct Prepared: Codable, Sendable, Hashable {
        public var story: String?
        public var segments: Int
        public var sections: [String]
    }

    public init(name: String, title: String, goal: String = "", status: String, openTasks: Int = 0,
                doneTasks: Int = 0, workCount: Int = 0, changes: Int = 0, openQuestions: Int? = nil,
                lastMeeting: String? = nil, nextMeeting: String? = nil, nextMeetingId: String? = nil,
                progress: Progress? = nil, prepared: Prepared? = nil, role: String? = nil, modeChip: String? = nil) {
        self.name = name; self.title = title; self.goal = goal; self.status = status
        self.openTasks = openTasks; self.doneTasks = doneTasks; self.workCount = workCount
        self.changes = changes; self.openQuestions = openQuestions; self.lastMeeting = lastMeeting
        self.nextMeeting = nextMeeting; self.nextMeetingId = nextMeetingId; self.progress = progress
        self.prepared = prepared; self.role = role; self.modeChip = modeChip
    }

    /// Where the loop stands (`ProjectStatus` in ipc.ts); anything newer reads as `.other`.
    public var state: LoopState { LoopState(rawValue: status) ?? .other }
    public var next: Date? { nextMeeting.flatMap(ISODate.parse) }
    public var last: Date? { lastMeeting.flatMap(ISODate.parse) }
}

public enum LoopState: String, Sendable, Hashable {
    case new, building, planning, ready, waiting, idle, other
    case inMeeting = "in-meeting"
}

/// A calendar entry (`CalendarEntry`): a booked meeting, a held one, or a stretch Claude built.
public struct CalendarEntry: Codable, Sendable, Hashable {
    public var project: String
    public var title: String
    public var kind: String
    public var start: String
    public var end: String
    public var meetingId: String?

    public var startDate: Date? { ISODate.parse(start) }
    public var endDate: Date? { ISODate.parse(end) }
    public var isBuild: Bool { kind == "build" }
}

/// Something that needs the person (`InboxItem`): a question, a queued decision, or feedback.
public struct InboxItem: Codable, Sendable, Hashable, Identifiable {
    public var kind: String
    public var project: String
    public var id: String
    public var text: String
    public var state: String
    public var at: String?

    public init(kind: String, project: String, id: String, text: String, state: String, at: String? = nil) {
        self.kind = kind; self.project = project; self.id = id; self.text = text; self.state = state; self.at = at
    }

    public var isOpenQuestion: Bool { kind == "question" && state == "open" }
}

/// A piece of work on a loop's shelf (`WorkPiece`).
public struct WorkPiece: Codable, Sendable, Hashable, Identifiable {
    public var path: String
    public var kind: String
    public var title: String
    public var count: Int?
    public var updatedAt: String
    /// A JPEG data URL, when the Mac has a preview.
    public var thumb: String?

    public var id: String { path }

    /// The preview's bytes, decoded from its data URL.
    public var thumbData: Data? {
        guard let thumb, let comma = thumb.firstIndex(of: ","), thumb.hasPrefix("data:") else { return nil }
        return Data(base64Encoded: String(thumb[thumb.index(after: comma)...]))
    }
}

/// A held meeting, as minutes (`MeetingRecord`).
public struct MeetingRecord: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var endedAt: String
    public var minutes: Int?
    public var decisions: [String]
    public var built: [String]
    public var excerpt: [Line]

    public struct Line: Codable, Sendable, Hashable {
        public var who: String
        public var text: String
    }

    public var ended: Date? { ISODate.parse(endedAt) }
}

/// Today, in one snapshot (`HomeSnapshot`).
public struct HomeSnapshot: Codable, Sendable, Hashable {
    public var mac: Mac
    public var loops: [LoopSummary]
    public var calendar: [CalendarEntry]
    public var inbox: [InboxItem]
    public var live: Live?
    /// Saves from a phone the Mac filed onto a moodboard in the last day (ADR-056); older Macs
    /// leave it out. How a phone on Connect, or one that was away, hears where a save went.
    public var moodboardFiled: [MoodboardFiled]? = nil
    /// Shared loops (a beta, ADR-091) are on in the Mac's Settings. Off when absent (older Macs):
    /// the phone shows no shared-loop card, catch-up or states then.
    public var sharedLoops: Bool? = nil

    public struct Mac: Codable, Sendable, Hashable {
        public var name: String
        public var awake: Bool
        public var at: String
        /// What this Mac can serve (its hello's capabilities, here too because through Connect
        /// the phone never sees its hello) (ADR-067). Older Macs leave it out.
        public var capabilities: [String]? = nil
    }

    public struct Live: Codable, Sendable, Hashable {
        public var project: String
        public var title: String
        public var startedAt: String
        /// Where the meeting runs now: "phone", or "mac" once the Mac has taken it over. Older
        /// Macs leave it out.
        public var channel: String? = nil
    }
}

/// A save filed onto a moodboard (`MoodboardFiled` in protocol.ts; also the
/// `moodboard-filed` event): `id` is the inbox id `moodboard:save` answered.
public struct MoodboardFiled: Codable, Sendable, Hashable {
    public var id: String
    /// The loop's name; nil is the account's moodboard, the one every loop shares.
    public var board: String?
    public var boardTitle: String
    /// "claude" (Claude sorted it) or "target" (it went where it was sent).
    public var by: String
    public var reason: String
    public var at: String?
}

/// One loop in detail (`LoopSnapshot`).
public struct LoopSnapshot: Codable, Sendable, Hashable {
    public var loop: LoopSummary
    public var work: [WorkPiece]
    public var meetings: [MeetingRecord]
    public var questions: [InboxItem]
    // ADR-067: the loop's detail. Older Macs send none of these.
    public var charter: PhoneCharter? = nil
    public var plan: LoopPlan? = nil
    /// What good looks like and what done means, as text.
    public var standard: String? = nil
    public var decisions: [PhoneDecision]? = nil
    public var feedback: [PhoneFeedback]? = nil
    public var exports: [PhoneExport]? = nil
}

// MARK: - Shared loops (ADR-091)

/// A person in a shared loop (`PhonePerson`): a name, and their disc's colour and initial.
public struct SharedPerson: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// `#rrggbb`.
    public var color: String
    public var initial: String
    /// The person holding this phone.
    public var you: Bool? = nil

    public init(id: String, name: String, color: String, initial: String, you: Bool? = nil) {
        self.id = id; self.name = name; self.color = color; self.initial = initial; self.you = you
    }

    public var isYou: Bool { you == true }
    /// The disc's colour as 0…1 components, or nil when it isn't `#rrggbb`.
    public var rgb: (r: Double, g: Double, b: Double)? { LoopPattern.rgb(color) }
}

/// "Done on Sam's Mac" (`PhoneElsewhere`): another Mac took the meeting and did the work, and
/// this Mac pulled it in. Catch up is `meeting:start` with `{ kind: "catch-up" }`; Dismiss is
/// `sharing:seen`.
public struct SharedElsewhere: Codable, Sendable, Hashable, Identifiable {
    /// The newest commit it covers.
    public var id: String
    public var person: SharedPerson
    /// "Sam's MacBook Air".
    public var mac: String
    /// The build for that meeting is done (not still going on the other Mac).
    public var finished: Bool
    /// "Sam's Mac finished the work from Tuesday's meeting".
    public var headline: String
    /// "3 pages changed, a logo, the plan updated".
    public var summary: String
    public var built: [String]
    public var decisions: [String]
    /// Work paths that are new or changed.
    public var work: [String]
    public var meetingAt: String? = nil
    public var at: String
}

/// A shared loop, on its `LoopSummary` (`PhoneShared`).
public struct SharedLoop: Codable, Sendable, Hashable {
    /// "owner/name" on GitHub.
    public var repo: String
    public var members: [SharedPerson]
    /// Someone else is in a meeting on this loop now.
    public var meeting: Meeting? = nil
    /// Another Mac took the meeting, so it's doing the work.
    public var building: Building? = nil
    /// This Mac met while another was still building: its work starts when that one is done.
    public var queued: Bool? = nil
    public var elsewhere: SharedElsewhere? = nil
    public var sync: Sync

    public struct Meeting: Codable, Sendable, Hashable {
        public var person: SharedPerson
        public var since: String
    }

    public struct Building: Codable, Sendable, Hashable {
        public var person: SharedPerson
        public var mac: String
        public var since: String
        /// No word from that Mac for a couple of hours.
        public var quiet: Bool? = nil
    }

    public struct Sync: Codable, Sendable, Hashable {
        /// ok, offline, signed-out, attention or paused; anything newer reads as ok.
        public var state: String
        public var note: String? = nil

        public enum State: String, Sendable { case ok, offline, attention, paused; case signedOut = "signed-out" }
        public var kind: State { State(rawValue: state) ?? .ok }
    }

    /// The Mac turned shared loops (the beta) off: only the quiet "sync is off" line shows.
    public var paused: Bool { sync.kind == .paused }
    /// Everyone but the person holding this phone.
    public var others: [SharedPerson] { members.filter { !$0.isYou } }
    public var isQueued: Bool { queued == true }
}

/// ISO 8601 times as the Mac writes them (`toISOString()`, with milliseconds), and without.
public enum ISODate {
    private static let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let whole = Date.ISO8601FormatStyle()

    public static func parse(_ s: String) -> Date? {
        (try? fractional.parse(s)) ?? (try? whole.parse(s))
    }

    public static func string(_ d: Date) -> String { fractional.format(d) }
}
