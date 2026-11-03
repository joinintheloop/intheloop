import Foundation

/// Why this iPhone can't reach its Mac, as precisely as the phone can tell, and the one step
/// that fixes it (ADR-074). The owner, 2026-11-01: "Make it clear -- and how to fix. So is the
/// computer offline? need to be on same wifi? remind that In the Loop runs locally from your
/// computer, etc."
///
/// `Reach.diagnose` reads only what the phone knows: the connection state, whether Connect is on
/// and whether its relay answered, the phone's own network (NWPathMonitor), whether iOS let it
/// look on the local network, and the Mac's last word on the Wi-Fi (`mac-away`). `ReachAdvice`
/// turns the cause into words: a line for where the app says it today, and a small sheet.
public enum Reach {
    /// The phone's own way onto the internet, as NWPathMonitor says.
    public enum Network: String, Sendable, Equatable {
        case wifi, wired, cellular, other, none, unknown

        /// On a network the Mac could be on too.
        public var isLocal: Bool { self == .wifi || self == .wired }
    }

    /// Everything the phone knows about why the Mac isn't answering.
    public struct Facts: Sendable, Equatable {
        public var connection: AppState.Connection
        /// This iPhone is in Connect (approved by the Mac).
        public var connectOn: Bool
        /// Connect is on and the relay was tried: whether it answered. Nil: not tried yet.
        public var relayAnswered: Bool?
        public var network: Network
        /// iOS said no when the phone looked for the Mac on this network (Local Network off).
        public var localNetworkDenied: Bool
        /// The Mac's last word on the Wi-Fi, if it said one.
        public var macAway: AppState.MacAway?

        public init(connection: AppState.Connection, connectOn: Bool = false, relayAnswered: Bool? = nil,
                    network: Network = .unknown, localNetworkDenied: Bool = false, macAway: AppState.MacAway? = nil) {
            self.connection = connection; self.connectOn = connectOn; self.relayAnswered = relayAnswered
            self.network = network; self.localNetworkDenied = localNetworkDenied; self.macAway = macAway
        }
    }

    /// The likely cause, most certain first.
    public enum Cause: Sendable, Equatable {
        /// Connect's relay says the Mac is asleep (or hasn't been heard from), or the Mac said on
        /// the Wi-Fi that it was going to sleep. `since`: its last word, when known.
        case asleep(since: Date?, saidSo: Bool)
        /// The Mac said In the Loop was quitting: the Mac may be awake, the app isn't running.
        case closed(since: Date?)
        /// This iPhone has no network at all.
        case phoneOffline
        /// iOS isn't letting In the Loop look on the local network.
        case localNetworkOff
        /// Connect is off and the phone isn't on a Wi-Fi (cellular, say): it can't be on the Mac's.
        case notOnWifi(cellular: Bool)
        /// Connect is on, the phone has a network, but the relay didn't answer.
        case relayUnreachable
        /// On a Wi-Fi, Connect off, and nothing answered: In the Loop closed, the Mac asleep, or
        /// another Wi-Fi. The phone can't tell which.
        case noAnswerOnWifi
        /// None of the above is certain.
        case unknown
    }

    /// The cause, or nil when the phone isn't simply out of reach (online, finding it, unpaired,
    /// removed from Connect, an older Mac: those have their own words).
    public static func diagnose(_ f: Facts) -> Cause? {
        let since: Date
        switch f.connection {
        case let .offline(s, .asleep):
            // Connect marks the Mac asleep when In the Loop quits too; its own word says which.
            return f.macAway == .quit ? .closed(since: s) : .asleep(since: s, saidSo: f.macAway == .sleep)
        case let .offline(s, .unreachable): since = s
        default: return nil
        }
        if f.network == .none { return .phoneOffline }
        // The Mac's own word beats anything inferred.
        switch f.macAway {
        case .quit?: return .closed(since: since)
        case .sleep?: return .asleep(since: since, saidSo: true)
        case nil: break
        }
        if f.localNetworkDenied { return .localNetworkOff }
        if f.connectOn, f.relayAnswered == false, f.network != .unknown { return .relayUnreachable }
        if !f.connectOn {
            switch f.network {
            case .cellular: return .notOnWifi(cellular: true)
            case .other: return .notOnWifi(cellular: false)
            case .wifi, .wired: return .noAnswerOnWifi
            default: break
            }
        }
        return .unknown
    }
}

/// What the phone says about a cause: one line where it says it today, and the sheet behind it.
public struct ReachAdvice: Sendable, Equatable {
    /// The one step that fixes it, as a button, where the phone can take you there.
    public enum Fix: Sendable, Equatable {
        /// iOS Settings › In the Loop (Local Network lives there).
        case openSettings
        /// You › Your Mac, where Connect is turned on.
        case turnOnConnect
    }

    /// A check on the list, and whether the phone already knows it's fine (or the problem).
    public struct Check: Sendable, Equatable, Identifiable {
        public enum Known: Sendable, Equatable { case fine, problem, unknown }
        public var id: String
        public var text: String
        public var known: Known
    }

