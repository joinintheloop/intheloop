import Foundation
import InLoopKit
import Network
import Observation
import OSLog
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

private let log = PhoneLogger(.app)
/// ADR-086: the connection, the meeting and the stage, for the phone's log the Mac keeps.
private let transportLog = PhoneLogger(.transport)
private let meetingLog = PhoneLogger(.meeting)
private let stageLog = PhoneLogger(.stage)

enum Route: Hashable { case loop(String) }

/// The app's one model, on the main actor. State changes only through `InLoopKit.reduce`; this
/// class runs the effects: talking to the Mac, the cache, the outbox, and the timers.
@MainActor @Observable
final class AppModel {
    private(set) var state = AppState()
    /// The outbox as last read, for the screens (the actor owns the real one).
    private(set) var outbox: [OutboxItem] = []
    /// Saves for moodboards (ADR-057), as last read. Their own outbox: a picture waiting for
    /// the Mac's Wi-Fi never holds up a note, and the notes' lists never show a save.
    var saveItems: [OutboxItem] = []
    /// Small pictures of recent saves, for Today's moodboard peek: the outbox drops a picture
    /// once the Mac has it. In memory for fixture runs and the demo, which store nothing.
    let previews: SavePreviews
    /// The Save sheet, when it's open.
    var saving: SaveRequest?
    /// ADR-069: the Outer Loop's brain dumps as the Mac last showed them, and the Brain dump
    /// sheet when it's open.
    let outer = OuterLoop()
    var brainDump: BrainDumpOpen?
    /// The "Saved" confirmation on screen.
    var savedToast: SavedToast?
    /// Where the Mac filed saves, by inbox id, as it announced them (ADR-056).
    var saveFilings: [String: SaveFiling] = [:]
    /// Whether this Mac takes saves (`moodboard` in its hello). Only its Wi-Fi hello says;
    /// Connect's is the phone's own, so nil (unknown) shows Save and lets the Mac answer.
    private(set) var macTakesSaves: Bool?
    /// The share extension has handed this app a save (ADR-066): Today's share-sheet card stays away.
    var sharedOnce = false
    /// Got it (or ×) on the share-sheet card.
    var shareCardDismissed = false
    /// The loops last handed to the share extension, so they're written only when they change.
    @ObservationIgnored var currentSharedLoops: SharedLoops?
    private(set) var pairing: Pairing?
    var path: [Route] = []
    var meetingOpen = false {
        didSet { if meetingOpen { joined = true } }
    }
    /// You're in the meeting on this phone (open, or minimized to the pill on Today).
    private(set) var joined = false {
        didSet { syncActivity() }
    }
    /// What's typed in each loop's Tell Claude box, kept while you move around.
    var drafts: [String: String] = [:]
    /// The question being answered early, in its sheet.
    var answering: InboxItem?
    /// The tour's finger: the control it is about to press, drawn pressed.
    var pressed: String?
    /// The After card's rating while it's on its way to the Mac (shown at once).
    var rating: Int?
    @ObservationIgnored private var rateSend: Task<Void, Never>?
    /// Moves every few seconds so "12 min ago" stays true without a timer per view.
    private(set) var tick = Date()

    /// Fixture runs live at the fixtures' moment, so "tomorrow" in a screenshot is tomorrow.
    let clockOffset: TimeInterval
    var now: Date { tick.addingTimeInterval(clockOffset) }
    func now(at date: Date) -> Date { date.addingTimeInterval(clockOffset) }

    let launch: Launch
    private(set) var transport: (any MacTransport)?
    private let cache: SnapshotCache?
    private let box: Outbox
    let saves: Outbox
    private let pairingStore: FileStore?
    private var listener: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var epoch = 0
    private var retryDelay: Double = 2
    private var draining = false
    private var outboxRetry: Task<Void, Never>?
    /// A quiet line on Today, for something that didn't happen (a meeting the Mac refused).
    var notice: String?
    private var active = true
    /// The app is in front (not behind another app, picture in picture showing the call).
    var inFront: Bool { active }

    // MARK: Connect (ADR-041, ADR-048)

    /// The Wi-Fi bridge and Connect behind one transport; nil in fixture runs.
    private var session: Session?
    private var cloud: CloudTransport?
    private let firebase: FirebaseProject?
    private let vaults: ConnectVaults
    /// Connect on this phone, as the relay last said; nil when it isn't set up.
    private(set) var connect: ConnectStatus?

    // MARK: Why the Mac can't be reached (ADR-074)

    /// This iPhone's own network, from NWPathMonitor (fixtures: INLOOP_MAC says).
    private(set) var network: Reach.Network = .unknown
    /// The last look for the Mac on the Wi-Fi found iOS saying no (Local Network off).
    private(set) var localNetworkDenied = false
    /// Connect was tried on the last connect: whether its relay answered at all.
    private(set) var relayAnswered: Bool?
    private let pathMonitor = NWPathMonitor()
    /// The last time the Mac was out of reach, until it answers: a retry's "Finding…" keeps it.
    private(set) var lastMiss: AppState.Connection?
    /// Joining Connect after scanning a code: shown as the "Approve on your Mac" sheet.
    var joining: Joining?
    private var joinTask: Task<Void, Never>?
    /// Asks for Settings: `RootTabs` switches to the You tab and sets it back.
    var settingsOpen = false
    var scannerOpen = false

    enum Joining: Equatable {
        case claiming
        case waiting(until: Date)
        case approved
        case failed(String)
    }

    /// What this iPhone calls itself, for the Mac's list and its Approve card (ADR-067): "iPhone"
    /// until the person sets a short nickname (`setNickname`). iOS no longer tells apps the
    /// device's own name.
    private(set) var nickname = DeviceNickname()
    /// The You tab's edits, kept for a sleeping Mac (SettingsEdits.swift).
    @ObservationIgnored private(set) lazy var edits = SettingsEdits(store: launch.fixtures ? nil : .appSupport("edits"))
    private var settingsStore: FileStore?
    var deviceName: String { nickname.name }

    /// The call's mic and Claude's voice on this phone.
    let audio: CallAudio
    /// What iOS says about the microphone and speech recognition, read on launch, on coming back
    /// to the app and after asking (ADR-070).
    private(set) var readiness = CallReadiness()
    /// A meeting waiting on the pre-meeting check (something isn't allowed yet).
    var preJoin: PreJoin?
    /// Join was picked in the check; the meeting starts when its sheet has gone.
    @ObservationIgnored private var joiningFromCheck: PreJoin?
    /// You › Ready for meetings, asked for from elsewhere (Today's hint): `RootTabs` switches to
    /// the You tab and the You tab opens it.
    var readyPageOpen = false
    /// The Mac's Wi-Fi hello says it makes Claude's voice for the phone (ADR-070).
    private(set) var macSpeaks = false

    struct PreJoin: Identifiable {
        let loop: LoopSummary
        /// A catch-up meeting on another Mac's work (ADR-091), not the loop's regular one.
        var catchUp = false
        var id: String { loop.name }
    }

    /// After "Join and type" with the mic off in Settings, later meetings go straight in (the
    /// meeting's own banner still says Claude can't hear you): the check mustn't nag.
    private static let typeOnlyKey = "inloop.call.joinTyping"
    /// A tap on the stage picture: where, and once the Mac answers, what's there. Goes with the
    /// next line you send.
    var pointing: Pointing?
    /// Which side of a before and after is showing.
    var stageSide = "after"
    /// The stage pictures fetched so far, by "key/part" (a few; the newest stay).
    private(set) var pictures: [String: UIImage] = [:]
    private var pictureOrder: [String] = []
    private var loadingPictures: Set<String> = []
    /// The Mac's caption and presence last seen, to follow their changes.
    private var lastCaption = ""
    /// How many of Claude's lines were marked cut off, so a new mark from the Mac reaches the caption.
    private var cutLines = 0
    private var lastPresence: Presence = .idle
    /// The last transcript line Claude's voice has been handed, and for which meeting.
    private var spokenThrough = -1
    private var spokenMeeting: Date?
    /// The meeting already checked for having been found after a relaunch (ADR-087).
    private var relaunchChecked: Date?
    /// When this process started, and the start time of a meeting it started itself: a meeting
    /// only comes back paused if it was under way before this launch (`CallAway`).
    private let launchedAt = Date()
    private var startedHereAt: Date?
    /// The bridge lines already handed to the voice (ADR-088).
    private var bridgeSeen = 0
    /// Fixture runs: the meeting state's own setup (a point, the pill) has happened.
    private var fixtureSetupDone = false
    /// Until then, transcript lines are a catch-up after connecting, not live.
    private var catchUpUntil = Date.distantPast
    /// The call as its sounds last saw it (ADR-075).
    private var cueMoment = CallCueMoment(onPhone: false, card: nil, decided: 0)
    /// You left: Claude's voice on this phone stops, even for its goodbye.
    private var hungUp = false {
        didSet { syncActivity() }
    }
    /// The meeting's Live Activity, on the Lock Screen and in the Dynamic Island (ADR-051).
    private let callActivity = CallActivity()
    /// ADR-081: the meeting in picture in picture, and the screenshots this phone sent into it
    /// (by id, drawn on its own stage), and the App Group's mark for the share sheet.
    let pip = CallPiP()
    /// Sharing the screen live (ADR-088): reads the broadcast's frames, picks what Claude sees.
    let liveScreen = LiveScreen()
    var screens: [String: UIImage] = [:]
    var screenOrder: [String] = []
    @ObservationIgnored var meetingMark: LiveMeetingMark?
    /// When the app last left the foreground, and what the Mac sent since: the log says whether
    /// a call kept the stream going while the phone was locked.
    private var backgroundedAt: Date?
    private var heardInBackground = 0
    /// ADR-086: the phone's log on its way to the Mac, this phone's id for the meeting it's in,
    /// and whether the Mac's Wi-Fi hello said it keeps phone logs.
    @ObservationIgnored private var logShipper: LogShipper?
    @ObservationIgnored private var logTicker: Task<Void, Never>?
    @ObservationIgnored private var logMeeting: String?
    @ObservationIgnored private var macKeepsLogs = false
    /// ADR-095: the Mac's Wi-Fi hello lists `jobs` (background questions in a meeting).
    @ObservationIgnored private var macListsJobs = false
    /// What this phone has acknowledged and reported heard of the meeting's jobs.
    @ObservationIgnored private var jobReceipts = JobReceipts()
    /// The job whose Tell me or Cancel is on its way to the Mac (its buttons wait).
    private(set) var jobBusy: String?
    /// The floor this phone last told the Mac (`meeting:floor`), so each change goes once.
    @ObservationIgnored private var floorSent: String?

