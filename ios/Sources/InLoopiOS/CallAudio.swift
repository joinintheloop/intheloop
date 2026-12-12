import AVFoundation
import InLoopKit
import Observation
import OSLog
import Speech

private let log = PhoneLogger(.audio)
/// ADR-084: Claude's voice (which one, each sentence's wait, failures) and what the recognizer
/// heard (lengths, echo drops). No words unless Detailed meeting logs are on (`PhoneLog.said`).
private let voiceLog = PhoneLogger(.voice)
private let recLog = PhoneLogger(.recognizer)

/// The call's microphone and Claude's voice on this phone. The rules live in InLoopKit's
/// `CallVoice` (tested); this runs its effects with the real audio stack:
///
/// - one `AVAudioSession` for the call: play and record, voice chat (echo cancellation, so
///   Claude's voice doesn't come back in through the mic), the loudspeaker or the earpiece as
///   chosen, or AirPods and other headsets when they're connected;
/// - the line (ADR-051): an `AVAudioEngine` on the mic that runs for the whole meeting on this
///   phone once the mic is allowed, muted or not. Muted, its audio is dropped here (and voice
///   processing's own input mute is on). A running line is what iOS's `audio` background mode
///   keeps alive, so a locked phone stays in the meeting: the event stream, the recognizer and
///   Claude's voice carry on;
/// - iOS's interruptions (a phone call, Siri) and route changes (AirPods in and out) become
///   `CallVoice` events; mute is never changed by them;
/// - `SFSpeechRecognizer`, on the device only: speech becomes words on this iPhone and only the
///   words go to the Mac. An open mic ends an utterance after a short pause;
/// - Claude's replies read a sentence at a time in the Mac's own voice (ADR-070): the Mac makes
///   each sentence with Kokoro and this fetches it over the Wi-Fi (`macVoice`). Without it (away
///   from home, an older Mac, the Mac's voice not loaded) or when it's late, `AVSpeechSynthesizer`
///   reads it in the best English voice installed.
///
/// Every callback iOS makes into this (permission answers, the mic's tap, recognition results,
/// the players' delegates) can arrive on any thread: they're `@Sendable` and hop to the main
/// actor themselves. A plain closure here would be main-actor isolated and trap (ADR-070).
///
/// Fixture runs (screenshots, the demo video) are `simulated`: no audio hardware, no permission
/// prompts, and speech comes from `simulate(_:)`; the synthesizer still runs, silently, so the
/// captions keep its real pace.
@MainActor @Observable
final class CallAudio: NSObject {
    private(set) var voice = CallVoice()
    /// The microphone's level, 0...1, for the ring around your chip.
    private(set) var level: Double = 0
    /// A line Claude should get (what you said).
    @ObservationIgnored var onSend: ((String) -> Void)?
    /// The person cut Claude off here: the reply, what was said of it, what never was (ADR-079).
    @ObservationIgnored var onCut: ((_ text: String, _ said: String, _ unsaid: String) -> Void)?
    /// After every change to `voice`: the call pill (the Live Activity) follows it.
    @ObservationIgnored var onChange: (() -> Void)?

    let simulated: Bool
    @ObservationIgnored private let synth = AVSpeechSynthesizer()
    @ObservationIgnored private var current: AVSpeechUtterance?
    @ObservationIgnored private var voiceChoice: AVSpeechSynthesisVoice?
    /// One sentence in the Mac's voice, as a WAV, or nil when the Mac can't (ADR-070). Set while
    /// the Mac is on this Wi-Fi and its hello says `phone-voice`.
    @ObservationIgnored var macVoice: (@Sendable (String) async -> Data?)?
    /// The words the person corrected (ADR-111), from the meeting's events or else Settings: this
    /// phone's own voice says them that way too. The Mac's voice already has them; captions
    /// never change.
    @ObservationIgnored var sayAs: () -> [SayAs] = { [] }
    /// Names the Mac's voice says from its own dictionary, as IPA (ADR-143): this phone's own
    /// voice says them the same way.
    @ObservationIgnored var names: () -> [NameIpa] = { [] }
    /// The loop's own words for the recognizer (B23), read each time it starts listening.
    @ObservationIgnored var hears: () -> [String] = { [] }
    /// Sentences asked of the Mac, by their words: fetched ahead, while the one before plays.
    @ObservationIgnored private var fetched: [String: Task<Data?, Never>] = [:]
    /// The sentence playing from the Mac's voice now, and what `finished` knows it by.
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var playing: AnyObject?
    /// In the middle of a reply (a sentence has started and the reply isn't over).
    @ObservationIgnored private var midReply = false
    /// Which voice says Claude's words in this meeting: the same one throughout (ADR-082).
    @ObservationIgnored private var meetingVoice = MeetingVoice()
    /// The Mac's voice stopped coming and the phone's took over for the rest of the meeting.
    @ObservationIgnored var onVoiceSwitched: (() -> Void)?
    /// When your last line went to Claude, for the wait to its first sound (logged).
    @ObservationIgnored private var sentAt: Date?
    /// When the sentence playing now was asked to be said, and in which voice (logged when it sounds).
    @ObservationIgnored private var sentenceAskedAt: Date?
    @ObservationIgnored private var sentenceSource: MeetingVoice.Source?
    /// Claude's voice from the Mac plays on the line (ADR-082), so voice processing cancels it
    /// from the mic like the call's sounds: its player, and which sentence it's on.
    @ObservationIgnored private var voiceNode: AVAudioPlayerNode?
    @ObservationIgnored private var voiceGen = 0
    /// Claude's voice from the Mac plays on the line's own engine (ADR-082). Off since ADR-087:
    /// the line flapped open and closed on the owner's iPhone from the build that added this
    /// player, so the Mac's voice plays on the session again (an `AVAudioPlayer`) and the text
    /// echo guard in `CallVoice` catches Claude's words coming back. Turn on again only once a
    /// phone meeting on a real iPhone keeps one line open with it.
    private static let voiceOnLine = false
    /// The Mac's voice (Kokoro) is 24 kHz mono.
    private static let voiceFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    /// The line: the mic's engine, running for the whole call (see above).
    @ObservationIgnored private var engine: AVAudioEngine?
    /// Where the line's audio goes: the current recognizer, or nowhere (muted).
    @ObservationIgnored private let feed = Feed()
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    /// The line's own: its engine's configuration changes.
    @ObservationIgnored private var lineObserver: NSObjectProtocol?
    /// How the line is kept up: tries and waits (ADR-087).
    @ObservationIgnored private var keeper = LineKeeper()
    /// A try to bring the line back, waiting its turn. While it waits nothing else opens the line.
    @ObservationIgnored private var lineRetry: Task<Void, Never>?
    /// Configuration changes, gathered for a moment (they come in bursts) before acting on them.
    @ObservationIgnored private var lineSettle: Task<Void, Never>?
    /// The format the mic's tap was installed with.
    @ObservationIgnored private var tapFormat: AVAudioFormat?
    /// Coming back from an interruption: if the line won't open, the call waits for Resume.
    @ObservationIgnored private var resuming = false
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private var delivering = false
    @ObservationIgnored private var lastHeard = ""
    @ObservationIgnored private var pause: Task<Void, Never>?
    @ObservationIgnored private var sessionOn = false
    /// Which recognizer run is current: a cancelled one's late callbacks are ignored.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var settle: Task<Void, Never>?
    /// How long an open mic waits after the last word before it sends the line.
    static let endOfUtterance: Duration = .milliseconds(1100)
    /// The call's sounds (ADR-075): a player on the line's own engine, so voice processing hears
    /// them as part of what this phone plays and cancels them from the mic. Without a line
    /// (nothing is listening) or for the leaving sound (the line is closing), a plain player.
    @ObservationIgnored private var cueNode: AVAudioPlayerNode?
    @ObservationIgnored private var cuePlayer: AVAudioPlayer?
    @ObservationIgnored private var cueEnds = Date.distantPast
    @ObservationIgnored private var handBack: Task<Void, Never>?
    private static let cueFormat = AVAudioFormat(standardFormatWithSampleRate: CallSound.rate, channels: 1)!

