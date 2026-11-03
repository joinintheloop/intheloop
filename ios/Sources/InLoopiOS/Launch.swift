import Foundation
import InLoopKit

/// How the app was launched, for automation (scripts/ios-shots.sh) and the demo video:
///
///     INLOOP_PAIR=<inloop://pair link>   pair on launch
///     INLOOP_FIXTURES=1                  a Mac made of ios/Fixtures: no network at all
///     INLOOP_SHOW=today|loop:<name>|meeting|decision|after|pair|live|tour
///     INLOOP_MAC=asleep                  (fixtures) the Mac doesn't answer; Today shows the cache
///     INLOOP_MAC=slept|closed|nolocal|cellular|nonet|unknown   (fixtures, ADR-074) the same, and
///                                        why: the Mac said it was going to sleep, said In the Loop
///                                        quit, Local Network is off, the phone is on mobile data
///                                        (Connect off), the phone is offline, nothing known
///     INLOOP_NOTE=<text>                 (fixtures) send this to the loop on screen first
///     INLOOP_SCROLL=bottom               start Today or a loop scrolled to its end (screenshots)
///     INLOOP_SNAPSHOT_LAG=<seconds>      (fixtures) a loop made on the phone stays out of Today and
///                                        its own snapshot that long, as through Connect
///     INLOOP_CONNECT=on|away|asleep|norelay   (fixtures) Connect is set up; reached away from
///                                        home, the Mac is asleep and the relay answers, or the
///                                        relay doesn't answer at all (ADR-074)
///     INLOOP_FIRESTORE_EMULATOR=host:port, INLOOP_AUTH_EMULATOR=host:port
///                                        Connect against the Firebase emulators, not the project
///     INLOOP_DEMO=1                      start as if "Try a demo" was tapped on the Pair screen
///     INLOOP_ORIENT=landscape            (meeting states) turn the call sideways
///     INLOOP_AWAY_LIMIT=<seconds>        (fixtures, ADR-083) a meeting paused by leaving the app
///                                        ends after this long away, not ten minutes
///     INLOOP_SHOW=save-photo|save-link|saved   (fixtures) the Save sheet with a picture, with a
///                                        link for one loop, or "Saved" after a picture went
///     INLOOP_SHOW=meeting-chat|meeting-voice|meeting-point|meeting-pill|meeting-before   the
///                                        meeting with its chat open, you talking, a point on
///                                        the stage, minimized to Today, or a before/after
///     INLOOP_SHOW=sharecard              (fixtures) Today with the share-sheet card (ADR-066)
///     INLOOP_PERMS=not-asked|mic-off|both-off|speech-blocked|allowed   (fixtures, ADR-070) what
///                                        iOS pretends to say about the mic and speech recognition
///     INLOOP_SHOW=prejoin|ready|meeting-guide|meeting-backon   (fixtures, ADR-070) the
///                                        pre-meeting check, You › Ready for meetings, the guide
///                                        back from "Don't Allow" over a meeting, "You're back on"
///     INLOOP_SHOW=braindump|braindump-text|braindump-sorting|braindump-review   (fixtures, ADR-069)
///                                        the Brain dump sheet: empty, with the demo's words typed,
///                                        sent and still sorting, or sorted into its review
///
/// INLOOP_SHOW=reach (fixtures, ADR-074) opens Today's "Can't reach your Mac" sheet.
/// INLOOP_SHOW=meeting-screen|meeting-pip (fixtures, ADR-081): the meeting after "Show Claude my
/// screen" ran with the fixture screenshot (`Fixtures/demo/screen.jpg`, through the App Intent),
/// or with picture in picture started. INLOOP_SHOW=meeting-opening (fixtures): the meeting before
/// Claude first speaks (the plan in, nothing on stage yet). INLOOP_SHOW=meeting-live (ADR-089): a
/// live screen share, fed from the same screenshot, with a line that sends two frames.
/// INLOOP_SHOW also takes scan (Pair with the camera open), approve (waiting for the Mac to say
/// yes) and settings (the Settings sheet), and call: against a live Mac (`inloop phone
/// --demo-home`), Meet now on the first loop with the real audio stack, for trying the call in
/// the background and its Live Activity (ADR-051).
/// INLOOP_TIPS=<tip id>|all (fixtures, ADR-092): Claude's tips, from a fresh store that isn't
/// saved; one id also fires its moment (talking while muted). Fixture runs have no tips without it.
/// Simulator launch arguments `-INLOOP_SHOW meeting` work too (UserDefaults' argument domain).
struct Launch {
    var pairLink: String?
    var fixtures = false
    var show: Show = .today
    var macAsleep = false
    var note: String?
    var scrollToEnd = false
    var tips: String?
    var connect: String?
    var firestoreEmulator: String?
    var authEmulator: String?
    var landscape = false
    /// Seconds a new loop stays out of the fixture Mac's snapshots (Connect's once a minute).
    var snapshotLag: Double?
    /// "Try a demo" from the Pair screen: fixtures at Today, under a Demo banner (Demo.swift).
    var demo = false
    /// INLOOP_DEMO=1: open straight into "Try a demo" (screenshots of it, a review recording).
    var startInDemo = false
    /// INLOOP_PERMS (fixtures): what iOS pretends to say about the mic and speech recognition.
    var permissions: CallReadiness?
    /// ADR-074 (fixtures): what the phone knows about why the Mac doesn't answer.
    var reach: ReachFixture?
    /// INLOOP_AWAY_LIMIT=<seconds> (fixtures, ADR-083): how long a meeting paused by leaving the
    /// app waits, in place of ten minutes, so a test can see it end.
    var awayLimit: TimeInterval?
    /// INLOOP_RELAUNCHED=1 (fixtures, ADR-087): the fixture meeting on this phone is found as an
    /// app opened again mid-meeting would find it, so it comes back paused.
    var relaunchedMeeting = false
    /// INLOOP_JOB=working|ready|failed|several (fixtures, ADR-095): the meeting gets a background
    /// job from the fixture Mac once its stage is up, for the job chip's screenshots and tests.
    var job: String?