    struct Pointing: Equatable {
        var key: String
        var part: String
        /// Where you tapped, in the picture's CSS pixels.
        var x: Double
        var y: Double
        /// What the Mac found there: its box, its words, and the anchor `meeting:say` takes.
        var box: Box?
        var text: String?
        var anchor: String?
        var problem: String?
    }

    init(launch: Launch = .current) {
        self.launch = launch
        previews = SavePreviews(persist: !launch.fixtures)
        if let p = launch.permissions { CallPermissions.pretend = p }
        audio = CallAudio(simulated: launch.simulatedVoice)
        readiness = CallPermissions.current()
        if launch.fixtures {
            let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil) ?? URL(fileURLWithPath: "/")
            let anchor = (try? Data(contentsOf: dir.appending(path: "hello.json")))
                .flatMap { try? Wire.decoder.decode(PhoneEnvelope.self, from: $0) }?.date ?? Date()
            clockOffset = anchor.timeIntervalSinceNow
            cache = nil
            box = Outbox(store: nil)
            saves = Outbox(store: nil)
            pairingStore = nil
            firebase = nil
            vaults = .memory()
            if launch.show != .pair, launch.show != .scan {
                pairing = Pairing(mac: "Jack's Mac mini", id: "fixtures")
                transport = FixtureTransport(directory: dir, options: Self.fixtureOptions(launch))
            }
        } else {
            clockOffset = 0
            // ADR-086: the log's own files, before anything logs.
            PhoneLog.shared.store = LogStore.appSupport()
            cache = SnapshotCache()
            box = Outbox()
            saves = Outbox(store: .appSupport("saves"))
            pairingStore = .appSupport("pairing")
            let settings = FileStore.appSupport("settings")
            settingsStore = settings
            nickname = DeviceNickname.load(from: settings)
            firebase = Self.firebaseProject(launch)
            vaults = .device()
            Self.migrateProofOfConcept(into: pairingStore!)
            if let p = pairingStore?.read(Pairing.self, from: "mac"), let secret = Keychain.load(account: p.id) {
                pairing = p
                if let firebase, let c = CloudTransport(project: firebase, vaults: vaults) {
                    cloud = c
                }
                makeSession(p, secret)
            } else {
                vaults.wipe()
            }
        }
        if let pairing { state.macName = pairing.mac }
        logShipper = LogShipper(store: PhoneLog.shared.store, app: "\(AppVersion.short) (\(AppVersion.build))")
        log.info("launched \(AppVersion.short) (\(AppVersion.build)), fixtures: \(launch.fixtures), paired: \(pairing != nil)")
        watchNetwork()
        // A picture that waits a day without the Mac's Wi-Fi goes through Connect, smaller (ADR-057).
        Task { [saves] in await saves.relayHeldPictures { data, max in SaveImage.jpeg(from: data, maxBytes: max) } }
        audio.onSend = { [weak self] text in Task { await self?.say(text) } }
        // ADR-088: the first words of a line keep the frame on screen then.
        audio.onHeardStart = { [weak self] in self?.liveScreen.speechStarted() }
        liveScreen.model = self
        audio.onCut = { [weak self] text, said, unsaid in self?.cutHere(text, said: said, unsaid: unsaid) }
        audio.onChange = { [weak self] in self?.audioChanged() }
        // ADR-095: a background answer's line said to the end, and who has the floor.
        audio.onDelivered = { [weak self] text in self?.lineDelivered(text) }
        audio.onFloor = { [weak self] hearing in self?.floorChanged(hearing) }
        audio.onVoiceSwitched = { [weak self] in self?.dispatch(.noted(MeetingVoice.switchNote)) }
        audio.sayAs = { [weak self] in self?.state.says ?? self?.state.settings?.value.voice.says ?? [] }
        audio.hears = { [weak self] in self?.state.hears ?? [] }
        audio.names = { [weak self] in self.map { Array($0.state.names.values) } ?? [] }
        // Closing the picture-in-picture window from another app is leaving the meeting (ADR-081).
        pip.onClosedAway = { [weak self] in self?.pauseForAway(locked: false) }
        // ADR-081: the App Intent finds this model; the share sheet rings it.
        if !launch.demo {
            ScreenRelay.model = self
            listenForSharedScreens()
        }
    }

    private static func fixtureOptions(_ l: Launch) -> FixtureTransport.Options {
        var o = FixtureTransport.Options(offline: l.macAsleep || l.connect == "asleep" || l.connect == "norelay", latency: .milliseconds(700))
        switch l.show {
        case .meeting, .live, .meetingChat, .meetingVoice, .meetingHearing, .meetingPoint, .meetingPill, .meetingGuide, .meetingBackOn,
             .meetingCut, .meetingCutChat, .meetingLong, .meetingScreen, .meetingPip, .meetingLive:
            o.replay = .jump(to: "hours")
        case .meetingBefore: o.replay = .jump(to: "before")
        case .meetingOpening: o.replay = .jump(to: "opening")
        case .decision: o.replay = .jump(to: "decision")
        case .after: o.replay = .jump(to: "built")
        default: o.replay = .onStart
        }
        // The brain dump's screenshots: one that stays sorting, one that's sorted quickly.
        if l.show == .brainDumpSorting { o.outerSort = .seconds(3600) }
        if l.show == .brainDumpReview { o.outerSort = .milliseconds(1500) }
        if let lag = l.snapshotLag { o.snapshotLag = .seconds(lag) }
        return o
    }

    var isPaired: Bool { pairing != nil }
    /// Your initial for the chip on the call: from "Jack's Mac mini", else "You".
    var initial: String {
        if let r = macName.range(of: "'s ") ?? macName.range(of: "\u{2019}s "), let f = macName[..<r.lowerBound].first {
            return String(f).uppercased()
        }
        return "Y"
    }
    var macName: String { state.macName ?? pairing?.mac ?? "your Mac" }
    var online: Bool { state.connection.isOnline }
    /// The Mac answers, or Connect has what it last shared (asleep): Today can be read, notes go.
    var reachable: Bool { online || state.connection.relayOnly }

    /// The real project from the bundled GoogleService-Info.plist, or the emulators when
    /// INLOOP_FIRESTORE_EMULATOR and INLOOP_AUTH_EMULATOR say where (tests, screenshots).
    private static func firebaseProject(_ l: Launch) -> FirebaseProject? {
        if let fs = l.firestoreEmulator, let auth = l.authEmulator {
            return .emulators(firestore: fs, auth: auth)
        }
        return Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist").flatMap(FirebaseProject.init(plist:))
    }

    private func makeSession(_ p: Pairing, _ secret: String) {
        let s = Session(lan: LANTransport(pairing: p, secret: secret, deviceName: deviceName), cloud: cloud)
        session = s
        transport = s
    }

    // MARK: Start, connect, listen

    func start() async {
        startTicker()
        startLogTicker()
        callActivity.endLeftovers()
        for entry in cache?.loadAll() ?? [] { dispatch(.restored(entry)) }
        if let c = cloud, await c.isWaiting { resumeJoin(c) }
        outbox = await box.items
        saveItems = await saves.items
        loadShareCardFlags()
        await pickUpShared()
        if launch.fixtures { await prepareFixtureRun() }
        if transport == nil, let link = launch.pairLink {
            if let problem = await pair(with: link) { log.error("pairing from INLOOP_PAIR: \(problem)") }
            return
        }
        await connect()
        await afterFixtureConnect()
    }

    func connect() async {
        guard let transport else { return }
        retry?.cancel()
        epoch += 1
        let mine = epoch
        dispatch(.connecting)
        do {
            let hello = try await transport.hello()
            guard mine == epoch else { return }
            retryDelay = 2
            let route: AppState.Route = await session?.route ?? fixtureRoute
            // A screenshot's meeting arrives as one long backlog, slowly on a busy Mac.
            catchUpUntil = Date().addingTimeInterval(launch.fixtures && launch.isMeetingState ? 8 : 1.5)
            if route == .lan { macTakesSaves = hello.capabilities.contains("moodboard") }
            macKeepsLogs = hello.capabilities.contains("logs")
            macListsJobs = hello.capabilities.contains("jobs")
            transportLog.info("connected: \(route == .lan ? "Wi-Fi" : "Connect"), protocol \(hello.protocol), Mac keeps phone logs: \(macKeepsLogs || state.capabilities?.contains("logs") == true)")
            useMacVoice(route == .lan && hello.capabilities.contains("phone-voice"))
            localNetworkDenied = false
            relayAnswered = nil
            dispatch(.connected(hello, at: now, route: route))
            listen(mine, transport)
            await sayHello()
            // Back mid-meeting: the job chip comes back as it is now, not as it was (ADR-095).
            if let m = state.meeting, !m.ended { await refetchJobs(why: "reconnect") }
            await drainOutbox(force: true)
            if case let .loop(name)? = path.last { await refreshLoop(name) }
        } catch {
            guard mine == epoch else { return }
            if let session {
                localNetworkDenied = await session.localNetworkDenied()
                relayAnswered = await session.relayAnswered
            }
            if launch.fixtures, launch.connect == "asleep" {
                // A fixture Mac "asleep" behind Connect: the relay says since when.
                lost(TransportError.asleep(since: now.addingTimeInterval(-47 * 60)))
                return
            }
            lost(error)
            if state.connection.relayOnly {
                // Asleep, through Connect: what it last shared, and notes into its mailbox.
                await refreshHome()
                if case let .loop(name)? = path.last { await refreshLoop(name) }
                await drainOutbox(force: true)
            }
        }
        await refreshConnect()
    }

    /// NWPathMonitor: the phone's own way online. Back online while the Mac was out of reach,
    /// it looks again at once rather than at the next retry.
    private func watchNetwork() {
        guard !launch.fixtures else { return }
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let kind: Reach.Network = if path.status != .satisfied { .none }
                else if path.usesInterfaceType(.wifi) { .wifi }
                else if path.usesInterfaceType(.wiredEthernet) { .wired }
                else if path.usesInterfaceType(.cellular) { .cellular }
                else { .other }
            Task { @MainActor [weak self] in
                guard let self, kind != self.network else { return }
                let was = self.network
                self.network = kind
                if was != .unknown, kind != .none, self.isPaired, self.active, case .offline = self.state.connection {
                    self.retryDelay = 2
                    await self.connect()
                }
            }
        }
        pathMonitor.start(queue: .global(qos: .utility))
    }

    private var fixtureRoute: AppState.Route { launch.connect == "away" ? .cloud : .lan }

    private func listen(_ mine: Int, _ transport: any MacTransport) {
        listener?.cancel()
        listener = Task { [weak self] in
            var failure: Error = TransportError.unreachable("The Mac stopped answering.")
            do {
                for try await env in transport.events() {
                    guard let self, mine == self.epoch else { return }
                    if !self.active {
                        self.heardInBackground += 1
                        log.info("in the background: \(self.heardInBackground) from the Mac so far")
                    }
                    // A job's chip times itself from when it arrived (a failed one shows for a
                    // few seconds): the clock to the second, not the last tick (ADR-095).
                    if env.events?.events.contains(where: { if case .job = $0.kind { return true }; return false }) == true {
                        self.tick = Date()
                    }
                    self.dispatch(.received(env, at: self.now))
                    self.noteFilings(env)
                    // The Mac pushes Today (and loops) on the stream when they change.
                    if env.snapshot != nil { try? self.cache?.save(env, receivedAt: self.now) }
                }
            } catch {
                failure = error
            }
            guard let self, mine == self.epoch, !Task.isCancelled else { return }
            self.lost(failure)
        }
    }

    private func lost(_ error: Error) {
        let e = error as? TransportError ?? .unreachable(error.localizedDescription)
        transportLog.warn("lost the Mac: \(String(describing: e))\(inCallOnPhone ? " (in a call)" : "")")
        if e == .betterRoute {
            // Back on the Mac's Wi-Fi while on Connect: switch over without a gap on screen.
            retryDelay = 2
            Task { await connect() }
            return
        }
        dispatch(.disconnected(e, at: now))
        if case .asleep = e { retryDelay = max(retryDelay, 30) }
        if e != .unpaired { scheduleRetry() }
    }

    private func scheduleRetry() {
        retry?.cancel()
        // In a call the phone keeps finding the Mac from the background too (ADR-051).
        // A meeting paused because you left (ADR-083) waits in the background like anything else.
        guard active || (inCallOnPhone && audio.voice.paused != .away) else { return }
        let delay = retryDelay
        retryDelay = min(retryDelay * 2, state.connection.relayOnly ? 60 : 30)
        transportLog.info("reconnecting in \(Int(delay)) s")
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            // `connect()` cancels `retry` first; this task is `retry`, so let go of it, or the
            // retry cancels itself and every request in it fails at once (URLError -999).
            self?.retry = nil
            await self?.connect()
        }
    }

    /// Back from the background: the Mac may have slept, or the Wi-Fi changed.
    ///
    /// A meeting on this phone is a call: its audio line keeps the app running when the screen
    /// locks or another app comes up (UIBackgroundModes `audio`, ADR-051), so the stream and the
    /// retries carry on. Anything else stops here, and iOS suspends the app in a few seconds.
    func sceneActive(_ isActive: Bool) {
        if isActive != active { log.info(isActive ? "app in front" : "app left the foreground\(inCallOnPhone ? " in a call" : "")") }
        active = isActive
        // Leaving: what's logged so far goes to the Mac now, while iOS still runs the app.
        if !isActive { shipLogsInBackground() }
        // Back from Settings with the microphone turned on: the mic works again (and a call that
        // tried to talk is unmuted, and says so).
        if isActive { audio.checkPermission(); refreshReadiness() }
        // iOS doesn't always say an interruption ended: back in front, Resume is offered.
        if isActive { audio.foregrounded() }
        // Back to a meeting paused when you left: Resume is offered, or it's been too long (ADR-083).
        if isActive { cameBackToAwayMeeting() }
        if isActive, let since = backgroundedAt {
            log.info("back after \(Int(Date().timeIntervalSince(since))) s away; \(self.heardInBackground) from the Mac meanwhile; in a call: \(self.inCallOnPhone)")
            backgroundedAt = nil
        }
        if !isActive, backgroundedAt == nil {
            backgroundedAt = Date()
            heardInBackground = 0
        }
        // Saves made in the share sheet while the app was away go now (ADR-057), and a
        // screenshot shared into the meeting (ADR-081).
        if isActive { Task { await pickUpShared(); await pickUpScreens() } }
        // ADR-081: leaving mid-call keeps the meeting in picture in picture, or pauses it
        // (`CallLeave.onLeaveApp`; `pip.onLeave` says which).
        if !isActive { pip.leftApp() }
        // Only when it had lost the Mac: a launch also "becomes active", mid-connect.
        if isActive, isPaired, case .offline = state.connection { retryDelay = 2; Task { await connect() } }
        if !isActive, !inCallOnPhone { retry?.cancel() }
    }

    // MARK: The phone's log, to the Mac (ADR-086)

    /// The Mac keeps this phone's log: its Wi-Fi hello says so, or (through Connect) Today does.
    private var macTakesLogs: Bool {
        macKeepsLogs || state.capabilities?.contains("logs") == true
    }

    /// Every few seconds: new lines go to the Mac when one is connected (`LogShipper` throttles:
    /// 5 s on the Wi-Fi, a minute through Connect). Fixture runs keep their log to themselves.
    private func startLogTicker() {
        guard !launch.fixtures else { return }
        logTicker?.cancel()
        logTicker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                await self?.shipLogs()
            }
        }
    }

    /// Sends the log's new lines if a batch is due (or `force`: a meeting ended, the app leaves).
    func shipLogs(force: Bool = false) async {
        guard let transport, let logShipper, online, macTakesLogs else { return }
        let route: AppState.Route? = await session?.route ?? (launch.fixtures ? fixtureRoute : nil)
        let detailed = PhoneLog.shared.detailed
        await logShipper.ship(route: route, detailed: detailed, force: force) { env in
            try await transport.call(env)
        }
    }

    /// The app is leaving the foreground: the log goes now, with a moment from iOS to send it.
    private func shipLogsInBackground() {
        PhoneLog.shared.store.flush()
        #if canImport(UIKit)
        let task = BackgroundTask.begin("phone-log")
        #endif
        Task {
            await shipLogs(force: true)
            #if canImport(UIKit)
            task.end()
            #endif
        }
    }

    /// The meeting this phone is in, for every log line: from joining until it ends or you leave.
    private func syncLogMeeting() {
        let m = state.meeting
        let inIt = joined && m != nil && m?.ended == false
        if inIt, logMeeting == nil, let m {
            let id = PhoneLog.newMeetingId()
            logMeeting = id
            PhoneLog.shared.inMeeting(loop: m.project, id: id)
            meetingLog.info("joined \(m.project ?? "a meeting") (\(m.fromPhone ? "voiced on this phone" : "voiced on the Mac")), started \(m.startedAt.map { ISO8601DateFormatter().string(from: $0) } ?? "now")")
            // Joined part way through: jobs started before this phone was in it (ADR-095).
            if !m.transcript.isEmpty { Task { await refetchJobs(why: "joining mid-meeting") } }
        } else if !inIt, logMeeting != nil {
            meetingLog.info("meeting over on this phone (\(m?.ended == true ? "ended" : "left"))")
            PhoneLog.shared.inMeeting(loop: nil, id: nil)
            logMeeting = nil
            Task { await shipLogs(force: true) }
        }
    }

    /// Stage updates as they arrive (ADR-084): which kind, and its picture's parts.
    private func logStage(_ env: PhoneEnvelope) {
        guard let batch = env.events else { return }
        for e in batch.events {
            switch e.kind {
            case let .stage(_, segment):
                let kind = e.raw["item"]?["kind"]?.string ?? "?"
                stageLog.info("stage update received: \(kind)\(segment.map { " in \($0)" } ?? "") (batch \(batch.seq))")
            case let .stageImage(img):
                stageLog.info("stage picture announced: \(img.key), \(img.parts.count) part(s)")
            case let .meetingEnded(id):
                meetingLog.info("Mac says the meeting ended\(id.map { " (\($0))" } ?? "")")
            case let .error(m):
                meetingLog.warn("Mac error event: \(m.count) chars")
            case let .hears(words):
                // B23: how many of the loop's words the recognizer listens for (never the words).
                meetingLog.info("recognizer words: \(words.count)")
            case let .names(list):
                // ADR-143: how many names came as IPA (never the names).
                meetingLog.info("names from the Mac's voice: \(list.count)")
            default:
                break
            }
        }
    }

    // MARK: Leaving the app mid-meeting (ADR-083)

    /// When iOS last said the phone is locking (its data going unavailable): a lock, not a trip
    /// to the home screen. Only counts with `CallAway.lockPauses` off.
    @ObservationIgnored private var lockedAt: Date?
    @ObservationIgnored private var lockObserver: NSObjectProtocol?

    /// The app went to the background (the home screen, another app, or a lock) during a meeting
    /// on this phone: the meeting pauses, Claude stops mid-sentence, and the Mac is told.
    func sceneBackgrounded() {
        #if canImport(UIKit)
        if lockObserver == nil {
            lockObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main
            ) { [weak self] _ in MainActor.assumeIsolated { self?.lockedAt = Date() } }
        }
        #endif
        let locked = lockedAt.map { Date().timeIntervalSince($0) < 3 } ?? false
        // ADR-081 decides leaving the app: picture in picture carries the meeting on when it's on
        // and iOS can show it; otherwise it pauses. A lock isn't leaving: picture in picture never
        // shows over the Lock Screen, so it follows `CallAway.lockPauses`.
        if !locked, CallLeave.onLeaveApp(pipEnabled: CallLeave.enabled(), pipPossible: pip.possible) == .pip { return }
        pauseForAway(locked: locked)
    }

    /// Pauses a meeting on this phone because the person left it (ADR-083): the app went to the
    /// background, or its picture-in-picture window was closed from another app.
    private func pauseForAway(locked: Bool) {
        guard inCallOnPhone, let m = state.meeting, !m.isWrappingUp, audio.voice.paused != .away else { return }
        guard CallAway.pausesOnLeaving(locked: locked) else { return }
        meetingLog.info("meeting paused: you left the app\(locked ? " (locked)" : "")")
        audio.leftApp()
        retry?.cancel()
        syncActivity()
        tellMacAway(true)
    }

    /// Back in the app with the meeting paused: it waits for Resume, or after ten minutes it's
    /// over, as if you'd pressed Leave (the Mac ends it by itself too, in case this never runs).
    private func cameBackToAwayMeeting() {
        guard audio.voice.paused == .away, let since = audio.voice.awaySince else { return }
        guard let m = state.meeting, !m.ended else { return }
        meetingOpen = true
        if CallAway.onReturn(awaySince: since, now: Date(), limit: launch.awayLimit ?? CallAway.limit) == .end {
            log.info("meeting ended: away \(Int(Date().timeIntervalSince(since))) s")
            Task { await leave() }
        }
    }

    /// Resume, after leaving the app: the mic and Claude's voice come back, and the Mac carries on.
    func resumeAfterAway() {
        guard audio.voice.paused == .away else { return }
        meetingLog.info("resumed after leaving the app")
        audio.resume()
        syncActivity()
        tellMacAway(false)
    }

    /// `meeting:away` to the Mac, quietly: a Mac too old to know it just goes on as before. The
    /// app may be on its way to being suspended, so iOS is asked for a moment to send it.
    private func tellMacAway(_ away: Bool) {
        guard let transport else { return }
        let env = PhoneEnvelope.call(PhoneMethod.meetingAway, [.bool(away)])
        #if canImport(UIKit)
        let task = BackgroundTask.begin("meeting-away")
        #endif
        Task {
            let outcome = await LiveCall.send(env, via: transport)
            if case let .answered(r) = outcome, !r.ok { log.info("meeting:away: \(r.error?.message ?? "refused")") }
            #if canImport(UIKit)
            task.end()
            #endif
        }
    }

    /// In a meeting on this phone, as a call: from joining until you leave or it ends.
    var inCallOnPhone: Bool {
        guard joined, !hungUp, let m = state.meeting else { return false }
        return m.fromPhone && !m.ended
    }

    /// The call's audio changed (or the meeting did).
    private func audioChanged() {
        // The call's sounds (ADR-075): joining, leaving, a card, a decision. Before the audio is
        // handed back below, so the leaving sound is playing when it is (and keeps it a moment).
        let moment = CallCueMoment(onPhone: audio.voice.phoneSpeaks, meeting: state.meeting)
        if moment != cueMoment {
            let was = cueMoment
            cueMoment = moment
            if let cue = callCue(from: was, to: moment, live: Date() >= catchUpUntil) { audio.playCue(cue) }
        }
        // Ended, and Claude's goodbye is said: the line closes and the audio goes back to other apps.
        if let m = state.meeting, m.ended, audio.voice.phoneSpeaks, !audio.voice.speaking {
            audio.send(.meetingOnPhone(false))
            audio.deactivate()
        }
        syncActivity()
    }

    /// The pill outside the app follows the call.
    private func syncActivity() {
        guard inCallOnPhone, let m = state.meeting else { return callActivity.end() }
        // Fixture runs live at the fixtures' moment; the pill's clock is the phone's.
        let since = (m.startedAt ?? now).addingTimeInterval(-clockOffset)
        callActivity.show(CallPill(meeting: m, voice: audio.voice), title: m.title ?? "Meeting", since: since,
                          staleDate: audio.voice.awaySince?.addingTimeInterval(CallAway.limit))
    }

    private func startTicker() {
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                self?.tick = Date()
            }
        }
    }

    func dispatch(_ action: Action) {
        let wasAway = state.macAway
        if case let .received(env, _) = action { logStage(env); liveScreenEvents(env); jobEvents(env) }
        let effects = reduce(&state, action)
        syncLogMeeting()
        // ADR-074: the Mac said it's going (to sleep, or quitting). A sleeping Mac needn't close
        // the stream, so don't wait for it to fail: out of reach now, and look again as usual.
        if wasAway == nil, state.macAway != nil, state.connection.isOnline {
            listener?.cancel()
            epoch += 1
            lost(TransportError.unreachable("Your Mac said it was going."))
        }
        switch state.connection {
        case .offline: lastMiss = state.connection
        case .online, .unpaired: lastMiss = nil
        case .connecting: break
        }
        shareLoops()
        rememberSaveBoards()
        syncScreenShare()
        for effect in effects {
            switch effect {
            case .refreshHome: Task { await refreshHome() }
            case let .refreshLoop(name): Task { await refreshLoop(name) }
            case let .refresh(request): Task { await refresh(request) }
            }
        }
        syncAudio()
        audioChanged()
    }

    /// Hands Claude's new replies to the phone's voice (when the meeting runs here), and closes
    /// the mic as the meeting wraps up.
    private func syncAudio() {
        guard let m = state.meeting else {
            // The meeting is gone (unpaired, closed, dropped): nothing may keep listening or
            // talking (Codex review).
            // That includes a muted line held open for the call (a refused Meet now).
            // Dictating into a box (New loop) isn't a meeting: it stops itself.
            if audio.dictation == nil, audio.voice.listening || audio.voice.speaking || audio.voice.holding || audio.voice.lineOpen || audio.voice.phoneSpeaks {
                audio.send(.ended)
                audio.deactivate()
            }
            return
        }
        if spokenMeeting != m.startedAt {
            spokenMeeting = m.startedAt
            hungUp = false
            spokenThrough = (m.transcript.last?.id ?? -1)
            bridgeSeen = m.bridgeSeq
            jobReceipts.reset()
            if m.fromPhone, !m.isWrappingUp { audio.checkPermission(); audio.prewarm() }
        }
        let onPhone = m.fromPhone && !m.ended && !hungUp
        if audio.voice.phoneSpeaks != onPhone, !m.ended {
            // A meeting on this phone this app didn't join: it was opened again (relaunched, an
            // update installed) mid-meeting. It comes back paused, as if you'd left it: nothing
            // starts the mic or the audio until you're in front of it and press Resume (ADR-087).
            // Once per meeting: after Resume (or a reconnect) it's an ordinary call again.
            let underWay = CallAway.pausesAfterRelaunch(
                joinedHere: joined,
                startedHere: m.startedAt != nil && m.startedAt == startedHereAt,
                startedAt: m.startedAt,
                launchedAt: now(at: launchedAt),
                saidBefore: !m.transcript.isEmpty
            )
            let relaunched = (launch.fixtures ? launch.relaunchedMeeting : underWay) && relaunchChecked != m.startedAt
            relaunchChecked = m.startedAt
            if onPhone, relaunched {
                meetingLog.info("meeting on this phone found after a relaunch: paused until Resume")
                audio.send(.rejoinedAfterRelaunch(at: Date()))
                tellMacAway(true)
            } else {
                audio.send(.meetingOnPhone(onPhone))
            }
        }
        let fresh = m.transcript.filter { $0.id > spokenThrough }
        spokenThrough = max(spokenThrough, fresh.last?.id ?? spokenThrough)
        // A meeting voiced by the Mac: its captions are the Mac's, in order with yours. Before
        // the catch-up return, so a caption that changed while connecting isn't missed (Codex review).
        if !audio.voice.phoneSpeaks, m.caption != lastCaption {
            lastCaption = m.caption
            audio.send(.captioned(m.caption))
        }
        // The Mac cut Claude off (ADR-079): the caption says "you cut in" too.
        let cuts = m.transcript.reduce(0) { $0 + ($1.cut == nil ? 0 : 1) }
        if cuts > cutLines, !audio.voice.phoneSpeaks { audio.send(.cutOnMac) }
        cutLines = cuts
        // Thinking ended without words here (an answer on stage, a note): not "Thinking…" forever.
        if lastPresence == .thinking, m.presence == .listening || m.presence == .idle, audio.voice.waitingForClaude, !audio.voice.speaking {
            audio.send(.claudeIdle)
        }
        lastPresence = m.presence
        // What arrives in the moments after (re)connecting is a backlog: it's in the chat, not
        // read out. Live batches are read in full, every reply in order (Codex review).
        if Date() < catchUpUntil {
            // Not read out, but the captions show Claude's last words (Codex review).
            if let last = fresh.last(where: { $0.who == .claude && !$0.aside }) { audio.send(.caughtUp(last.text)) }
            bridgeSeen = m.bridgeSeq
            return
        }
        // A background answer's detail is for the chat: never said (ADR-095).
        for r in fresh where r.who == .claude && !r.aside { audio.send(.hostSaid(r.text)) }
        // The Mac's bridge line (ADR-088), once each; CallVoice says it only while Claude writes.
        if m.bridgeSeq > bridgeSeen {
            bridgeSeen = m.bridgeSeq
            if fresh.allSatisfy({ $0.who != .claude || $0.aside }), let line = m.bridge { audio.send(.bridgeSaid(line)) }
        }
        if m.isWrappingUp, audio.voice.listening || audio.voice.holding || audio.voice.guide { audio.send(.wrapUp) }
    }

    func refreshHome() async {
        guard let transport, reachable else { return }
        do {
            let env = try await transport.snapshot(.home)
            dispatch(.received(env, at: now))
            try? cache?.save(env, receivedAt: now)
        } catch let e as TransportError {
            // A snapshot the phone can't read keeps the last good one; anything else is the Mac gone.
            if case .badResponse = e { return }
            lost(e)
        } catch {}
    }

    func refreshLoop(_ name: String) async {
        guard let transport, reachable else { return }
        if let env = try? await transport.snapshot(.loop(name)) {
            dispatch(.received(env, at: now))
            try? cache?.save(env, receivedAt: now)
        } else if state.made[name] != nil, online {
            // Just made here: through Connect its document isn't written until Today's next one
            // lists it (up to a minute). Ask the Mac for it now; a new loop's detail is small.
            if case let .success(detail) = await ask(PhoneMethod.loop, [.string(name)], as: LoopSnapshot.self),
               detail.loop.name == name {
                let env = PhoneEnvelope(from: .mac, body: .snapshot(Snapshot(loop: detail, rev: 0)))
                dispatch(.received(env, at: now))
                // Kept like any snapshot, so it's there if the app opens again with the Mac away (Codex).
                try? cache?.save(env, receivedAt: now)
            }
        }
    }

    /// The Mac made a loop this phone asked for: it shows at once, from the Mac's answer, until
    /// Today's snapshot lists it, then both are read again.
    func loopMade(_ loop: LoopSummary) async {
        dispatch(.loopMade(loop, at: now))
        await refreshHome()
        await refreshLoop(loop.name)
    }

    // MARK: ADR-067: the phone does everything the Mac does (screens build on these)

    /// Reads a snapshot again (the moodboards, a board, the catalog, settings, or Today and a
    /// loop) and keeps it for when the Mac is asleep.
    func refresh(_ request: SnapshotRequest) async {
        guard let transport, reachable else { return }
        if let env = try? await transport.snapshot(request) {
            dispatch(.received(env, at: now))
            try? cache?.save(env, receivedAt: now)
        }
    }

    /// One of the Mac's methods from a screen: the Mac's answer, or why there isn't one. Through
    /// Connect a read answers with a `SnapshotPointer`; refresh that snapshot after.
    /// `id`: the command's id, to ask again for the same command (the Mac applies an id once and
    /// answers a repeat with the first answer); a new one when left out.
    func ask(_ method: String, _ args: [JSONValue] = [], id: String? = nil) async -> Result<JSONValue?, ParityError> {
        guard let transport else { return .failure(.notDelivered("Not paired.")) }
        // A slow one (the Mac fetches, or Claude works) outlasts a request's timeout: the same
        // envelope goes again for about two minutes, and the Mac's retry waits for the first.
        let env = id.map { PhoneEnvelope.call(method, args, id: $0) } ?? PhoneEnvelope.call(method, args)
        let patience = Date().addingTimeInterval(PhoneMethod.slow.contains(method) ? 120 : 0)
        while true {
            switch await LiveCall.send(env, via: transport) {
            case let .answered(r) where r.ok: return .success(r.result)
            case let .answered(r): return .failure(.refused(r.error?.message ?? "Your Mac couldn't do that."))
            case let .notDelivered(m):
                guard Date() < patience, online, !Task.isCancelled else { return .failure(.notDelivered(m)) }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    /// `ask`, decoded.
    func ask<T: Decodable>(_ method: String, _ args: [JSONValue] = [], id: String? = nil, as: T.Type) async -> Result<T, ParityError> {
        switch await ask(method, args, id: id) {
        case let .success(v?):
            guard let t = try? v.decode(T.self) else { return .failure(.refused("Your Mac's answer didn't read.")) }
            return .success(t)
        case .success(nil): return .failure(.refused("Your Mac's answer didn't read."))
        case let .failure(e): return .failure(e)
        }
    }

    enum ParityError: Error, Equatable {
        /// The Mac said no, in its words.
        case refused(String)
        /// It didn't reach the Mac (asleep, gone): for a queueable write, the outbox keeps it.
        case notDelivered(String)
    }

    /// The snapshots on screen besides Today, so Connect reads them again when the Mac
    /// republishes them (on the Wi-Fi the stream sends them anyway).
    func watch(_ requests: Set<SnapshotRequest>) {
        Task { [cloud] in await cloud?.watch(requests) }
    }

    /// A new nickname for this iPhone: kept here, and told to the Mac now if it's there (it hears
    /// it again on every connect).
    func setNickname(_ raw: String) async {
        nickname = nickname.renamed(raw)
        if let settingsStore { try? nickname.save(to: settingsStore) }
        await sayHello()
    }

    /// Tells the Mac what this phone calls itself (`phone:hello`); its answer is the name there.
    private func sayHello() async {
        guard let transport, let intro = try? JSONValue.from(nickname.intro()) else { return }
        // An older Mac doesn't know the method; it keeps the name from pairing.
        if case let .answered(r) = await LiveCall.send(.call(PhoneMethod.hello, [intro]), via: transport),
           r.ok, let w = try? r.result?.decode(PhoneWelcome.self) {
            dispatch(.welcomed(w))
        }
    }

    /// Pull to refresh: everything again.
    func refreshAll() async {
        if !online { await connect(); return }
        await refreshHome()
        if case let .loop(name)? = path.last { await refreshLoop(name) }
    }

    // MARK: Between meetings: feedback and early answers, through the outbox

    /// `anchor`: where on the work it's about (`work:point`, or a rough one), from the viewer.
    func sendNote(_ text: String, to project: String, anchor: String? = nil) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        if anchor == nil { drafts[project] = "" }
        let args: [JSONValue] = [.string(project), .string(t)] + (anchor.map { [.string($0)] } ?? [])
        _ = try? await box.enqueue(.call(PhoneMethod.workNote, args, at: now), at: now)
        outbox = await box.items
        await drainOutbox()
    }

    func answer(_ question: InboxItem, with text: String) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        _ = try? await box.enqueue(.call(PhoneMethod.answerQuestion, [.string(question.project), .string(question.id), .string(t)], at: now), at: now)
        outbox = await box.items
        await drainOutbox()
    }

    func discard(_ item: OutboxItem) async {
        await box.remove(item.id)
        outbox = await box.items
    }

    /// Sends what's due, one drain at a time. `force` skips the backoff (a fresh connection);
    /// otherwise anything left waits for the outbox's own next-attempt time.
    func drainOutbox(force: Bool = false) async {
        await drainEdits(force: force)
        guard !draining, let transport, reachable else { return }
        let notes = !(await box.pending.isEmpty), keeps = !(await saves.pending.isEmpty)
        guard notes || keeps else { return }
        draining = true
        defer { draining = false }
        let clock: @Sendable () -> Date = { [clockOffset] in Date().addingTimeInterval(clockOffset) }
        if notes {
            // Shown as on its way while the Mac has it; "Sent" only once it answers.
            if online { outbox = outbox.map { var i = $0; if i.state == .queued { i.state = .waiting }; return i } }
            let before = Set(outbox.filter { $0.state == .sent }.map(\.id))
            await box.drain(via: transport, at: clock, ignoreBackoff: force)
            outbox = await box.items
            let landed = outbox.filter { $0.state == .sent && !before.contains($0.id) }
            if !landed.isEmpty {
                await refreshHome()
                for p in Set(landed.map(\.project)) { await refreshLoop(p) }
            }
        }
        if keeps {
            await saves.drain(via: transport, at: clock, ignoreBackoff: force)
            saveItems = await saves.items
            rememberSaveBoards()
            previews.prune(keeping: saveItems.map(\.id))
        }
        scheduleOutboxRetry()
    }

    private func scheduleOutboxRetry() {
        outboxRetry?.cancel()
        outboxRetry = Task { [weak self] in
            guard let self else { return }
            let dates = [await self.box.nextAttemptDate(), await self.saves.nextAttemptDate()].compactMap { $0 }
            guard let next = dates.min() else { return }
            let wait = max(0.5, next.timeIntervalSince(self.now))
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            await self.drainOutbox()
        }
    }

    /// Items still on their way, and any the Mac refused, for one loop or all.
    func pendingOutbox(for project: String? = nil) -> [OutboxItem] {
        outbox.filter { ($0.state != .sent || recentlySent($0)) && (project == nil || $0.project == project) }
    }

    private func recentlySent(_ item: OutboxItem) -> Bool {
        guard item.state == .sent, let at = item.answeredAt else { return false }
        return now.timeIntervalSince(at) < 120
    }

    // MARK: The meeting: live calls, sent now or not at all

    /// Starts a meeting on this phone. If iOS hasn't allowed the mic and speech recognition, the
    /// pre-meeting check comes first (ADR-070), so iOS's prompts never land on a live meeting.
    func startMeeting(_ loop: LoopSummary, catchUp: Bool = false) async {
        if needsCheck {
            preJoin = PreJoin(loop: loop, catchUp: catchUp)
            return
        }
        await beginMeeting(loop, catchUp: catchUp)
    }

    private var needsCheck: Bool {
        // Fixture runs have no microphone, unless one pretends (INLOOP_PERMS).
        if launch.simulatedVoice, CallPermissions.pretend == nil { return false }
        refreshReadiness()
        switch readiness.next {
        case .talk: return false
        case .ask: return true
        case .settings, .restricted: return !UserDefaults.standard.bool(forKey: Self.typeOnlyKey)
        }
    }

    /// The pre-meeting check's way in: with the mic (allowed just now), or typing. The meeting
    /// starts once the sheet has gone (`preJoinDismissed`): the call's full-screen cover can't be
    /// presented while the sheet still is (Codex review).
    func joinFromCheck(typing: Bool) {
        guard let check = preJoin else { return }
        if typing, readiness.off { UserDefaults.standard.set(true, forKey: Self.typeOnlyKey) }
        if readiness.ready { UserDefaults.standard.removeObject(forKey: Self.typeOnlyKey) }
        joiningFromCheck = check
        preJoin = nil
    }

    /// The pre-meeting check closed: join if it was Join, nothing if it was swiped away.
    func preJoinDismissed() {
        guard let check = joiningFromCheck else { return }
        joiningFromCheck = nil
        Task { await beginMeeting(check.loop, catchUp: check.catchUp) }
    }

    /// iOS's prompts for the mic and speech recognition, from outside a meeting.
    func askForCall() async -> CallReadiness {
        let after = await CallPermissions.ask()
        refreshReadiness()
        audio.checkPermission()
        return after
    }

    func refreshReadiness() {
        let now = CallPermissions.current()
        if now != readiness { readiness = now }
    }

    func openReadyForMeetings() { readyPageOpen = true }

    /// Claude's voice from the Mac while it's on this Wi-Fi and makes it (ADR-070); otherwise
    /// the phone's own.
    private func useMacVoice(_ on: Bool) {
        macSpeaks = on
        guard on, let transport else { audio.macVoice = nil; return }
        audio.macVoice = { sentence in try? await transport.speech(sentence) }
    }

    private func beginMeeting(_ loop: LoopSummary, catchUp: Bool = false) async {
        let at = now
        startedHereAt = at
        dispatch(.startingMeeting(project: loop.name, title: loop.title, at: at))
        meetingOpen = true
        guard online else {
            dispatch(.meetingProblem("Your Mac isn't answering, so the meeting can't start. It runs there."))
            return
        }
        // A catch-up meeting (ADR-091) is its own short meeting, not the booked one.
        let booking: JSONValue = catchUp ? .null : loop.nextMeetingId.map(JSONValue.string) ?? .null
        let how: JSONValue = catchUp ? ["channel": "phone", "kind": "catch-up"] : ["channel": "phone"]
        switch await send(.call(PhoneMethod.meetingStart, [.string(loop.name), booking, how])) {
        case .ok:
            notice = nil
        case let .refused(message):
            // The Mac said no (another meeting won, the booking moved): no phantom meeting.
            meetingOpen = false
            dispatch(.startRefused)
            notice = "The meeting didn't start: \(message)"
        case .notDelivered:
            // Unknown: Today's next snapshot settles it (ends it if the Mac never started it).
            Task { await refreshHome() }
        }
    }

    /// `INLOOP_SHOW=call`: Meet now on the first loop once the Mac answers.
    func meetNowForTesting() async {
        let end = Date().addingTimeInterval(60)
        while !(online && state.home != nil), Date() < end { try? await Task.sleep(for: .milliseconds(200)) }
        guard let loop = state.loopsByNext.first else { return }
        await startMeeting(loop)
    }

    func openLiveMeeting() {
        guard state.meeting != nil else { return }
        meetingOpen = true
    }

    func say(_ text: String) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        dispatch(.said(t))
        // What you pointed at goes with this line, then the point is used up.
        var args: [JSONValue] = [.string(t)]
        if let anchor = pointing?.anchor { args.append(.string(anchor)) }
        pointing = nil
        // A live share (ADR-088): the frames for this line go first, held for it on the Mac.
        await liveScreen.turnEnding()
        await live(.call(PhoneMethod.meetingSay, args))
    }

    // MARK: The stage picture

    func picture(_ key: String, _ part: String) -> UIImage? { pictures["\(key)/\(part)"] }

    /// Fetches the parts of a stage picture the phone doesn't have yet.
    func loadPicture(_ image: StageImage) async {
        guard let transport else { return }
        for part in image.parts {
            let id = "\(image.key)/\(part.name)"
            guard pictures[id] == nil, !loadingPictures.contains(id) else { continue }
            loadingPictures.insert(id)
            defer { loadingPictures.remove(id) }
            let asked = Date()
            guard let data = try? await transport.stageImage(key: image.key, part: part.name),
                  let img = UIImage(data: data, scale: max(1, part.scale)) else {
                stageLog.warn("stage picture \(image.key)/\(part.name) didn't load")
                continue
            }
            stageLog.info("stage picture \(image.key)/\(part.name) shown: \(data.count / 1024) KB in \(Int(Date().timeIntervalSince(asked) * 1000)) ms")
            pictures[id] = img
            pictureOrder.append(id)
            if pictureOrder.count > 8 { pictures[pictureOrder.removeFirst()] = nil }
        }
    }

    /// A tap on the stage picture: the ring shows at once; the Mac says what's there.
    func point(key: String, part: String, x: Double, y: Double) async {
        let tap = Pointing(key: key, part: part, x: x, y: y)
        pointing = tap
        guard let transport else { return }
        let env = PhoneEnvelope.call(PhoneMethod.stagePoint, [.string(key), .string(part), .number(x.rounded()), .number(y.rounded())])
        let outcome = await LiveCall.send(env, via: transport)
        // Another tap (or a send) since: this answer is about a point that's gone.
        guard pointing == tap else { return }
        switch outcome {
        case let .answered(r) where r.ok:
            let v = r.result ?? .null
            pointing?.anchor = v["anchor"]?.string
            pointing?.text = v["text"]?.string
            pointing?.box = v["box"].flatMap { b in
                guard let x = b["x"]?.number, let y = b["y"]?.number, let w = b["w"]?.number, let h = b["h"]?.number else { return nil }
                return Box(x: x, y: y, w: w, h: h)
            }
        case let .answered(r):
            pointing?.problem = r.error?.message ?? "Nothing to point at there."
        case let .notDelivered(m):
            pointing?.problem = m
        }
    }

    func clearPointing() { pointing = nil }

    func answer(_ ask: Ask, _ answer: Answer) async {
        dispatch(.answering(askId: ask.id))
        if !(await live(.call(PhoneMethod.meetingAnswer, [answer.json]))) {
            dispatch(.answerFailed(askId: ask.id, message: "That didn't reach your Mac. Try again."))
        }
    }

    /// A tap on the After card's rating. It can be changed: a later tap goes to the same ask and
    /// the Mac replaces the first (the owner, 2026-11-01). Taps go in order, and the circles show
    /// the latest at once.
    func rate(_ score: Int) async {
        guard let m = state.meeting, score != (rating ?? m.rated) else { return }
        rating = score
        let previous = rateSend
        let send = Task { @MainActor [weak self] in
            await previous?.value
            guard let self, self.rating == score else { return }
            guard let id = self.state.meeting?.rateAskId else { return self.dispatch(.rated(score)) }
            let ok = await self.live(.call(PhoneMethod.meetingAnswer, [Answer.rate(id: id, score: score, note: "").json]))
            if ok { self.dispatch(.rated(score)) }
            // The newest tap is the one shown; one that didn't reach the Mac falls back to what did.
            if self.rating == score { self.rating = nil }
        }
        rateSend = send
        await send.value
    }

    func next() async { await live(.call(PhoneMethod.meetingNext, [])) }

    /// This Mac takes a jump to a section from the phone's agenda (`jump` in its capabilities).
    var macJumps: Bool { launch.fixtures || state.capabilities?.contains("jump") == true }

    // MARK: Shared loops (ADR-091, a beta)

    /// Shared loops are on in the Mac's Settings › Beta (Today's `sharedLoops`). Off, or from an
    /// older Mac, the phone shows nothing of them but a paused loop's quiet line.
    var sharedLoopsOn: Bool { state.home?.value.sharedLoops == true }

    /// This Mac takes a catch-up meeting and `sharing:seen` (`shared` in its capabilities).
    var macCatchesUp: Bool { sharedLoopsOn && (launch.fixtures || state.capabilities?.contains("shared") == true) }

    /// "Done on Sam's Mac" cards dismissed here, by id: hidden at once, before the Mac's next
    /// snapshot drops them.
    private(set) var dismissedElsewhere: Set<String> = []

    /// A loop's "done on another Mac" card, while it's showing.
    func elsewhere(_ loop: LoopSummary) -> SharedElsewhere? {
        guard sharedLoopsOn, let shared = loop.shared, !shared.paused, let card = shared.elsewhere,
              !dismissedElsewhere.contains(card.id) else { return nil }
        return card
    }

    /// Dismiss on the card: the Mac marks that work seen. Nil when it did; otherwise why not (the
    /// card comes back).
    func dismissElsewhere(_ loop: LoopSummary) async -> String? {
        guard let card = loop.shared?.elsewhere else { return nil }
        dismissedElsewhere.insert(card.id)
        switch await ask(PhoneMethod.sharingSeen, [.string(loop.name)]) {
        case .success:
            await refreshHome()
            await refreshLoop(loop.name)
            return nil
        case let .failure(.refused(m)):
            dismissedElsewhere.remove(card.id)
            return m
        case .failure:
            dismissedElsewhere.remove(card.id)
            return "That didn't reach \(macName). Try again in a moment."
        }
    }

    /// A tap on a section in "This meeting": the meeting goes there, as the Mac's agenda does.
    func jump(to segment: String) async {
        guard state.meeting?.segment != segment else { return }
        await live(.call(PhoneMethod.meetingGo, [["how": "jump", "to": .string(segment)]]))
    }

    /// This phone cut Claude off: the chat marks the line now, and the Mac hears where, so Claude
    /// knows what wasn't heard (ADR-079). Best effort: an older Mac refuses the call, quietly.
    private func cutHere(_ text: String, said: String, unsaid: String) {
        dispatch(.cut(text: text, said: said, unsaid: unsaid))
        guard state.meeting?.fromPhone == true, let transport, online else { return }
        let env = PhoneEnvelope.call(PhoneMethod.meetingCut, [["text": .string(text), "said": .string(said), "unsaid": .string(unsaid)]])
        Task { _ = try? await transport.call(env) }
    }

    func leave() async {
        hungUp = true
        audio.send(.ended)
        audio.send(.meetingOnPhone(false))
        pointing = nil
        guard let m = state.meeting else { meetingOpen = false; return }
        if m.fromPhone, !m.ended {
            let left = await live(.call(PhoneMethod.meetingLeave, []))
            // A meeting that never got going has nothing to wrap up: just close it here.
            if !left, m.transcript.isEmpty, m.stage == nil { closeMeeting() }
        } else {
            // A meeting on the Mac goes on there; this phone just stops following it, and hands
            // the audio back (Codex review).
            meetingOpen = false
            joined = false
            audio.deactivate()
        }
    }

    func closeMeeting() {
        meetingOpen = false
        rating = nil
        joined = false
        audio.send(.ended)
        audio.deactivate()
        pointing = nil
        dispatch(.closeMeeting)
    }

    @discardableResult
    private func live(_ env: PhoneEnvelope) async -> Bool {
        if case .ok = await send(env) { return true }
        return false
    }

    private enum LiveResult { case ok, refused(String), notDelivered(String) }

    /// A live call: shown in the meeting as a problem line when it doesn't work.
    private func send(_ env: PhoneEnvelope) async -> LiveResult {
        guard let transport else { return .notDelivered("Not paired.") }
        let started = epoch
        let outcome = await LiveCall.send(env, via: transport, connectionIsCurrent: { [weak self] in
            await MainActor.run { self?.epoch == started && self?.online == true }
        })
        switch outcome {
        case let .answered(r) where r.ok:
            dispatch(.meetingProblem(nil))
            return .ok
        case let .answered(r):
            let message = r.error?.message ?? "Your Mac couldn't do that."
            dispatch(.meetingProblem(message))
            return .refused(message)
        case let .notDelivered(message):
            dispatch(.meetingProblem(message))
            return .notDelivered(message)
        }
    }

    // MARK: Pairing

    /// Pairs from an `inloop://pair` link (opened, scanned or pasted). Returns a problem, or nil.
    func pair(with text: String) async -> String? {
        guard let link = Pairing.parse(text) else {
            return "That isn't a pairing link. On your Mac, open In the Loop's settings and choose Pair a phone."
        }
        if let old = pairing, old.id != link.pairing.id {
            // A different Mac: what was queued and cached belongs to the old one, and must never
            // be sent to (or shown as) this one.
            Keychain.delete(account: old.id)
            await leaveConnect()
            cache?.clear()
            workViewCache.clear()
            if !launch.fixtures { CharterPending.shared.clear() }
            await box.clear()
            outbox = []
            await edits.clear()
            await forgetSaves()
            outer.reset()
            brainDump = nil
            listener?.cancel()
            epoch += 1
            path = []
            dispatch(.unpaired)
        }
        guard Keychain.save(link.secret, account: link.pairing.id) else {
            return "This iPhone wouldn't keep the pairing secret. Try again."
        }
        try? pairingStore?.write(link.pairing, to: "mac")
        pairing = link.pairing
        state.macName = link.pairing.mac
        if let invite = link.invite {
            // The code carries Connect too: claim it now, and ask the person to approve on the Mac.
            join(invite)
        }
        makeSession(link.pairing, link.secret)
        // Anything saved in the share sheet before this iPhone was paired goes to this Mac.
        await pickUpShared()
        await connect()
        return nil
    }

    // MARK: Joining Connect

    /// Claims Connect's invite from a scanned code and waits for the Mac's approval. Works
    /// whether or not this phone reached the Mac on the Wi-Fi.
    func join(_ invite: ConnectInvite) {
        joinTask?.cancel()
        guard let firebase else {
            joining = .failed("This build of the app can't use Connect.")
            return
        }
        let vaults = self.vaults
        let label = deviceName
        runJoin { [weak self] in
            await self?.leaveConnect()
            return try await CloudTransport.claim(invite, label: label, project: firebase, vaults: vaults)
        }
    }

    /// A claim made before the app quit: keep waiting for the Mac (or clean up if it expired).
    private func resumeJoin(_ c: CloudTransport) {
        cloud = nil
        runJoin { c }
    }

    /// Waits for the Mac's approval of the claim `make` returns, then switches Connect on.
    /// Whatever goes wrong (denied, expired, cancelled with "Use on Wi-Fi only") leaves nothing
    /// behind: neither keys here nor an anonymous account in the relay.
    private func runJoin(_ make: @escaping @MainActor () async throws -> CloudTransport) {
        joinTask?.cancel()
        joining = .claiming
        let vaults = self.vaults
        joinTask = Task { [weak self] in
            var claimed: CloudTransport?
            do {
                let c = try await make()
                claimed = c
                guard let self, !Task.isCancelled else { throw CancellationError() }
                self.joining = .waiting(until: await c.invite.expiresAt)
                try await c.waitForApproval()
                guard !Task.isCancelled else { throw CancellationError() }
                self.cloud = c
                await self.session?.setCloud(c)
                self.joining = .approved
                await self.refreshConnect()
                if !self.online { await self.connect() }
                try? await Task.sleep(for: .seconds(2.5))
                if self.joining == .approved { self.joining = nil }
            } catch {
                await claimed?.forget()
                vaults.wipe()
                guard let self, !(error is CancellationError), !Task.isCancelled else { return }
                self.joining = .failed((error as? LocalizedError)?.errorDescription ?? "Connect didn't answer. Try again from your Mac.")
            }
        }
    }

    /// "Use on Wi-Fi only": stops waiting; this phone keeps its Wi-Fi pairing.
    func cancelJoin() {
        // The task's own cleanup deletes the half-made identity.
        joinTask?.cancel()
        joinTask = nil
        joining = nil
    }

    /// Leaves Connect on this phone: deletes its anonymous account, wipes its keys.
    func leaveConnect() async {
        if let c = cloud { await c.forget() }
        cloud = nil
        connect = nil
        await session?.setCloud(nil)
        vaults.wipe()
    }

    /// Asks the relay how Connect is for this phone (for the sheet and the connection line).
    func refreshConnect() async {
        if launch.fixtures {
            if launch.connect != nil {
                connect = ConnectStatus(membership: .approved, macName: macName, lastSync: now.addingTimeInterval(-90))
            }
            return
        }
        guard let cloud else { connect = nil; return }
        connect = await cloud.checkMembership()
    }

    /// Unpair this iPhone: the Mac is told first (best effort, a few seconds), so its own list
    /// drops this phone, then everything here is wiped whatever it said.
    func unpair() async {
        joinTask?.cancel()
        joining = nil
        settingsOpen = false
        let mac = macName
        let heard = await Unpairing.run(launch.fixtures ? nil : session) { await self.wipe() }
        notice = launch.fixtures ? nil : Unpairing.message(heard, mac: mac)
    }

    private func wipe() async {
        await leaveConnect()
        audio.send(.ended)
        audio.deactivate()
        if let p = pairing { Keychain.delete(account: p.id) }
        pairingStore?.remove("mac")
        cache?.clear()
        workViewCache.clear()
        // Charter edits waiting for this Mac must never reach the next one (phone-newloop).
        if !launch.fixtures { CharterPending.shared.clear() }
        await box.clear()
        outbox = []
        await edits.clear()
        await forgetSaves()
        outer.reset()
        brainDump = nil
        listener?.cancel()
        retry?.cancel()
        epoch += 1
        transport = nil
        session = nil
        pairing = nil
        path = []
        meetingOpen = false
        dispatch(.unpaired)
    }

    /// The proof of concept kept its pairing in UserDefaults and its loops there too.
    private static func migrateProofOfConcept(into store: FileStore) {
        let d = UserDefaults.standard
        defer { d.removeObject(forKey: "loops-cache"); d.removeObject(forKey: "pairing") }
        struct Old: Decodable { var mac: String; var hosts: [String]; var port: Int; var id: String }
        guard let data = d.data(forKey: "pairing"), let old = try? JSONDecoder().decode(Old.self, from: data) else { return }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.intheloop.ios",
                                kSecAttrAccount as String: old.id, kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let s = out as? Data,
              let secret = String(data: s, encoding: .utf8) else { return }
        Keychain.save(secret, account: old.id)
        try? store.write(Pairing(mac: old.mac, hosts: old.hosts, port: old.port, id: old.id), to: "mac")
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.intheloop.ios",
                       kSecAttrAccount as String: old.id] as CFDictionary)
    }

    // MARK: Fixture runs (screenshots, the demo video)

    private func prepareFixtureRun() async {
        guard let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil) else { return }
        switch launch.show {
        case .approve: joining = .waiting(until: now.addingTimeInterval(9 * 60))
        case .settings: settingsOpen = true
        case .scan: scannerOpen = true
        case .brainDump, .brainDumpText, .brainDumpSorting, .brainDumpReview: brainDump = BrainDumpOpen()
        default: break
        }
        if let reach = launch.reach {
            // ADR-074's fixture cases: what the phone would know about why the Mac is quiet.
            network = reach.network
            localNetworkDenied = reach.localNetworkDenied
            relayAnswered = reach.relayAnswered
            state.macAway = reach.macAway
        }
        if launch.macAsleep || launch.connect == "asleep" || launch.connect == "norelay" {
            // What the phone saw before the Mac went to sleep, and a note written since.
            let files = ["demo/home.json", "demo/loop-crumb.json", "demo/loop-party.json", "demo/loop-running.json", "demo/loop-investors.json",
                         "demo/catalog.json", "demo/moodboards.json", "demo/board-crumb.json", // New loop's catalog; the Moodboard tab's cache
                         "demo/settings.json"] // the You tab's
            for f in files {
                if let data = try? Data(contentsOf: dir.appending(path: f)), let env = try? Wire.decoder.decode(PhoneEnvelope.self, from: data) {
                    dispatch(.restored(.init(envelope: env, receivedAt: now.addingTimeInterval(-12 * 60))))
                }
            }
            state.lastContact = now.addingTimeInterval(-12 * 60)
            _ = try? await box.enqueue(.call(PhoneMethod.workNote, ["crumb", "Can the opening hours go above the map?"], at: now), at: now)
            outbox = await box.items
        }
        switch launch.show {
        case .savePhoto:
            if let data = try? Data(contentsOf: dir.appending(path: "demo/stage/crumb-before.jpg")) {
                saving = SaveRequest(draft: .image(data))
            }
        case .saveLink:
            path = [.loop("crumb")]
            saving = SaveRequest(draft: .link("https://www.kinfolk.com/bakeries-with-soul/", title: "Bakeries with soul"), target: .loop("crumb"))
        default: break
        }
        switch launch.show {
        case let .loop(name): path = [.loop(name)]
        case .meeting, .decision, .after, .live, .meetingChat, .meetingVoice, .meetingHearing, .meetingPoint, .meetingPill, .meetingBefore,
             .meetingGuide, .meetingBackOn, .meetingCut, .meetingCutChat, .meetingLong, .meetingScreen, .meetingPip, .meetingOpening, .meetingLive:
            dispatch(.startingMeeting(project: "crumb", title: "Crumb and Co",
                                      at: now.addingTimeInterval(launch.show == .meetingOpening ? -8 : -6 * 60)))
            meetingOpen = launch.show != .live
        case .ready: readyPageOpen = true
        default: break
        }
    }

    /// Leaving "Try a demo": its timers, its call and its fixture Mac stop. Nothing was stored.
    func shutDown() {
        for task in [listener, retry, ticker, outboxRetry, joinTask] { task?.cancel() }
        epoch += 1
        audio.send(.ended)
        audio.deactivate()
        transport = nil
        meetingOpen = false
    }

    /// Tells scripts/ios-shots.sh the screen has settled: a file in the app's Caches folder.
    func markReady() async {
        try? await Task.sleep(for: .milliseconds(1200))
        // A meeting state is ready once its stage (and its picture) is up and its setup is done;
        // a busy Mac can take many seconds to get there.
        if launch.isMeetingState {
            let end = Date().addingTimeInterval(25)
            while Date() < end {
                let m = state.meeting
                let pictured = m?.stagePicture.map { p in p.parts.allSatisfy { picture(p.key, $0.name) != nil } } ?? false
                if m?.stage != nil, pictured || m?.stage?.hasPicture == false, fixtureSetupDone { break }
                try? await Task.sleep(for: .milliseconds(200))
            }
            try? await Task.sleep(for: .milliseconds(1200))
        }
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        try? Data("ready".utf8).write(to: caches.appending(path: "inloop-ready"))
    }

    /// After connecting in a fixture run, the meeting states that need a moment set up.
    private func fixtureMeetingStates() async {
        defer { fixtureSetupDone = true }
        let end = Date().addingTimeInterval(20)
        while state.meeting?.stagePicture == nil, Date() < end { try? await Task.sleep(for: .milliseconds(200)) }
        // ADR-092's shot: muted past the start notice, then talking (the tip's moment is fired).
        if launch.tips == TipID.meetingMutedTalk.rawValue {
            if audio.voice.mic != .muted { audio.send(.micTapped) }
            audio.send(.startNoticeClosed)
        }
        if let job = launch.job {
            try? await Task.sleep(for: .seconds(1))
            await injectFixtureJob(job)
        }
        switch launch.show {
        case .meetingVoice:
            try? await Task.sleep(for: .seconds(1.5))
            audio.pretend(heard: "Can the opening hours go above the")
        case .meetingPoint:
            try? await Task.sleep(for: .seconds(2))
            await point(key: "0f1e2d3c4b5a6978", part: "page", x: 200, y: 296)
        case .meetingHearing:
            // A long line heard a word at a time, the way the recognizer sends it (now and then
            // dropping the last word for a moment), over and over, for a screen recording.
            Task { [weak self] in
                for _ in 0..<6 {
                    try? await Task.sleep(for: .seconds(1))
                    await self?.audio.simulate(
                        "Can the opening hours go above the menu and say eight to one on Saturday and closed on Monday please",
                        wobble: true)
                    try? await Task.sleep(for: .seconds(3))
                }
            }
        case .meetingPill:
            try? await Task.sleep(for: .seconds(1))
            meetingOpen = false
        case .meetingChat:
            try? await Task.sleep(for: .seconds(0.5))
            await say("Yes, much better. Can the preorder button be green?")
        case .meetingCut, .meetingCutChat:
            // ADR-079: a reply, its first sentence said, then a tap on the orb. Past the catch-up
            // after connecting, so it's spoken, not caught up.
            try? await Task.sleep(for: .seconds(9))
            // The fixture meeting runs on the Mac, so the Mac's events say it all.
            let reply = "Three meals to try this week. Scrambled eggs teach low heat and patience. A one-pot pasta teaches timing."
            await (transport as? FixtureTransport)?.inject([
                ["type": "host", "text": .string(reply)],
                ["type": "spoken", "text": "Three meals to try this week."],
            ])
            try? await Task.sleep(for: .seconds(1.5))
            await (transport as? FixtureTransport)?.inject([[
                "type": "host-cut", "text": .string(reply), "said": "Three meals to try this week.",
                "unsaid": "Scrambled eggs teach low heat and patience. A one-pot pasta teaches timing.",
            ]])
        case .meetingLong:
            try? await Task.sleep(for: .seconds(9))
            let long = "Pan-seared chicken thighs with salt and pepper are a good second step, because they teach heat control, timing, and knowing when the meat is done without cutting it open to check."
            await (transport as? FixtureTransport)?.inject([
                ["type": "host", "text": .string(long)], ["type": "spoken", "text": .string(long)],
            ])
            try? await Task.sleep(for: .seconds(1.5))
        case .meetingGuide:
            // A tap on Unmute with the mic off in Settings (INLOOP_PERMS=mic-off).
            try? await Task.sleep(for: .seconds(1))
            audio.send(.micTapped)
        case .meetingBackOn:
            // The same, then back from Settings with it on.
            try? await Task.sleep(for: .seconds(1))
            audio.send(.micTapped)
            try? await Task.sleep(for: .seconds(1))
            CallPermissions.pretend = .allowed
            sceneActive(true)
        case .meetingScreen:
            // ADR-081: what the Shortcut does after Take Screenshot, with the fixture's picture.
            try? await Task.sleep(for: .seconds(1))
            await showFixtureScreen()
        case .meetingPip:
            try? await Task.sleep(for: .seconds(1))
            pip.startWhenPossible = true
            pip.start()
        case .meetingLive:
            // ADR-088: a live share fed from the fixture's screenshot, as the extension would.
            try? await Task.sleep(for: .seconds(1))
            await runLiveShareFixture()
        default: break
        }
    }

    /// After connecting in a fixture run: send the launch note, so the shot shows it landed.
    func afterFixtureConnect() async {
        if launch.fixtures { Task { await fixtureMeetingStates() } }
        if launch.fixtures, launch.show == .preJoin {
            for _ in 0..<80 where state.home == nil { try? await Task.sleep(for: .milliseconds(100)) }
            if let loop = state.loopsByNext.first(where: { $0.name == "crumb" }) ?? state.loopsByNext.first {
                await startMeeting(loop)
            }
        }
        await seedFixtureSaves()
        if launch.fixtures, launch.show == .saved, let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil),
           let data = try? Data(contentsOf: dir.appending(path: "demo/stage/crumb-before.jpg")) {
            await save(MoodboardSave(from: .phone, kind: .image, note: "The warm cream and the hand-drawn logo"), image: SaveImage.jpeg(from: data))
        }
        guard launch.fixtures, let note = launch.note, case let .loop(name) = launch.show else { return }
        await sendNote(note, to: name)
    }
}