    /// You › Call sounds: on unless turned off. This iPhone's own choice; the Mac has its own.
    static var soundsOn: Bool {
        get { UserDefaults.standard.object(forKey: "callSounds") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "callSounds") }
    }

    init(simulated: Bool) {
        self.simulated = simulated
        super.init()
        synth.delegate = self
        if simulated, CallPermissions.pretend == nil {
            voice.permission = .granted
            voice.access = .allowed
        } else if simulated {
            // A fixture pretending iOS said something (INLOOP_PERMS): the mic's states on screen.
            _ = reduce(&voice, .access(CallPermissions.current()))
        } else {
            observeSession()
            // What iOS already says: no explainer for what was allowed in an earlier meeting.
            _ = reduce(&voice, .access(CallPermissions.current()))
        }
    }

    /// The recognizer heard the first words of a line (not Claude's echo): a live screen share
    /// keeps the frame on screen now (ADR-088).
    @ObservationIgnored var onHeardStart: (() -> Void)?
    /// One of Claude's replies reached the person whole here (said to its end, or read with the
    /// voice off): a background answer's line is `heard` (ADR-095).
    @ObservationIgnored var onDelivered: ((String) -> Void)?
    /// The person started talking (true) or finished (false), once per change (`meeting:floor`).
    @ObservationIgnored var onFloor: ((Bool) -> Void)?
    @ObservationIgnored private var floorHearing = false

    func send(_ event: VoiceEvent) {
        let echoBefore = voice.echoInFlight
        let deliveredBefore = voice.delivered
        let effects = reduce(&voice, event)
        let heardBefore = partials
        logged(event, effects, echoBefore: echoBefore)
        if case .heard = event, heardBefore == 0, partials > 0 { onHeardStart?() }
        if voice.delivered > deliveredBefore, let text = voice.lastDelivered { onDelivered?(text) }
        floor(after: event)
        for e in effects { run(e) }
        syncLine()
        onChange?()
    }

    private func run(_ effect: VoiceEffect) {
        switch effect {
        case .explain:
            break // the meeting shows the explainer while `voice.permission == .explaining`
        case .requestPermission:
            Task { await askPermission() }
        case .startListening:
            startListening()
        case let .stopListening(deliver):
            stopListening(deliver: deliver)
        case let .send(text):
            // Dictating into a box: the words go there, not to Claude.
            if var d = dictation {
                d.add(text)
                dictation = d
                return
            }
            sentAt = .now
            onSend?(text)
        case let .speak(sentence):
            settle?.cancel()
            speak(sentence)
        case let .speakBridge(line):
            settle?.cancel()
            speakBridge(line)
        case .stopSpeaking:
            current = nil
            synth.stopSpeaking(at: .immediate)
            stopPlayer()
            midReply = false
            settleEcho()
        case let .route(output):
            applyOutput(output)
        case let .cutOff(text, said, unsaid):
            onCut?(text, said, unsaid)
        }
    }

    /// Who has the floor, as the recognizer hears it: talking from the first words that are the
    /// person's (not Claude's echo) until the utterance ends or the mic stops listening. An empty
    /// partial in between doesn't count as finishing.
    private func floor(after event: VoiceEvent) {
        let hearing: Bool = switch event {
        case .heard: floorHearing || !voice.heard.isEmpty
        case .finished, .recognizerFailed: false
        default: floorHearing && (voice.listening || voice.awaitingWords)
        }
        guard hearing != floorHearing else { return }
        floorHearing = hearing
        onFloor?(hearing)
    }

    // MARK: The log (ADR-086)

    /// Recognizer partials in the utterance being heard, logged as a count with its final.
    @ObservationIgnored private var partials = 0
    @ObservationIgnored private var echoPartials = 0

    /// What the call's rules made of an event, for the phone's log: lengths and outcomes, never
    /// the words unless Detailed meeting logs are on.
    private func logged(_ event: VoiceEvent, _ effects: [VoiceEffect], echoBefore: Bool) {
        switch event {
        case let .heard(text):
            if partials == 0 && echoPartials == 0 { recLog.debug("first partial: \(PhoneLog.said(text))") }
            if voice.echoInFlight && !echoBefore {
                echoPartials += 1
                recLog.info("echo: partial dropped while \(voice.speaking ? "Claude speaks" : "Claude's last words settle") (\(PhoneLog.said(text)))")
            } else if voice.echoInFlight {
                echoPartials += 1
            } else {
                partials += 1
            }
            if effects.contains(where: { if case .stopSpeaking = $0 { return true }; return false }) {
                voiceLog.info("barge-in: you talked over Claude (\(PhoneLog.said(text)))")
            }
        case let .finished(text):
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let sent = effects.contains { if case .send = $0 { return true }; return false }
            let counts = "\(partials) partials, \(echoPartials) echo"
            if sent { recLog.info("final sent: \(PhoneLog.said(t)) (\(counts))") }
            else if t.isEmpty { recLog.debug("final empty (\(counts))") }
            else { recLog.info("echo: final dropped as Claude's own words: \(PhoneLog.said(t)) (\(counts))") }
            partials = 0
            echoPartials = 0
        case .recognizerFailed:
            recLog.warn("recognizer failed (\(voice.failures) in a row\(voice.mic == .muted ? ", mic muted" : ""))")
            partials = 0
            echoPartials = 0
        case let .typed(text):
            recLog.info("typed line: \(PhoneLog.said(text))")
        case let .hostSaid(text):
            voiceLog.debug("Claude's reply arrived: \(PhoneLog.said(text)), \(voice.queue.count) sentences queued")
        case .micTapped:
            log.info("mic \(voice.mic == .open ? "open" : "muted")")
        case let .meetingOnPhone(on):
            log.info("meeting on this phone: \(on)")
        case .interrupt:
            voiceLog.info("Claude cut off here")
        case .cutOnMac:
            voiceLog.info("Claude cut off on the Mac")
        case .resumeTapped:
            log.info("resume tapped: paused \(String(describing: voice.paused))")
        case let .outputChosen(o):
            log.info("output chosen: \(o.rawValue)")
        case .ended:
            log.info("call ended on this phone")
        case .lineFailed:
            log.error("audio line down: mic off, the problem line says so")
        case .rejoinedAfterRelaunch:
            log.info("meeting on this phone after a relaunch: paused until Resume")
        default:
            break
        }
        for e in effects {
            if case let .cutOff(text, said, unsaid) = e {
                voiceLog.info("cut off: \(PhoneLog.said(said)) said, \(PhoneLog.said(unsaid)) unsaid of \(PhoneLog.said(text))")
            }
        }
    }

    // MARK: Permission

    private func askPermission() async {
        let after = await CallPermissions.ask()
        send(.access(after))
        send(.permission(granted: after.ready))
    }

    /// What iOS says now: allowed or refused in an earlier meeting (no need to explain again),
    /// or turned on in Settings since a refusal (then you're unmuted and told so, if you'd tried
    /// to talk). Before a mic tap, on joining, and on coming back to the app.
    func checkPermission() {
        guard !simulated || CallPermissions.pretend != nil else { return }
        let now = CallPermissions.current()
        guard now != voice.access || voice.permission == .unknown && now.ready else { return }
        send(.access(now))
    }

    // MARK: The session

    private func category(_ s: AVAudioSession) throws {
        // Not mixable: a call stops the music, as FaceTime does. The loudspeaker by default
        // unless the earpiece was chosen; a connected headset wins either way.
        var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        if voice.builtIn == .speaker { options.insert(.defaultToSpeaker) }
        try s.setCategory(.playAndRecord, mode: .voiceChat, options: options)
    }

    private func activate() {
        handBack?.cancel()
        guard !simulated, !sessionOn else { return }
        let s = AVAudioSession.sharedInstance()
        do {
            try category(s)
            try s.setActive(true)
            sessionOn = true
        } catch {
            log.error("audio session: \(error.localizedDescription)")
            return
        }
        // What's connected now (AirPods already in when the meeting starts).
        let headset = Self.headset(in: s)
        if headset != voice.headset { send(.routeChanged(headset: headset)) } else { applyOutput(voice.output) }
    }

    /// Hands the audio back to other apps once the call is over.
    func deactivate() {
        closeLine("the call's audio was handed back")
        stopPlayer()
        for t in fetched.values { t.cancel() }
        fetched = [:]
        meetingVoice.reset()
        midReply = false
        guard sessionOn else { return }
        // The leaving sound plays out first; other apps get the audio back after it.
        let wait = cueEnds.timeIntervalSinceNow
        guard wait <= 0 else {
            handBack?.cancel()
            handBack = Task { [weak self] in
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled, let self, self.engine == nil, !self.voice.phoneSpeaks else { return }
                self.handBackSession()
            }
            return
        }
        handBackSession()
    }

    private func handBackSession() {
        cuePlayer = nil
        sessionOn = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: The call's sounds

    /// Plays one of the call's sounds (ADR-075), if they're on.
    func playCue(_ cue: CallCue) {
        guard Self.soundsOn else { return }
        guard !simulated else {
            log.info("sound \(cue.rawValue) (simulated: not played)")
            return
        }
        activate()
        guard sessionOn else { return }
        cueEnds = Date().addingTimeInterval(CallSound.duration(cue) + 0.1)
        let samples = CallSound.samples(cue)
        if cue != .leave, let engine, engine.isRunning, let node = cueNode,
           let buf = AVAudioPCMBuffer(pcmFormat: Self.cueFormat, frameCapacity: AVAudioFrameCount(samples.count)),
           let out = buf.floatChannelData {
            buf.frameLength = AVAudioFrameCount(samples.count)
            samples.withUnsafeBufferPointer { out[0].update(from: $0.baseAddress!, count: samples.count) }
            node.scheduleBuffer(buf, at: nil, options: .interrupts)
            node.play()
            log.info("sound \(cue.rawValue) on the line")
            return
        }
        do {
            let p = try AVAudioPlayer(data: CallSound.wav(cue))
            p.play()
            cuePlayer = p
            log.info("sound \(cue.rawValue) on the session")
        } catch {
            log.error("sound \(cue.rawValue): \(error.localizedDescription)")
        }
    }

    /// Sends the call's audio where `CallVoice` says.
    private func applyOutput(_ output: CallVoice.Output) {
        guard !simulated, sessionOn else { return }
        let s = AVAudioSession.sharedInstance()
        let builtInMic = s.availableInputs?.first { $0.portType == .builtInMic }
        do {
            switch output {
            case .speaker:
                try category(s)
                try s.setPreferredInput(builtInMic)
                try s.overrideOutputAudioPort(.speaker)
            case .receiver:
                try category(s)
                // Off the headset's mic is off the headset: the call comes back to the phone.
                try s.setPreferredInput(builtInMic)
                try s.overrideOutputAudioPort(.none)
            case .headset:
                let mic = s.availableInputs?.first { Self.headsetInputs.contains($0.portType) }
                try s.setPreferredInput(mic)
                try s.overrideOutputAudioPort(.none)
            }
        } catch {
            log.error("audio route \(output.rawValue): \(error.localizedDescription)")
        }
    }

    private static let headsetOutputs: Set<AVAudioSession.Port> = [.headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .carAudio, .usbAudio]
    private static let headsetInputs: Set<AVAudioSession.Port> = [.bluetoothHFP, .headsetMic, .carAudio, .usbAudio]

    /// The connected headset's name: where the audio is going, or one that's available even
    /// while the speaker was chosen over it.
    private static func headset(in s: AVAudioSession) -> String? {
        if let out = s.currentRoute.outputs.first(where: { headsetOutputs.contains($0.portType) }) { return out.portName }
        return s.availableInputs?.first { headsetInputs.contains($0.portType) }?.portName
    }

    // MARK: The line

    /// Opens or closes the line to match `CallVoice`, and mutes it when you're muted.
    private func syncLine() {
        guard !simulated else { return }
        if voice.lineOpen {
            // A try is waiting its turn: it opens the line, not every event in between.
            if engine == nil, lineRetry == nil { openLine() }
        } else {
            closeLine(whyClosed())
            stopRetrying()
        }
        engine?.inputNode.isVoiceProcessingInputMuted = !voice.listening
        if resuming {
            resuming = false
            // iOS didn't give the audio back after all (the other call is still on).
            if voice.lineOpen, engine == nil, lineRetry == nil {
                log.error("audio: couldn't resume; waiting for Resume")
                send(.interruptionBegan)
                send(.interruptionEnded(shouldResume: false))
            }
        }
    }

    /// Why the line isn't wanted now, for the log.
    private func whyClosed() -> String {
        if voice.lineDown { return "gave up after \(keeper.tries) tries" }
        if let p = voice.paused { return "paused (\(p))" }
        if !voice.phoneSpeaks { return "not a meeting on this phone" }
        if voice.permission != .granted { return "no mic permission" }
        return "not needed"
    }

    /// Opens the line now. False, with the reason logged, when it can't: `lineLost` decides
    /// whether to try again.
    @discardableResult
    private func openLine(resumeListening: Bool = false) -> Bool {
        guard engine == nil else { return true }
        activate()
        // Activating can report a headset, which can open the line itself: one line only.
        guard self.engine == nil else { return true }
        guard sessionOn else { return lineLost("the audio session wouldn't start") }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        // Apple's echo cancellation, so less of the loudspeaker reaches the recognizer. Must be on
        // before the format is read and the tap installed (Codex review).
        do { try input.setVoiceProcessingEnabled(true) } catch {
            log.error("voice processing: \(error.localizedDescription)")
        }
        // Talking while muted (ADR-092): voice processing still hears speech with its input
        // muted, and says only that. Claude may then say "You're muted" beside the mic.
        _ = input.setMutedSpeechActivityEventListener { @Sendable event in
            guard event == .started else { return }
            Task { @MainActor in
                log.info("talking while muted")
                TipCenter.shared.fire(.meetingMutedTalk)
            }
        }
        guard tapMic(input) else { return lineLost("no input") }
        // The call's sounds play through this engine, so voice processing cancels them (ADR-075).
        let node = AVAudioPlayerNode()
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: Self.cueFormat)
        // And Claude's voice from the Mac, for the same reason (ADR-082), while that's on.
        var voicePlayer: AVAudioPlayerNode?
        if Self.voiceOnLine {
            let p = AVAudioPlayerNode()
            engine.attach(p)
            engine.connect(p, to: engine.mainMixerNode, format: Self.voiceFormat)
            voicePlayer = p
        }
        engine.prepare()
        do {
            try engine.start()
            cueNode = node
            voiceNode = voicePlayer
        } catch {
            // The line matters more than its sounds: without the players, once more.
            log.error("audio line with sounds: \(error.localizedDescription)")
            engine.stop()
            engine.detach(node)
            if let voicePlayer { engine.detach(voicePlayer) }
            cueNode = nil
            voiceNode = nil
            engine.prepare()
            do {
                try engine.start()
            } catch {
                input.removeTap(onBus: 0)
                tapFormat = nil
                return lineLost("the engine wouldn't start: \(error.localizedDescription)")
            }
        }
        self.engine = engine
        keeper.opened(at: .now)
        lineObserver = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.configurationChanged() }
        }
        log.info("audio line open\(keeper.tries > 0 ? " (try \(keeper.tries))" : "")")
        // Listening was asked for while the line was down: the recognizer starts now.
        if resumeListening, voice.listening, request == nil { startListening() }
        return true
    }

    /// Installs the mic's tap in the input's format now. False when the input has no format
    /// (the hardware is mid-change, or there's no mic).
    private func tapMic(_ input: AVAudioInputNode) -> Bool {
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { return false }
        let feed = feed
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { @Sendable [weak self] buffer, _ in
            // Muted, the audio stops here.
            guard feed.append(buffer) else { return }
            let level = Self.level(of: buffer)
            Task { @MainActor in self?.meter(level) }
        }
        tapFormat = format
        return true
    }

    private func closeLine(_ reason: String) {
        lineSettle?.cancel()
        lineSettle = nil
        guard let engine else { return }
        if let lineObserver { NotificationCenter.default.removeObserver(lineObserver) }
        lineObserver = nil
        // A recognizer handing over its last words (a hold let go) has all its audio already.
        feed.set(nil)
        if !delivering { stopRecognizer() }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        self.engine = nil
        tapFormat = nil
        cueNode = nil
        voiceNode = nil
        level = 0
        // A sentence that was playing on the line stopped with it: the reply moves on (a fresh
        // line, or the session's player, says the next), rather than waiting for an end that
        // won't come.
        if player == nil, let u = playing as? AVSpeechUtterance {
            voiceGen += 1
            playing = nil
            Task { @MainActor [weak self] in self?.finished(u) }
        }
        log.info("audio line closed: \(reason)")
    }

    /// The line went down or wouldn't open (`reason`): it tries again after `LineKeeper`'s
    /// wait, or gives up and says so. Always false, for `openLine`.
    @discardableResult
    private func lineLost(_ reason: String) -> Bool {
        closeLine(reason)
        // Coming back from an interruption: iOS may still have the audio, so the call waits
        // for Resume (`syncLine`) rather than trying on its own.
        if resuming {
            log.error("audio line: \(reason)")
            return false
        }
        switch keeper.lost(at: .now) {
        case .keep:
            return false
        case let .retry(wait):
            log.error("audio line: \(reason); trying again in \(wait) (try \(keeper.tries) of \(LineKeeper.delays.count))")
            lineRetry?.cancel()
            lineRetry = Task { [weak self] in
                try? await Task.sleep(for: wait)
                guard !Task.isCancelled, let self else { return }
                self.lineRetry = nil
                guard self.voice.lineOpen, self.engine == nil else { return }
                self.openLine(resumeListening: true)
            }
        case .giveUp:
            log.error("audio line: \(reason); gave up after \(keeper.tries) tries: the mic is off and the meeting goes on by typing")
            stopRetrying()
            send(.lineFailed)
        }
        return false
    }

    /// The line isn't wanted, or the person starts again: no try waits, and every try is back.
    private func stopRetrying() {
        lineRetry?.cancel()
        lineRetry = nil
        keeper.reset()
    }

    /// The engine's input or output changed under it (a headset, a new sample rate, or the
    /// engine settling just after it started). They come in bursts: act once, a moment later.
    private func configurationChanged() {
        log.info("audio line: configuration changed (running: \(engine?.isRunning ?? false))")
        lineSettle?.cancel()
        lineSettle = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self else { return }
            self.lineSettle = nil
            self.lineChanged()
        }
    }

    /// After a configuration change: a running engine is left alone; a stopped one restarts as
    /// it is (a new engine would set up voice processing again, which changes the configuration
    /// again: ADR-087), its tap following the mic's new format.
    private func lineChanged() {
        guard let engine else { return }
        switch keeper.configurationChanged(running: engine.isRunning, at: .now) {
        case .keep:
            log.info("audio line: still running after the configuration change; left as it is")
        case .giveUp:
            log.error("audio line: the configuration kept changing; gave up after \(keeper.tries) tries")
            closeLine("the configuration kept changing")
            stopRetrying()
            send(.lineFailed)
        case let .retry(wait):
            lineRetry?.cancel()
            lineRetry = Task { [weak self] in
                if wait > .zero { try? await Task.sleep(for: wait) }
                guard !Task.isCancelled, let self else { return }
                self.lineRetry = nil
                self.restartLine()
            }
        }
    }

    /// The same engine, started again after a configuration change stopped it.
    private func restartLine() {
        guard let engine, voice.lineOpen else { return }
        guard !engine.isRunning else { keeper.opened(at: .now); return }
        let input = engine.inputNode
        let now = input.outputFormat(forBus: 0)
        if now != tapFormat {
            input.removeTap(onBus: 0)
            tapFormat = nil
            guard tapMic(input) else { lineLost("no input after a configuration change"); return }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            lineLost("couldn't restart after a configuration change: \(error.localizedDescription)")
            return
        }
        keeper.opened(at: .now)
        log.info("audio line restarted after a configuration change (try \(keeper.tries))")
        // The recognizer was fed by the tap that was replaced: a fresh one if you were talking.
        if voice.listening, !delivering, request != nil { startListening() }
    }

    private func observeSession() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            MainActor.assumeIsolated {
                switch type {
                case .began?: self?.interrupted()
                case .ended?: self?.interruptionEnded(resume: options.contains(.shouldResume))
                default: break
                }
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.routeChanged() }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.mediaReset() }
        })
    }

    private func interrupted() {
        log.info("audio interrupted")
        // iOS has stopped the engine and the session; start them again later from scratch.
        sessionOn = false
        closeLine("iOS took the audio")
        stopRetrying()
        send(.interruptionBegan)
    }

    private func interruptionEnded(resume: Bool) {
        log.info("audio interruption ended, resume: \(resume)")
        resuming = resume
        send(.interruptionEnded(shouldResume: resume))
        resuming = false
    }

    /// Back in front while still paused by an interruption iOS never said had ended (Codex
    /// review): offer Resume rather than waiting for a notification that may not come.
    func foregrounded() {
        guard voice.paused == .interrupted else { return }
        send(.interruptionEnded(shouldResume: false))
    }

    /// You left the app mid-meeting (ADR-083): Claude stops, the mic stops, and the audio goes
    /// back to iOS. Nothing keeps the line open while the meeting waits, so iOS suspends the app.
    func leftApp() {
        send(.appLeft(at: .now))
        guard voice.paused == .away else { return }
        log.info("audio: paused, you left the app")
        deactivate()
    }

    /// The Resume button.
    func resume() {
        resuming = true
        send(.resumeTapped)
        resuming = false
    }

    private func routeChanged() {
        guard sessionOn else { return }
        let headset = Self.headset(in: AVAudioSession.sharedInstance())
        guard headset != voice.headset else { return }
        log.info("audio route: \(headset ?? "the phone")")
        send(.routeChanged(headset: headset))
    }

    /// The audio daemon restarted: every audio object is gone. Start again as after a call.
    private func mediaReset() {
        log.error("audio: media services were reset")
        if let lineObserver { NotificationCenter.default.removeObserver(lineObserver) }
        lineObserver = nil
        stopRetrying()
        lineSettle?.cancel()
        lineSettle = nil
        engine = nil
        tapFormat = nil
        cueNode = nil
        voiceNode = nil
        cuePlayer = nil
        request = nil
        task = nil
        feed.set(nil)
        sessionOn = false
        send(.interruptionBegan)
        interruptionEnded(resume: true)
    }

    // MARK: Listening

    private func startListening() {
        stopRecognizer()
        lastHeard = ""
        if simulated { return }
        guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            log.error("speech: no on-device recognizer for \(Locale.current.identifier)")
            send(.recognizerFailed)
            return
        }
        // A try waiting its turn opens the line (and starts this recognizer then): never sooner,
        // or the wait is skipped and the line flaps again (ADR-087).
        if lineRetry == nil, !voice.lineDown { openLine() }
        // The line is coming back after a wait, or has given up: the recognizer starts when it
        // opens (`openLine`), not as a failure that mutes you.
        guard let engine else {
            if lineRetry == nil, !voice.lineDown { send(.recognizerFailed) }
            return
        }
        engine.inputNode.isVoiceProcessingInputMuted = false
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // Words, made on this phone; the audio never leaves it.
        req.requiresOnDeviceRecognition = true
        req.addsPunctuation = true
        req.taskHint = .dictation
        // The loop's names and words, so "ingredients" isn't heard as "Radians" (B23).
        req.contextualStrings = Array(hears().prefix(100))
        feed.set(req)
        request = req
        delivering = false
        generation += 1
        let run = generation
        task = recognizer.recognitionTask(with: req) { @Sendable [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor in self?.recognized(text, final: final, failed: failed, run: run) }
        }
    }

    private func recognized(_ text: String?, final: Bool, failed: Bool, run: Int) {
        // A restarted recognizer's predecessor can still call back (its cancellation, a late
        // final): only the current run counts (Codex review).
        guard request != nil, run == generation else { return }
        if let text, !text.isEmpty { lastHeard = text }
        if final || (failed && delivering) {
            let said = lastHeard
            stopRecognizer()
            send(.finished(said))
        } else if failed {
            stopRecognizer()
            send(.recognizerFailed)
        } else if let text {
            send(.heard(text))
            // An open mic decides when you've finished: a short pause after the last word.
            if !voice.holding { endAfterPause() }
        }
    }

    private func endAfterPause() {
        pause?.cancel()
        pause = Task { [weak self] in
            try? await Task.sleep(for: Self.endOfUtterance)
            guard !Task.isCancelled, let self, !self.lastHeard.isEmpty, !self.voice.holding else { return }
            self.stopListening(deliver: true)
        }
    }

    private func stopListening(deliver: Bool) {
        pause?.cancel()
        if simulated {
            if deliver { let said = lastHeard; lastHeard = ""; send(.finished(said)) }
            return
        }
        guard request != nil else {
            if deliver { send(.finished(lastHeard)) }
            return
        }
        if deliver {
            // The recognizer hands over its final words, then `recognized` sends them. The line
            // stays up; its audio just stops going to this recognizer.
            delivering = true
            feed.set(nil)
            request?.endAudio()
        } else {
            stopRecognizer()
        }
        level = 0
    }

    private func stopRecognizer() {
        generation += 1
        pause?.cancel()
        feed.set(nil)
        task?.cancel()
        task = nil
        request = nil
        delivering = false
    }

    /// Claude's sentence started to sound: its caption shows now. The first after you spoke is
    /// logged with how long you waited (end of your line to Claude's first sound).
    private func started(_ u: AVSpeechUtterance) {
        guard u === current else { return }
        if let asked = sentenceAskedAt {
            let ms = Int(Date.now.timeIntervalSince(asked) * 1000)
            let source = (sentenceSource ?? meetingVoice.source) == .mac ? "Mac voice" : "iPhone voice"
            voiceLog.info("sentence: \(source), \(ms) ms to sound, \(PhoneLog.said(u.speechString))")
            sentenceAskedAt = nil
        }
        if let sentAt {
            let ms = Int(Date.now.timeIntervalSince(sentAt) * 1000)
            log.info("turn: your line sent → Claude's first sound \(ms) ms (\(self.meetingVoice.source == .mac ? "Mac voice" : "iPhone voice"))")
            self.sentAt = nil
        }
        send(.sentenceStarted)
    }

    // MARK: Dictation

    /// Talking into a box instead of typing (New loop's "What do you want to work on?"): the
    /// call's own mic, on-device recognizer and permission flow (the explainer before iOS asks,
    /// the guide back to Settings when it's off), with each finished stretch of speech going into
    /// the box rather than to Claude. Not during a meeting on this phone: the call has the mic.
    private(set) var dictation: Dictation?
    /// Listening for the box now.
    var dictating: Bool { dictation != nil && voice.mic == .open }
    /// The box's text with what's being heard, live.
    var dictationText: String? { dictation?.text(heard: voice.heard) }

    /// The box's mic button: start listening, after `text` (what's in the box). A tap while the
    /// explainer or guide is pending just asks again.
    func startDictation(after text: String) {
        guard !voice.phoneSpeaks else { return }
        if dictation == nil { dictation = Dictation(base: text) }
        checkPermission()
        if voice.mic == .muted { send(.micTapped) }
        // Fixture runs: a person talking, word by word, and the mic left listening.
        if simulated, voice.mic == .open {
            Task { [weak self] in await self?.simulateDictation("A website for my sister\u{2019}s pottery studio, with a page for her classes.") }
        }
    }

    /// Stops listening and hands back the box's text (what was heard last included), or nil
    /// when nothing was dictating.
    @discardableResult
    func stopDictation() -> String? {
        guard var d = dictation else { return nil }
        d.add(voice.heard)
        dictation = nil
        if voice.mic == .open { send(.micTapped) }
        // Back to how a call finds it: no captions, nothing waiting, the line and session closed.
        send(.ended)
        deactivate()
        return d.text()
    }

    private func simulateDictation(_ text: String) async {
        var heard = ""
        for w in text.split(separator: " ") {
            guard dictating else { return }
            heard += (heard.isEmpty ? "" : " ") + w
            send(.heard(heard))
            meter(Double.random(in: 0.45...0.9))
            try? await Task.sleep(for: .milliseconds(260))
        }
        guard dictating else { return }
        send(.finished(text))
        level = 0.2
    }

    /// The typed line's moment too: "Thinking…" and the wait are measured from it.
    func typed(_ text: String) {
        sentAt = .now
        send(.typed(text))
    }

    private func meter(_ value: Double) {
        // While Claude talks, the mic mostly hears Claude through the speaker: your ring stays
        // still unless you're really talking over it (then `heard` has your words).
        if voice.speaking, voice.heard.isEmpty, !voice.holding {
            level = 0
            return
        }
        // Quick to rise, slow to fall, like a call's level ring.
        level = value > level ? value : level * 0.82 + value * 0.18
    }

    nonisolated private static func level(of buffer: AVAudioPCMBuffer) -> Double {
        guard let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += data[i] * data[i] }
        let rms = sqrt(sum / Float(buffer.frameLength))
        // About -50 dB to -10 dB, as 0...1.
        let db = 20 * log10(max(rms, 0.000_01))
        return Double(min(1, max(0, (db + 50) / 40)))
    }

    // MARK: Speaking

    private func speak(_ sentence: String) {
        // The echo guard hears the corrected words as the voice says them (ADR-111).
        let list = sayAs()
        if voice.sayAs != list { voice.sayAs = list }
        let u = AVSpeechUtterance(string: sentence)
        current = u
        if simulated {
            // Screenshots and the demo video keep a speaker's pace without the synthesizer,
            // which can stall the simulator's main thread for seconds while it loads voices.
            let words = Double(sentence.split(separator: " ").count)
            Task { [weak self] in
                self?.started(u)
                try? await Task.sleep(for: .seconds(0.35 + words * 0.3))
                self?.finished(u)
            }
            return
        }
        activate()
        let first = !midReply
        midReply = true
        // One voice for the whole meeting (ADR-082): the Mac's when it has it at the first
        // sentence (the Voice lab's "always this iPhone's voice" aside, ADR-073), and the phone's
        // from then on only if the Mac's stops coming.
        let choosing = meetingVoice.source == nil
        let phoneAlways = VoicePrefs.load().phoneAlways
        let source = meetingVoice.next(macAvailable: macVoice != nil, phoneAlways: phoneAlways)
        if choosing { logVoiceChoice(source, phoneAlways: phoneAlways) }
        sentenceAskedAt = .now
        sentenceSource = source
        guard source == .mac else { return speakHere(u) }
        // The Mac's voice went away (off its Wi-Fi): the phone's, for the rest of the meeting.
        guard let macVoice else { return switchToPhone(u, why: "the Mac's voice isn't reachable") }
        // This sentence and the next two are asked for now, so each is ready as the one before
        // it ends (the Mac started making them when it said the reply).
        let soon = [sentence] + voice.queue.prefix(2)
        for s in soon { fetch(s, macVoice) }
        trimFetched(keeping: Set(soon))
        let wanted = fetched[sentence]
        let limit = MeetingVoice.wait(firstOfReply: first)
        Task { [weak self] in
            let start = ContinuousClock.now
            var wav = await Self.within(limit, wanted)
            // A request that failed rather than ran late (a dropped connection, the model still
            // loading) is asked again in the time that's left.
            var tries = 0
            while wav == nil, let pause = MeetingVoice.retryAfterEmpty(elapsed: ContinuousClock.now - start, tries: tries, limit: limit) {
                tries += 1
                voiceLog.warn("mac voice: the Mac sent no sound for this sentence after \(MeetingVoice.ms(ContinuousClock.now - start)) (try \(tries)); asking again")
                try? await Task.sleep(for: pause)
                guard let self, u === self.current else { return }
                let again = Task { await macVoice(sentence) }
                self.fetched[sentence] = again
                wav = await Self.within(limit - (ContinuousClock.now - start), again)
            }
            guard let self, u === self.current else { return }
            self.fetched[sentence] = nil
            if let wav, self.play(wav, as: u) { return }
            self.switchToPhone(u, why: wav == nil ? "no sentence in \(limit)" : "couldn't play it")
        }
    }

    /// ADR-084: the meeting's voice, and why (the owner, Nov 1: it changed to the system voice).
    private func logVoiceChoice(_ source: MeetingVoice.Source, phoneAlways: Bool) {
        let why = source == .mac ? "the Mac makes it on this Wi-Fi"
            : phoneAlways ? "the Voice lab says always this iPhone's"
            : "the Mac's voice isn't reachable (away from its Wi-Fi, or an older Mac)"
        var name = "Kokoro"
        if source == .phone {
            if let v = Self.chosenVoice() ?? voiceChoice ?? Self.bestVoice {
                let quality = v.quality == .premium ? "premium" : v.quality == .enhanced ? "enhanced" : "default"
                name = "\(v.name) (\(quality))"
            } else {
                name = "the system default"
            }
        }
        voiceLog.info("voice for this meeting: \(source == .mac ? "Mac" : "iPhone") · \(name): \(why)")
    }

    /// The Mac's voice didn't come: this sentence and the rest of the meeting in the phone's
    /// own, said once in the chat (ADR-082).
    private func switchToPhone(_ u: AVSpeechUtterance, why: String) {
        if meetingVoice.missed() {
            voiceLog.error("voice switched to the iPhone's for the rest of the meeting: \(why)")
            onVoiceSwitched?()
        }
        sentenceSource = .phone
        speakHere(u)
    }

    /// A bridge line (ADR-088): in the meeting's voice, at once or not at all. The Mac's has a
    /// second to arrive (it's usually made ahead); late, the line is dropped rather than said
    /// over Claude's answer, and the meeting's voice never changes because of one.
    private func speakBridge(_ line: String) {
        let u = AVSpeechUtterance(string: line)
        current = u
        if simulated {
            Task { [weak self] in
                self?.started(u)
                try? await Task.sleep(for: .seconds(0.6))
                self?.finished(u)
            }
            return
        }
        activate()
        guard meetingVoice.source == .mac else {
            if meetingVoice.source == .phone { return speakHere(u) }
            return send(.sentenceDone)
        }
        guard let macVoice else { return send(.sentenceDone) }
        fetch(line, macVoice)
        let wanted = fetched[line]
        Task { [weak self] in
            let wav = await Self.within(.seconds(1), wanted)
            guard let self, u === self.current else { return }
            self.fetched[line] = nil
            if let wav, self.play(wav, as: u) { return }
            voiceLog.info("bridge line dropped: not ready in time")
            self.current = nil
            self.send(.sentenceDone)
        }
    }

    /// The phone's own voice, with corrected words said the person's way (ADR-111) and the Mac
    /// voice's names in its IPA (ADR-143). A change makes a new utterance, which becomes the one
    /// the synthesizer's callbacks are matched to.
    private func speakHere(_ asked: AVSpeechUtterance) {
        let said = SaidRight.apply(asked.speechString, sayAs())
        let voice = Self.chosenVoice() ?? voiceChoice ?? Self.bestVoice
        let british = NamesSaid.british(language: voice?.language ?? AVSpeechSynthesisVoice.currentLanguageCode())
        let named = NamesSaid.ranges(in: said, names(), british: british)
        let u: AVSpeechUtterance
        if !named.isEmpty {
            let text = NSMutableAttributedString(string: said)
            for n in named {
                text.addAttribute(NSAttributedString.Key(AVSpeechSynthesisIPANotationAttribute), value: n.ipa, range: n.range)
            }
            u = AVSpeechUtterance(attributedString: text)
            voiceLog.info("names said the Mac's way: \(named.count)")
        } else {
            u = said == asked.speechString ? asked : AVSpeechUtterance(string: said)
        }
        if u !== asked, asked === current { current = u }
        u.voice = voice
        u.rate = Self.speechRate
        u.postUtteranceDelay = 0.12
        synth.speak(u)
    }

    private func fetch(_ sentence: String, _ macVoice: @escaping @Sendable (String) async -> Data?) {
        guard fetched[sentence] == nil else { return }
        fetched[sentence] = Task { await macVoice(sentence) }
    }

    /// A reply cut off leaves sentences nobody will say: those go, never the one about to play or
    /// the two after it (Codex review).
    private func trimFetched(keeping soon: Set<String>) {
        guard fetched.count > 8 else { return }
        for key in fetched.keys where !soon.contains(key) { fetched[key] = nil }
    }

    /// The fetch's answer, or nil once `limit` has passed, whichever comes first. A race, not a
    /// task group: a group waits for its slower child, and the fetch can't be cancelled from
    /// here, so a slow Wi-Fi would hold the fallback (Codex review). The fetch carries on.
    nonisolated private static func within(_ limit: Duration, _ task: Task<Data?, Never>?) async -> Data? {
        guard let task else { return nil }
        let race = FirstAnswer()
        return await withCheckedContinuation { (done: CheckedContinuation<Data?, Never>) in
            Task { race.answer(await task.value, to: done) }
            Task {
                try? await Task.sleep(for: limit)
                race.answer(nil, to: done)
            }
        }
    }

    /// Plays one sentence from the Mac. False when it can't be played.
    private func play(_ wav: Data, as token: AnyObject) -> Bool {
        // On the line when it's running: voice processing then has Claude's voice as what this
        // phone plays and cancels it from the mic (the owner, Nov 1: Claude's "The goals card is
        // up" came back through the loudspeaker as his line). An `AVAudioPlayer` plays outside
        // the engine, where the canceller never hears it.
        if let engine, engine.isRunning, let node = voiceNode, let pcm = SpeechAudio.samples(wav),
           pcm.rate == Self.voiceFormat.sampleRate, !pcm.samples.isEmpty,
           let buf = AVAudioPCMBuffer(pcmFormat: Self.voiceFormat, frameCapacity: AVAudioFrameCount(pcm.samples.count)),
           let out = buf.floatChannelData {
            buf.frameLength = AVAudioFrameCount(pcm.samples.count)
            pcm.samples.withUnsafeBufferPointer { out[0].update(from: $0.baseAddress!, count: pcm.samples.count) }
            voiceGen += 1
            let gen = voiceGen
            node.scheduleBuffer(buf, at: nil, options: .interrupts, completionCallbackType: .dataPlayedBack) { @Sendable [weak self] _ in
                Task { @MainActor in self?.lineVoiceFinished(gen) }
            }
            node.play()
            playing = token
            if let u = token as? AVSpeechUtterance { started(u) }
            return true
        }
        do {
            let p = try AVAudioPlayer(data: wav)
            p.delegate = self
            guard p.play() else { return false }
            player = p
            playing = token
            if let u = token as? AVSpeechUtterance { started(u) }
            return true
        } catch {
            voiceLog.error("mac voice: couldn't play the WAV (\(wav.count) bytes): \(error.localizedDescription)")
            return false
        }
    }

    private func stopPlayer() {
        player?.stop()
        player = nil
        // A sentence on the line: its completion (stopping calls it too) is for a stale one now.
        voiceGen += 1
        voiceNode?.stop()
        playing = nil
    }

    /// The sentence on the line finished playing (or was stopped: then `gen` is stale).
    private func lineVoiceFinished(_ gen: Int) {
        guard gen == voiceGen, player == nil, let token = playing else { return }
        playing = nil
        if let u = token as? AVSpeechUtterance { finished(u) }
    }

    fileprivate func playerFinished(_ p: AVAudioPlayer) {
        guard p === player, let token = playing else { return }
        player = nil
        playing = nil
        if let u = token as? AVSpeechUtterance { finished(u) }
    }

    /// Picks the voice before the first sentence needs it (listing voices can take a moment).
    func prewarm() {
        guard !simulated, voiceChoice == nil else { return }
        Task.detached(priority: .utility) {
            let v = CallAudio.bestVoice
            await MainActor.run { self.voiceChoice = v }
        }
    }

    /// How fast this iPhone's voices read Claude (the Voice lab plays them at the same pace).
    nonisolated static let speechRate = AVSpeechUtteranceDefaultSpeechRate * 1.02

    /// The iPhone voice chosen in the Voice lab (ADR-073), if it's still on this iPhone.
    nonisolated static func chosenVoice() -> AVSpeechSynthesisVoice? {
        VoicePrefs.load().phoneVoice.flatMap(AVSpeechSynthesisVoice.init(identifier:))
    }

    /// An Enhanced or Premium English voice is downloaded (You › Ready for meetings suggests one
    /// when not: the phone's own voice reads Claude away from the Mac's Wi-Fi).
    nonisolated static var hasEnhancedVoice: Bool {
        AVSpeechSynthesisVoice.speechVoices().contains { $0.language.hasPrefix("en") && $0.quality != .default }
    }

    /// The best English voice on this phone: premium, then enhanced, then the default.
    nonisolated static let bestVoice: AVSpeechSynthesisVoice? = {
        let lang = Locale.current.language.languageCode?.identifier == "en" ? Locale.current.identifier.replacingOccurrences(of: "_", with: "-") : "en-US"
        let english = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("en") }
        let ranked = english.sorted { a, b in
            if a.quality != b.quality { return a.quality.rawValue > b.quality.rawValue }
            return (a.language == lang ? 0 : 1) < (b.language == lang ? 0 : 1)
        }
        return ranked.first(where: { $0.quality != .default }) ?? AVSpeechSynthesisVoice(language: lang) ?? ranked.first
    }()

    fileprivate func finished(_ u: AVSpeechUtterance) {
        // Only the sentence being said now moves things on; a cut-off one already did.
        guard u === current else { return }
        current = nil
        send(.sentenceDone)
        if !voice.speaking { midReply = false; settleEcho() }
    }

    /// A moment after Claude goes quiet, what the mic hears is the person again.
    private func settleEcho() {
        settle?.cancel()
        settle = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.send(.echoSettled)
        }
    }

    // MARK: The demo's voice

    /// For a screenshot: the mic open, part of a sentence heard.
    func pretend(heard: String) {
        guard simulated else { return }
        if voice.mic == .muted { send(.micTapped) }
        send(.heard(heard))
        level = 0.62
    }

    /// Plays a person saying `text` into the mic: words appear as they would, then it's sent.
    /// `wobble`: now and then a partial drops its last word for a moment, as the real recognizer's do.
    func simulate(_ text: String, holding: Bool = false, wobble: Bool = false) async {
        guard simulated else { return }
        if holding { send(.holdBegan) } else if voice.mic == .muted { send(.micTapped) }
        let words = text.split(separator: " ")
        var heard = ""
        for (i, w) in words.enumerated() {
            if wobble, i % 4 == 3, let cut = heard.split(separator: " ").dropLast().joined(separator: " ") as String?, !cut.isEmpty {
                send(.heard(cut))
                try? await Task.sleep(for: .milliseconds(120))
            }
            heard += (heard.isEmpty ? "" : " ") + w
            lastHeard = heard
            send(.heard(heard))
            meter(Double.random(in: 0.45...0.9))
            try? await Task.sleep(for: .milliseconds(230))
        }
        meter(0.1)
        try? await Task.sleep(for: .milliseconds(400))
        lastHeard = text
        if holding { send(.holdEnded) } else { send(.finished(text)) }
        level = 0
    }
}