    struct ReachFixture {
        var network: Reach.Network = .wifi
        var localNetworkDenied = false
        var relayAnswered: Bool?
        var macAway: AppState.MacAway?
    }

    enum Show: Equatable {
        case today, loop(String), meeting, decision, after, pair, live, tour, scan, approve, settings
        case meetingChat, meetingVoice, meetingPoint, meetingPill, meetingBefore
        /// Your words heard a word at a time, again and again (the caption must stay still).
        case meetingHearing
        /// ADR-079: Claude cut off mid-reply (the caption, and the chat), and a sentence too long
        /// for three lines, captioned whole.
        case meetingCut, meetingCutChat, meetingLong
        /// The demo against a real Mac (`inloop phone --demo-home`), with simulated speech.
        case liveTour
        /// Meet now against a real Mac, with the real audio stack.
        case call
        /// ios-save (ADR-057): the Save sheet, and its confirmation.
        case savePhoto, saveLink, saved
        /// Today with the one-time "Put In the Loop in your share sheet" card (ADR-066).
        case shareCard
        /// ADR-069: the Brain dump sheet, empty, typed, sorting, or its review.
        case brainDump, brainDumpText, brainDumpSorting, brainDumpReview
        /// ADR-070: the pre-meeting check, You › Ready for meetings, the Settings guide over a
        /// meeting (after a tap on Unmute), and "You're back on".
        case preJoin, ready, meetingGuide, meetingBackOn
        /// ADR-074: Today with "Can't reach your Mac" open (with an INLOOP_MAC case).
        case reach
        /// ADR-081: a screenshot sent into the meeting through the App Intent; picture in picture.
        case meetingScreen, meetingPip
        /// The first seconds of a meeting: the plan is in, nothing on stage, Claude not heard yet.
        case meetingOpening
        /// ADR-089: a live screen share, its frames written to the App Group from the fixture's
        /// screenshot (the simulator can't run a broadcast), sent with a line.
        case meetingLive
    }

    /// Speech comes from the demo, not the microphone (fixtures, and the live demo video).
    var simulatedVoice: Bool { fixtures || show == .liveTour }

    /// A meeting screenshot: the shots wait for its stage before they're taken.
    var isMeetingState: Bool {
        switch show {
        case .meeting, .decision, .meetingChat, .meetingVoice, .meetingHearing, .meetingPoint, .meetingPill, .meetingBefore, .meetingGuide, .meetingBackOn,
             .meetingCut, .meetingCutChat, .meetingLong, .meetingScreen, .meetingPip, .meetingOpening, .meetingLive: true
        default: false
        }
    }

    static let tryDemo: Launch = {
        var l = Launch()
        l.fixtures = true
        l.demo = true
        return l
    }()