// MARK: Background jobs in a meeting (ADR-095)

extension AppModel {
    /// This Mac hands meeting questions to a background Claude and takes `meeting:job`: its Wi-Fi
    /// hello says so, or Today does (through Connect). The fixture Mac does too.
    var macRunsJobs: Bool { launch.fixtures || macListsJobs || state.capabilities?.contains("jobs") == true }

    /// The job chip's Tell me (or Tell me now): Claude says the answer, or what it has so far.
    func tellJob(_ id: String) async {
        meetingLog.info("job \(id): Tell me tapped (\(state.meeting?.jobs[id]?.state.rawValue ?? "?"))")
        await jobAction(id, "tell")
    }

    /// The job chip's Cancel.
    func cancelJob(_ id: String) async {
        meetingLog.info("job \(id): Cancel tapped")
        await jobAction(id, "cancel")
    }

    private func jobAction(_ id: String, _ action: String) async {
        guard macRunsJobs, jobBusy == nil else { return }
        jobBusy = id
        defer { jobBusy = nil }
        switch await ask(PhoneMethod.meetingJob, [["id": .string(id), "action": .string(action)]]) {
        case let .success(r):
            // The Mac answers with the job as it is now; its event follows on the stream too.
            if let job = r?["job"].flatMap(PhoneJob.init) {
                tick = Date()
                dispatch(.jobAnswered(job, at: now))
            }
        case let .failure(e):
            let why = switch e { case let .refused(m): m; case let .notDelivered(m): m }
            meetingLog.warn("job \(id): \(action) didn't go through: \(why)")
            dispatch(.meetingProblem(why))
        }
    }