extension CallAudio: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) {
        nonisolated(unsafe) let u = u
        Task { @MainActor in self.started(u) }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        nonisolated(unsafe) let u = u
        Task { @MainActor in self.finished(u) }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        nonisolated(unsafe) let u = u
        Task { @MainActor in self.finished(u) }
    }
}

extension CallAudio: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully: Bool) {
        nonisolated(unsafe) let p = p
        Task { @MainActor in self.playerFinished(p) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ p: AVAudioPlayer, error: Error?) {
        nonisolated(unsafe) let p = p
        Task { @MainActor in self.playerFinished(p) }
    }
}

/// Resumes a continuation once, with whichever answer comes first.
private final class FirstAnswer: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func answer(_ value: Data?, to c: CheckedContinuation<Data?, Never>) {
        let first = lock.withLock { () -> Bool in
            defer { done = true }
            return !done
        }
        if first { c.resume(returning: value) }
    }
}

/// The line's audio on its way to the recognizer, from the audio thread. Holds the current
/// request, or none while muted, behind a lock.
private final class Feed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?

    func set(_ r: SFSpeechAudioBufferRecognitionRequest?) {
        lock.withLock { request = r }
    }

    /// Hands a buffer to the recognizer; false when nothing is listening (muted).
    func append(_ buffer: AVAudioPCMBuffer) -> Bool {
        guard let r = lock.withLock({ request }) else { return false }
        r.append(buffer)
        return true
    }
}
