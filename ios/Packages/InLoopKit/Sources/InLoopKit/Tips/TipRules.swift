import Foundation

/// Tips, as Claude telling you (ADR-092): the rules, apart from the views so they can be tested.
/// The same rules as the Mac's `src/app/shared/tips.ts`; the words are the app's `TipsData`.
///
/// - One at a time: the app shows one tip at once.
/// - At the right moment: the first time you reach something (`first`), a feature that just
///   shipped (`new`), something done the long way (`longway`), or stuck on a meeting's controls
///   (`stuck`). The last two need their moment to have happened.
/// - Once, unless it's useful again: a tip counts one show per day it appears, up to `max`
///   days; Got it or Show me ends it, except Show me on an `again` tip (stuck recurs).
/// - One new tip a day: an unprompted tip never seen before waits if another was seen for the
///   first time today. One that answers what you just did doesn't wait, or use the day up.
/// - Easy to stop: "No more tips" turns them all off, which is You › Tips.
/// - Counted, locally: shown, dismissed, Show me and No more tips, per tip. Nothing is synced
///   with the Mac: tips are this device's own (no protocol change).
public enum TipTrigger: String, Codable, Sendable {
    case first, new, longway, stuck

    /// Answers what you just did, so it doesn't wait for tomorrow.
    var answers: Bool { self == .longway || self == .stuck }
    /// Waits for its moment, fired by the screen.
    var moment: Bool { answers }
}

public struct TipRule: Sendable, Equatable {
    public let id: String
    public let trigger: TipTrigger
    /// Days it may show.
    public let max: Int
    /// Show me leaves it to come back another day (being stuck recurs).
    public let again: Bool

    public init(id: String, trigger: TipTrigger, max: Int = 1, again: Bool = false) {
        self.id = id
        self.trigger = trigger
        self.max = max
        self.again = again
    }
}

public struct TipStats: Codable, Sendable, Equatable {
    public var shown = 0
    public var dismissed = 0
    public var showMe = 0
    public var noMore = 0
    public init() {}
}

public enum TipEvent: String, Sendable {
    case shown, dismissed, showMe, noMore
}

public struct TipStore: Codable, Sendable, Equatable {
    public struct Seen: Codable, Sendable, Equatable {
        public var n = 0
        public var day: String?
        public var done = false
    }

    /// You › Tips, off (also "No more tips").
    public var off = false
    public var seen: [String: Seen] = [:]
    /// The day a tip was last shown for the first time.
    public var firstShownDay: String?
    public var stats: [String: TipStats] = [:]

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        off = (try? c.decode(Bool.self, forKey: .off)) ?? false
        seen = (try? c.decode([String: Seen].self, forKey: .seen)) ?? [:]
        firstShownDay = try? c.decode(String.self, forKey: .firstShownDay)
        stats = (try? c.decode([String: TipStats].self, forKey: .stats)) ?? [:]
    }

    /// Local `YYYY-MM-DD`: a day is the person's day.
    public static func day(_ now: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Whether `rule`'s tip may show now. `fired`: its moment happened (long way, stuck).
    public func canShow(_ rule: TipRule, fired: Bool, now: Date) -> Bool {
        if off { return false }
        if rule.trigger.moment, !fired { return false }
        let today = Self.day(now)
        let s = seen[rule.id]
        if s?.done == true { return false }
        if let s, s.day != today, s.n >= rule.max { return false }
        if s == nil, firstShownDay == today, !rule.trigger.answers { return false }
        return true
    }

    /// Counts a show: once a day, however often it's drawn.
    public mutating func shown(_ rule: TipRule, now: Date) {
        let today = Self.day(now)
        let s = seen[rule.id]
        if s?.day == today { return }
        if s == nil, !rule.trigger.answers { firstShownDay = today }
        seen[rule.id] = Seen(n: (s?.n ?? 0) + 1, day: today, done: s?.done ?? false)
        count(rule.id, .shown)
    }

    /// Got it.
    public mutating func dismissed(_ id: String) {
        seen[id, default: Seen()].done = true
        count(id, .dismissed)
    }

    /// Show me: done, unless it can be useful again.
    public mutating func showedMe(_ rule: TipRule) {
        if !rule.again { seen[rule.id, default: Seen()].done = true }
        count(rule.id, .showMe)
    }

    /// No more tips: all of them off.
    public mutating func noMore(_ id: String) {
        off = true
        count(id, .noMore)
    }

    public mutating func count(_ id: String, _ what: TipEvent) {
        var s = stats[id] ?? TipStats()
        switch what {
        case .shown: s.shown += 1
        case .dismissed: s.dismissed += 1
        case .showMe: s.showMe += 1
        case .noMore: s.noMore += 1
        }
        stats[id] = s
    }
}