    /// `meeting:jobs`: after (re)connecting or joining mid-meeting, the jobs as the Mac has them.
    func refetchJobs(why: String) async {
        guard macRunsJobs, online, state.meeting?.ended == false else { return }
        switch await ask(PhoneMethod.meetingJobs) {
        case let .success(r):
            guard let jobs = PhoneJob.list(r) else {
                meetingLog.warn("jobs refetch after \(why): the answer didn't read")
                return
            }
            for j in jobs { jobReceipts.note(j) }
            tick = Date()
            dispatch(.jobsFetched(jobs, at: now))
            let list = jobs.map { "\($0.id) \($0.state.rawValue)" }.joined(separator: ", ")
            meetingLog.info("jobs refetched after \(why): \(jobs.count)\(jobs.isEmpty ? "" : " (\(list))")")
        case let .failure(e):
            meetingLog.info("jobs refetch after \(why) failed: \(e)")
        }
    }

    /// Job events as they arrive, before the reducer: each is logged (shown, or a repeat) and
    /// acknowledged with `seen`, repeats too: the Mac resends one until it hears.
    func jobEvents(_ env: PhoneEnvelope) {
        guard let batch = env.events else { return }
        let acks = jobReceipts.received(batch.events)
        guard !acks.isEmpty else { return }
        var known = state.meeting?.jobs
        for e in batch.events {
            guard case let .job(j) = e.kind else { continue }
            guard let outcome = known?.apply(j, at: now) else {
                meetingLog.debug("job \(j.id) \(j.state.rawValue) rev \(j.rev): no meeting here, not shown")
                continue
            }
            switch outcome {
            case .new, .updated:
                let words = PhoneLog.shared.detailed ? ": " + PhoneLog.said(j.question) : ""
                meetingLog.info("job shown: \(j.id) \(j.state.rawValue) rev \(j.rev)\(words)")
            case .repeated:
                meetingLog.debug("job \(j.id) rev \(j.rev) again (a resend)")
            case .stale:
                meetingLog.debug("job \(j.id) rev \(j.rev) older than shown, ignored")
            }
        }
        guard macRunsJobs, let transport else { return }
        for a in acks {
            let call = PhoneEnvelope.call(PhoneMethod.meetingJob, [["id": .string(a.id), "action": "seen", "rev": .number(Double(a.rev))]])
            Task { _ = await LiveCall.send(call, via: transport) }
        }
    }