    static let current: Launch = {
        let env = ProcessInfo.processInfo.environment
        func value(_ key: String) -> String? {
            if let v = env[key], !v.isEmpty { return v }
            if let v = UserDefaults.standard.string(forKey: key), !v.isEmpty { return v }
            return nil
        }
        var l = Launch()
        l.pairLink = value("INLOOP_PAIR")
        l.fixtures = value("INLOOP_FIXTURES") == "1"
        let mac = value("INLOOP_MAC")
        l.macAsleep = ["asleep", "slept", "closed", "nolocal", "cellular", "nonet", "unknown"].contains(mac ?? "")
        l.note = value("INLOOP_NOTE")
        l.scrollToEnd = value("INLOOP_SCROLL") == "bottom"
        l.tips = value("INLOOP_TIPS")
        l.connect = value("INLOOP_CONNECT")
        l.firestoreEmulator = value("INLOOP_FIRESTORE_EMULATOR")
        l.authEmulator = value("INLOOP_AUTH_EMULATOR")
        l.landscape = value("INLOOP_ORIENT") == "landscape"
        l.snapshotLag = value("INLOOP_SNAPSHOT_LAG").flatMap(Double.init)
        l.startInDemo = value("INLOOP_DEMO") == "1"
        if l.fixtures {
            switch (mac, l.connect) {
            case (_, "asleep"?): l.reach = ReachFixture(network: .cellular, relayAnswered: true)
            case (_, "norelay"?): l.reach = ReachFixture(network: .wifi, relayAnswered: false)
            case ("asleep"?, _): l.reach = ReachFixture()
            case ("slept"?, _): l.reach = ReachFixture(macAway: .sleep)
            case ("closed"?, _): l.reach = ReachFixture(macAway: .quit)
            case ("nolocal"?, _): l.reach = ReachFixture(localNetworkDenied: true)
            case ("cellular"?, _): l.reach = ReachFixture(network: .cellular)
            case ("nonet"?, _): l.reach = ReachFixture(network: .none)
            case ("unknown"?, _): l.reach = ReachFixture(network: .unknown)
            default: break
            }
            switch value("INLOOP_PERMS") {
            case "not-asked": l.permissions = CallReadiness()
            case "mic-off": l.permissions = CallReadiness(microphone: .denied, speech: .allowed)
            case "both-off": l.permissions = CallReadiness(microphone: .denied, speech: .denied)
            case "speech-blocked": l.permissions = CallReadiness(microphone: .allowed, speech: .restricted)
            case "allowed": l.permissions = .allowed
            default: break
            }
        }
        if l.fixtures { l.awayLimit = value("INLOOP_AWAY_LIMIT").flatMap(Double.init) }
        if l.fixtures { l.relaunchedMeeting = value("INLOOP_RELAUNCHED") == "1" }
        if l.fixtures { l.job = value("INLOOP_JOB") }
        switch value("INLOOP_SHOW") ?? "today" {
        case let s where s.hasPrefix("loop:"): l.show = .loop(String(s.dropFirst(5)))
        case "meeting": l.show = .meeting
        case "decision": l.show = .decision
        case "after": l.show = .after
        case "pair": l.show = .pair
        case "live": l.show = .live
        case "tour": l.show = .tour
        case "scan": l.show = .scan
        case "approve": l.show = .approve
        case "settings": l.show = .settings
        case "livetour": l.show = .liveTour
        case "call": l.show = .call
        case "reach": l.show = .reach
        case "meeting-chat": l.show = .meetingChat
        case "meeting-cut": l.show = .meetingCut
        case "meeting-cut-chat": l.show = .meetingCutChat
        case "meeting-long": l.show = .meetingLong
        case "meeting-voice": l.show = .meetingVoice
        case "meeting-hearing": l.show = .meetingHearing
        case "meeting-point": l.show = .meetingPoint
        case "meeting-pill": l.show = .meetingPill
        case "meeting-before": l.show = .meetingBefore
        case "save-photo": l.show = .savePhoto
        case "save-link": l.show = .saveLink
        case "saved": l.show = .saved
        case "sharecard": l.show = .shareCard
        case "braindump": l.show = .brainDump
        case "braindump-text": l.show = .brainDumpText
        case "braindump-sorting": l.show = .brainDumpSorting
        case "braindump-review": l.show = .brainDumpReview
        case "prejoin": l.show = .preJoin
        case "ready": l.show = .ready
        case "meeting-guide": l.show = .meetingGuide
        case "meeting-backon": l.show = .meetingBackOn
        case "meeting-screen": l.show = .meetingScreen
        case "meeting-pip": l.show = .meetingPip
        case "meeting-opening": l.show = .meetingOpening
        case "meeting-live": l.show = .meetingLive
        default: l.show = .today
        }
        return l
    }()
}