    /// The line where the app says it (Today, a loop, Meet now): "Jack's Mac mini is asleep".
    public var headline: String
    /// What to do, in a few words, under it: "Wake it · notes wait for it".
    public var short: String
    /// The sheet's first paragraph: the likely cause and what to do, plainly.
    public var detail: String
    public var fix: Fix?
    /// The fix button's words.
    public var fixTitle: String?
    public var checklist: [Check]
    /// The cause, kept for tests and the sheet's symbol.
    public var cause: Reach.Cause

    /// The reminder every sheet ends with.
    public static func reminder(_ mac: String) -> String {
        "In the Loop runs on \(mac): your loops, meetings and Claude live there, and this iPhone is a remote for it. Notes and saves you make now wait on this iPhone and go through when it answers."
    }

    /// `ago` says how long ago a moment was ("47 min ago"); the app passes its own.
    public init(_ cause: Reach.Cause, facts: Reach.Facts, mac: String, ago: (Date) -> String) {
        self.cause = cause
        switch cause {
        case let .asleep(since, saidSo):
            let seen = since.map { saidSo ? "It went to sleep \(ago($0))." : "Last heard from \(ago($0))." } ?? ""
            headline = "\(mac) is asleep"
            short = since.map { "Since \(ago($0)) · notes wait for it" } ?? "Notes wait for it"
            detail = "\(seen) Wake it: open the lid or press a key. The phone finds it again by itself.".trimmingCharacters(in: .whitespaces)
        case let .closed(since):
            headline = "In the Loop is closed on \(mac)"
            short = "Open it there · notes wait for it"
            detail = "\(since.map { "It was closed \(ago($0))." } ?? "It was closed.") Open In the Loop on \(mac) and this iPhone finds it again by itself."
        case .phoneOffline:
            headline = "This iPhone is offline"
            short = "Check your connection"
            detail = "This iPhone has no internet or Wi-Fi right now, so it can\u{2019}t reach \(mac). Check Wi-Fi or mobile data in Control Center."
        case .localNetworkOff:
            headline = "Local Network is off for In the Loop"
            short = "Turn it on in Settings"
            detail = "iOS isn\u{2019}t letting In the Loop look for \(mac) on this Wi-Fi. Turn on Local Network: Settings \u{203A} In the Loop \u{203A} Local Network."
            fix = .openSettings
            fixTitle = "Open Settings"
        case let .notOnWifi(cellular):
            headline = "Not on \(mac)\u{2019}s Wi-Fi"
            short = "Join its Wi-Fi, or turn on Connect"
            detail = "This iPhone is on \(cellular ? "mobile data" : "another network"), and without Connect it only reaches \(mac) on the same Wi-Fi. Join that Wi-Fi, or turn on Connect to reach it from anywhere."
            fix = .turnOnConnect
            fixTitle = "Turn on Connect"
        case .relayUnreachable:
            headline = "Can\u{2019}t reach Connect"
            short = "Check your connection"
            detail = "Connect\u{2019}s relay didn\u{2019}t answer, so this iPhone can\u{2019}t tell whether \(mac) is awake. Check your connection; on \(mac)\u{2019}s Wi-Fi it doesn\u{2019}t need the relay."
        case .noAnswerOnWifi:
            headline = "\(mac) isn\u{2019}t answering"
            short = "Is In the Loop open on it?"
            detail = "This iPhone looked on this Wi-Fi and nothing answered. In the Loop may be closed on \(mac), or it\u{2019}s asleep, or on a different Wi-Fi."
            fix = .turnOnConnect
            fixTitle = "Turn on Connect"
        case .unknown:
            headline = "Can\u{2019}t reach \(mac)"
            short = "Notes wait for it · what to check"
            detail = "This iPhone can\u{2019}t tell why \(mac) isn\u{2019}t answering. One of these is usually it."
        }
        if case .noAnswerOnWifi = cause, facts.connectOn { fix = nil; fixTitle = nil }
        if case .notOnWifi = cause, facts.connectOn { fix = nil; fixTitle = nil }

        // The checklist: the same four every time, so it's learnable; what the phone knows is marked.
        let asleep: Check.Known = if case .asleep = cause { .problem } else if case .closed = cause { .fine } else { .unknown }
        let open: Check.Known = if case .closed = cause { .problem } else { .unknown }
        let together: Check.Known = switch cause {
        case .notOnWifi, .phoneOffline, .relayUnreachable: .problem
        default: facts.connectOn && facts.relayAnswered == true ? .fine : .unknown
        }
        let local: Check.Known = facts.localNetworkDenied ? .problem : .unknown
        checklist = [
            Check(id: "awake", text: "\(mac) is on and awake, lid open", known: asleep),
            Check(id: "open", text: "In the Loop is open on it", known: open),
            Check(id: "network", text: facts.connectOn ? "This iPhone is online (Connect reaches it from anywhere)" : "This iPhone is on the same Wi-Fi as \(mac)", known: together),
            Check(id: "local", text: "Local Network is on for In the Loop in iOS Settings", known: local),
        ]
    }
}