    /// One of Claude's replies played to the end here: if it was a job's line, the Mac hears so.
    /// A line cut off never gets here; `meeting:cut` tells the Mac where it stopped.
    fileprivate func lineDelivered(_ text: String) {
        guard let id = jobReceipts.finished(text) else { return }
        guard macRunsJobs, let transport else { return }
        meetingLog.info("job \(id): its line played to the end, heard sent")
        let call = PhoneEnvelope.call(PhoneMethod.meetingJob, [["id": .string(id), "action": "heard"]])
        Task { _ = await LiveCall.send(call, via: transport) }
    }

    /// The person started or stopped talking: the Mac holds a background answer meanwhile.
    fileprivate func floorChanged(_ hearing: Bool) {
        let floor = hearing ? "hearing" : "listening"
        guard macRunsJobs, joined, let m = state.meeting, !m.ended, online, let transport else { return }
        // Once per change; "listening" only after "hearing" went.
        guard floor != floorSent, hearing || floorSent != nil else { return }
        floorSent = floor
        let call = PhoneEnvelope.call(PhoneMethod.meetingFloor, [["floor": .string(floor)]])
        Task { _ = await LiveCall.send(call, via: transport) }
    }

    /// Fixture runs (INLOOP_JOB): jobs as the Mac would send them, the first started 41 s ago.
    func injectFixtureJob(_ kind: String) async {
        guard let mac = transport as? FixtureTransport else { return }
        tick = Date()
        let base = now
        let ms: (TimeInterval) -> JSONValue = { ago in .number((base.addingTimeInterval(-ago).timeIntervalSince1970 * 1000).rounded()) }
        let question: JSONValue = "What does one customer cost on Instagram compared with the newsletter?"
        let leeds: JSONValue = "Is there a cheaper packaging supplier near Leeds?"
        let working: JSONValue = ["id": "job_k3m9xq", "question": question, "state": "working", "since": ms(41),
                                  "note": "Still looking", "rev": 2]
        switch kind {
        case "ready":
            await mac.inject([["type": "job", "job": working]])
            try? await Task.sleep(for: .milliseconds(600))
            await mac.inject([["type": "job", "job": ["id": "job_k3m9xq", "question": question, "state": "ready", "since": ms(41),
                                                      "endedAt": ms(0), "topic": "cost per customer by channel", "rev": 3]]])
        case "failed":
            await mac.inject([["type": "job", "job": ["id": "job_t7v8w9", "question": leeds, "state": "working", "since": ms(180), "rev": 1]]])
            try? await Task.sleep(for: .milliseconds(600))
            await mac.inject([["type": "job", "job": ["id": "job_t7v8w9", "question": leeds, "state": "failed", "since": ms(180),
                                                      "endedAt": ms(0), "rev": 2]]])
        case "several":
            await mac.inject([["type": "job", "job": ["id": "job_t7v8w9", "question": leeds, "state": "working", "since": ms(95), "rev": 1]],
                              ["type": "job", "job": working]])
        default:
            await mac.inject([["type": "job", "job": working]])
        }
    }
}

#if canImport(UIKit)
/// A moment iOS gives a backgrounding app to finish something (a last call to the Mac). Ended
/// when the work is done, or by iOS when the moment runs out.
@MainActor
final class BackgroundTask {
    private var id: UIBackgroundTaskIdentifier = .invalid

    static func begin(_ name: String) -> BackgroundTask {
        let t = BackgroundTask()
        t.id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak t] in
            MainActor.assumeIsolated { t?.end() }
        }
        return t
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
#endif
