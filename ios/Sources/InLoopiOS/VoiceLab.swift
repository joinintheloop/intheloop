import AVFoundation
import InLoopKit
import SwiftUI

/// You › Developer: screens for judging options side by side (ADR-073). Quiet, at the bottom of
/// You; nothing here changes a loop.
struct DeveloperView: View {
    /// ADR-086: the phone's log may hold what was said (off: lengths, ids and timing only).
    @State private var detailedLogs = PhoneLog.shared.detailed

    var body: some View {
        List {
            Section {
                NavigationLink { VoiceLabView() } label: {
                    SettingsRow(glyph: .voice, title: "Voice lab",
                                subtitle: "Every voice Claude could use here, side by side")
                }
                .youRow()
                .accessibilityIdentifier("developer-voicelab")
            } header: { YouSectionHeader("Judge the options") } footer: {
                Text("For trying things out. Nothing here changes your loops.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
            Section {
                Toggle(isOn: $detailedLogs) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Detailed meeting logs").font(.body).foregroundStyle(Theme.ink)
                        Text("Include what you and Claude said")
                            .font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }
                .tint(Theme.pine)
                .youRow()
                .accessibilityIdentifier("developer-detailed-logs")
                .onChange(of: detailedLogs) { _, on in
                    PhoneLog.shared.detailed = on
                    PhoneLog.shared.log(.info, .app, "detailed meeting logs \(on ? "on" : "off")")
                }
            } header: { YouSectionHeader("Debugging") } footer: {
                Text("This iPhone keeps a log of its meetings and sends it to your Mac, where it stays (phone.log), so problems can be looked into afterwards. It holds timings and lengths, never the words, unless this is on.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
        .youList()
        .navigationTitle("Developer")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The Voice lab (ADR-073): the same three lines in every voice a meeting on this iPhone could
/// use (the Mac's natural voices, this iPhone's own, a Personal Voice), each with Play, a score
/// from 1 to 5 and "Use this voice". Scores stay on this iPhone and go to the Mac (`voice:rate`).
struct VoiceLabView: View {
    @Environment(AppModel.self) private var model
    @State private var player = VoiceLabPlayer()
    @State private var prefs = VoicePrefs.load()
    @State private var phone = PhoneVoices.empty
    @State private var personal = AVSpeechSynthesizer.personalVoiceAuthorizationStatus
    @Environment(\.scenePhase) private var phase

    /// A call is on (open, or minimized to Today): its audio session isn't the lab's to change
    /// (Codex review).
    private var inCall: Bool { model.meetingOpen || model.inCallOnPhone }

    private var lines: [String] { VoiceLab.lines(name: model.youSettings?.me.name) }

    /// The Mac's voices play here: it says `voice-lab` and it's on this Wi-Fi.
    private var macVoicesHere: Bool {
        model.state.capabilities?.contains("voice-lab") == true && model.state.connection.route == .lan
    }

    var body: some View {
        List {
            Section {
                SampleLines(lines: lines, playing: player.line)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            } header: {
                Text("The same three lines in every voice. Play them, score each from 1 to 5, and choose the one Claude speaks with in meetings on this iPhone.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).textCase(nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 6)
            }

            if inCall {
                Section {
                    Text("A meeting is on. The voices play here after it.")
                        .font(.subheadline).foregroundStyle(Theme.amberInk)
                        .youRow()
                }
            }

            macSection
            phoneSection
            personalSection
        }
        .youList()
        .navigationTitle("Voice lab")
        .navigationBarTitleDisplayMode(.inline)
        .settingsFresh()
        .task { await reloadVoices() }
        // Back from Settings with a voice downloaded or Personal Voice allowed (Codex review).
        .onChange(of: phase) { _, now in if now == .active { Task { await reloadVoices() } } }
        .onReceive(NotificationCenter.default.publisher(for: AVSpeechSynthesizer.availableVoicesDidChangeNotification)) { _ in
            Task { await reloadVoices() }
        }
        .onChange(of: inCall) { _, on in if on { player.stop(release: false) } }
        .onDisappear { player.stop() }
        .sensoryFeedback(.selection, trigger: prefs)
    }

    // MARK: The Mac's voices

    @ViewBuilder private var macSection: some View {
        let voices = (model.youSettings?.voice.voices ?? []).filter { $0.id != "mac" }
        Section {
            if !macVoicesHere {
                Text(macUnavailable)
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 4)
                    .youRow()
            } else if voices.isEmpty {
                Text("Your Mac hasn\u{2019}t listed its voices yet.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).youRow()
            } else {
                ForEach(voices) { v in
                    let option = VoiceLab.option(.mac, v.id)
                    VoiceOptionRow(
                        option: option, name: v.name, detail: macDetail(v.blurb, option),
                        state: state(option), rating: prefs.ratings[option],
                        use: !prefs.phoneAlways && model.youSettings?.voice.claude == v.id ? .inUse : .available,
                        disabled: inCall,
                        play: { playMac(option, voice: v.id) },
                        rate: { rate(option, kind: .mac, name: v.name, $0) },
                        choose: { chooseMac(v.id) })
                }
            }
        } header: {
            YouSectionHeader("On \(model.macName)")
        } footer: {
            if macVoicesHere {
                Text("Made on your Mac and sent over the Wi-Fi, as in a meeting. The time is how long the first line took to arrive.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }

    private var macUnavailable: String {
        if model.state.capabilities?.contains("voice-lab") != true, model.online {
            return "Update In the Loop on your Mac to hear its voices here."
        }
        return "Your Mac\u{2019}s voices play here when this iPhone is on the same Wi-Fi as your Mac."
    }

    private func macDetail(_ blurb: String, _ option: String) -> String {
        guard let ms = prefs.firstMs[option] else { return blurb }
        return "\(blurb) \u{B7} first line in \(ms.formatted()) ms"
    }

    // MARK: This iPhone's voices

    @ViewBuilder private var phoneSection: some View {
        Section {
            ForEach(phone.iphone) { v in
                let option = VoiceLab.option(.iphone, v.id)
                VoiceOptionRow(
                    option: option, name: v.name, detail: v.detail,
                    state: state(option), rating: prefs.ratings[option], use: phoneUse(v.id),
                    disabled: inCall,
                    play: { player.playHere(option, voice: v.id, lines: lines) },
                    rate: { rate(option, kind: .iphone, name: v.name, $0) },
                    choose: { choosePhone(v.id) })
            }
            if phone.loaded && phone.iphone.isEmpty {
                Text("This iPhone has no voices for your language.").font(.subheadline).foregroundStyle(Theme.ink2).youRow()
            }
        } header: {
            YouSectionHeader("On this iPhone")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text("Made on this iPhone, so they work away from home too. The one marked \u{201C}Away from home\u{201D} reads when your Mac can\u{2019}t.")
                if phone.loaded && !phone.hasBetter {
                    Text("Better voices are free to download: Settings \u{203A} Accessibility \u{203A} Spoken Content \u{203A} Voices \u{203A} English, then an Enhanced or Premium one. Come back here and they\u{2019}re listed.")
                        .foregroundStyle(Theme.amberInk)
                }
            }
            .font(.footnote).foregroundStyle(Theme.ink3)
        }
    }

    private func phoneUse(_ id: String) -> VoiceOptionRow.Use {
        if prefs.phoneAlways, prefs.phoneVoice == id { return .inUse }
        if !prefs.phoneAlways, (prefs.phoneVoice ?? phone.automatic) == id { return .awayFromHome }
        return .available
    }

    // MARK: Personal Voice

    @ViewBuilder private var personalSection: some View {
        Section {
            switch personal {
            case .authorized where phone.personal.isEmpty:
                Text("Allowed, but there\u{2019}s no Personal Voice on this iPhone yet. Make one in Settings \u{203A} Accessibility \u{203A} Personal Voice.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).youRow()
            case .authorized:
                ForEach(phone.personal) { v in
                    let option = VoiceLab.option(.personal, v.id)
                    VoiceOptionRow(
                        option: option, name: v.name, detail: "Your Personal Voice",
                        state: state(option), rating: prefs.ratings[option], use: phoneUse(v.id),
                        disabled: inCall,
                        play: { player.playHere(option, voice: v.id, lines: lines) },
                        rate: { rate(option, kind: .personal, name: v.name, $0) },
                        choose: { choosePhone(v.id) })
                }
            case .notDetermined:
                VStack(alignment: .leading, spacing: 10) {
                    Text("If you\u{2019}ve made a Personal Voice, Claude can try speaking in it. iOS asks first.")
                        .font(.subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Allow Personal Voice") { Task { await askPersonal() } }
                        .buttonStyle(.bordered).tint(Theme.pine)
                        .accessibilityIdentifier("lab-personal-allow")
                }
                .padding(.vertical, 4)
                .youRow()
            case .denied:
                Text("Not allowed. Turn it on in Settings \u{203A} Accessibility \u{203A} Personal Voice \u{203A} Allow Apps to Request to Use.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).youRow()
            default:
                Text("This iPhone can\u{2019}t use a Personal Voice.")
                    .font(.subheadline).foregroundStyle(Theme.ink2).youRow()
            }
        } header: { YouSectionHeader("Personal Voice") }
    }

    private func askPersonal() async {
        personal = await SystemCallback.value { done in AVSpeechSynthesizer.requestPersonalVoiceAuthorization(completionHandler: done) }
        await reloadVoices()
    }

    private func reloadVoices() async {
        personal = AVSpeechSynthesizer.personalVoiceAuthorizationStatus
        phone = await Task.detached(priority: .userInitiated) { PhoneVoices.current() }.value
    }

    // MARK: Actions

    private func state(_ option: String) -> VoiceOptionRow.PlayState {
        if player.waiting == option { return .waiting }
        if player.playing == option { return .playing }
        if let problem = player.problems[option] { return .problem(problem) }
        return .idle
    }

    private func playMac(_ option: String, voice: String) {
        guard let transport = model.transport else { return }
        player.playMac(option, voice: voice, lines: lines, via: transport) { ms in
            prefs = VoicePrefs.load()
            prefs.firstMs[option] = ms
            prefs.save()
        }
    }

    private func rate(_ option: String, kind: VoiceLab.Kind, name: String, _ stars: Int) {
        prefs.rate(option, stars)
        prefs.save()
        guard model.state.capabilities?.contains("voice-lab") == true else { return }
        var score: [String: JSONValue] = ["option": .string(option), "kind": .string(kind.rawValue),
                                          "name": .string(String(name.prefix(80))), "rating": .number(Double(stars))]
        if let ms = prefs.firstMs[option] { score["firstMs"] = .number(Double(ms)) }
        // Kept here either way; the Mac's copy is for judging across phones and days.
        Task { _ = await model.ask(PhoneMethod.voiceRate, [.object(score)]) }
    }

    private func chooseMac(_ id: String) {
        prefs.useMacVoice()
        prefs.save()
        Task { await model.edit(PhoneMethod.voiceSet, [["claude": .string(id)]]) }
    }

    private func choosePhone(_ id: String) {
        prefs.usePhoneVoice(id)
        prefs.save()
    }
}

/// The three lines, with the one playing now lit.
private struct SampleLines: View {
    let lines: [String]
    let playing: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(i + 1)").font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(playing == i ? Theme.onPine : Theme.pine)
                        .frame(width: 20, height: 20)
                        .background(playing == i ? Theme.pine : Theme.pineSoft, in: .circle)
                    Text("\u{201C}\(line)\u{201D}")
                        .font(Theme.serif(.callout))
                        .foregroundStyle(playing == i ? Theme.ink : Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .animation(.easeOut(duration: 0.2), value: playing)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// One voice: its name, what it is, Play, a score and "Use this voice".
struct VoiceOptionRow: View {
    enum PlayState: Equatable { case idle, waiting, playing, problem(String) }
    enum Use { case available, inUse, awayFromHome }

    let option: String
    let name: String
    let detail: String
    let state: PlayState
    let rating: Int?
    let use: Use
    let disabled: Bool
    let play: () -> Void
    let rate: (Int) -> Void
    let choose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(name).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                        if use == .awayFromHome { tag("Away from home", Theme.amberInk, Theme.amberSoft) }
                    }
                    Text(detail).font(.subheadline).foregroundStyle(Theme.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                playButton
            }
            if case let .problem(why) = state {
                Text(why).font(.footnote).foregroundStyle(Theme.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                stars
                Spacer(minLength: 8)
                if use == .inUse {
                    Label("In use", systemImage: "checkmark")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                        .accessibilityIdentifier("lab-inuse-\(option)")
                } else {
                    Button("Use this voice", action: choose)
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.borderless).tint(Theme.pine)
                        .accessibilityIdentifier("lab-use-\(option)")
                        .accessibilityLabel("Use \(name)")
                }
            }
        }
        .padding(.vertical, 6)
        .youRow()
    }

    private func tag(_ text: String, _ ink: Color, _ fill: Color) -> some View {
        Text(text).font(.caption2.weight(.semibold)).foregroundStyle(ink)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(fill, in: .capsule)
    }

    private var playButton: some View {
        Button(action: play) {
            ZStack {
                Circle().fill(state == .playing ? Theme.pine : Theme.pineSoft)
                switch state {
                case .waiting: ProgressView().controlSize(.small).tint(Theme.pine)
                case .playing: Image(systemName: "stop.fill").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.onPine)
                default: Image(systemName: "play.fill").font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.pine).offset(x: 1)
                }
            }
            .frame(width: 40, height: 40)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1)
        .accessibilityLabel(state == .playing || state == .waiting ? "Stop \(name)" : "Play \(name)")
        .accessibilityIdentifier("lab-play-\(option)")
    }

    private var stars: some View {
        HStack(spacing: 2) {
            ForEach(1...5, id: \.self) { n in
                Button { rate(n) } label: {
                    Image(systemName: n <= (rating ?? 0) ? "star.fill" : "star")
                        .font(.system(size: 17))
                        .foregroundStyle(n <= (rating ?? 0) ? Theme.amber : Theme.ink3.opacity(0.6))
                        .frame(width: 30, height: 30)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(n) of 5 for \(name)")
                .accessibilityAddTraits(n == rating ? [.isSelected] : [])
                .accessibilityIdentifier("lab-rate-\(option)-\(n)")
            }
        }
    }
}

/// This iPhone's voices for the person's language: the default and every Enhanced or Premium one
/// installed, and any Personal Voice it may use.
struct PhoneVoices: Sendable {
    struct Voice: Identifiable, Sendable {
        let id: String
        let name: String
        let detail: String
    }

    var iphone: [Voice]
    var personal: [Voice]
    /// An Enhanced or Premium voice is installed for the language.
    var hasBetter: Bool
    /// The voice a meeting reads with when none was chosen (`CallAudio.bestVoice`).
    var automatic: String?
    var loaded: Bool

    static let empty = PhoneVoices(iphone: [], personal: [], hasBetter: true, automatic: nil, loaded: false)

    static func current() -> PhoneVoices {
        let all = AVSpeechSynthesisVoice.speechVoices()
        let lang = Locale.current.language.languageCode?.identifier ?? "en"
        let mine = all.filter { $0.language.hasPrefix(lang) && !$0.voiceTraits.contains(.isPersonalVoice) && !$0.voiceTraits.contains(.isNoveltyVoice) }
        let better = mine.filter { $0.quality != .default }
            .sorted { $0.quality.rawValue != $1.quality.rawValue ? $0.quality.rawValue > $1.quality.rawValue : $0.name < $1.name }
        var list: [Voice] = []
        if let d = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode()) {
            list.append(Voice(id: d.identifier, name: d.name, detail: "The default \u{B7} \(d.language)"))
        }
        for v in better where !list.contains(where: { $0.id == v.identifier }) {
            list.append(Voice(id: v.identifier, name: v.name, detail: "\(v.quality == .premium ? "Premium" : "Enhanced") \u{B7} \(v.language)"))
        }
        let personal = all.filter { $0.voiceTraits.contains(.isPersonalVoice) }
            .map { Voice(id: $0.identifier, name: $0.name, detail: $0.language) }
        return PhoneVoices(iphone: list, personal: personal, hasBetter: !better.isEmpty,
                           automatic: CallAudio.bestVoice?.identifier, loaded: true)
    }
}

/// Plays the lines in one voice at a time: the Mac's, fetched a line ahead, or this iPhone's.
@MainActor @Observable final class VoiceLabPlayer {
    private(set) var playing: String?
    /// Waiting on the Mac for the first line.
    private(set) var waiting: String?
    /// The line sounding now (0…2).
    private(set) var line: Int?
    private(set) var problems: [String: String] = [:]

    @ObservationIgnored private var task: Task<Void, Never>?
    /// The Mac's next lines, being fetched while one plays.
    @ObservationIgnored private var prefetch: [Task<Data?, Never>] = []
    @ObservationIgnored private let synth = AVSpeechSynthesizer()
    @ObservationIgnored private var player: AVAudioPlayer?
    /// The lab holds the audio session (and so has paused other apps' audio).
    @ObservationIgnored private var holding = false

    /// Stops what's playing; tapping the one playing stops it too. `release`: hand the audio
    /// back to other apps (not when a call has just taken it).
    func stop(release: Bool = true) {
        task?.cancel()
        task = nil
        for t in prefetch { t.cancel() }
        prefetch = []
        synth.stopSpeaking(at: .immediate)
        player?.stop()
        player = nil
        playing = nil
        waiting = nil
        line = nil
        if release { deactivate() } else { holding = false }
    }

    func playMac(_ option: String, voice: String, lines: [String], via transport: any MacTransport, measured: @escaping (Int) -> Void) {
        if toggledOff(option) { return }
        waiting = option
        problems[option] = nil
        task = Task { [weak self] in
            let asked = Date()
            do {
                let first = try await transport.labSpeech(lines[0], voice: voice)
                guard let self, !Task.isCancelled else { return }
                measured(Int(Date().timeIntervalSince(asked) * 1000))
                // The next lines are made while this one plays, one after another, as in a meeting.
                let second = Task { try? await transport.labSpeech(lines[1], voice: voice) }
                let third = Task { _ = await second.value; return try? await transport.labSpeech(lines[2], voice: voice) }
                self.prefetch = [second, third]
                self.waiting = nil
                self.playing = option
                self.activate()
                await self.play(first, line: 0)
                for (i, next) in [second, third].enumerated() {
                    // Stopped while it was still coming: it never plays (Codex review).
                    guard !Task.isCancelled, let wav = await next.value, !Task.isCancelled else { break }
                    await self.play(wav, line: i + 1)
                }
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.problems[option] = Self.message(error)
            }
            self?.finished(option)
        }
    }

    func playHere(_ option: String, voice id: String, lines: [String]) {
        if toggledOff(option) { return }
        problems[option] = nil
        playing = option
        activate()
        let voice = AVSpeechSynthesisVoice(identifier: id)
        task = Task { [weak self] in
            for (i, text) in lines.enumerated() {
                guard let self, !Task.isCancelled else { return }
                let u = AVSpeechUtterance(string: text)
                u.voice = voice
                u.rate = CallAudio.speechRate
                self.line = i
                self.synth.speak(u)
                try? await Task.sleep(for: .milliseconds(250))
                while self.synth.isSpeaking, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(80)) }
                try? await Task.sleep(for: .milliseconds(150))
            }
            self?.finished(option)
        }
    }

    private func toggledOff(_ option: String) -> Bool {
        let was = playing == option || waiting == option
        stop()
        return was
    }

    private func play(_ wav: Data, line: Int) async {
        guard !Task.isCancelled, let p = try? AVAudioPlayer(data: wav) else { return }
        player = p
        self.line = line
        guard p.play() else { return }
        while p.isPlaying, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(80)) }
        try? await Task.sleep(for: .milliseconds(150))
    }

    private func finished(_ option: String) {
        guard playing == option || waiting == option else { return }
        playing = nil
        waiting = nil
        line = nil
        player = nil
        prefetch = []
        deactivate()
    }

    /// Plays like spoken audio, even with the ring switch on silent (it's what you came to hear).
    private func activate() {
        let s = AVAudioSession.sharedInstance()
        try? s.setCategory(.playback, mode: .spokenAudio)
        try? s.setActive(true)
        holding = true
    }

    /// Done: other apps' audio may carry on (Codex review).
    private func deactivate() {
        guard holding else { return }
        holding = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private static func message(_ error: Error) -> String {
        switch error as? TransportError {
        case let .badResponse(m)?, let .unreachable(m)?: m
        case .unpaired?: "This iPhone isn\u{2019}t paired with your Mac."
        default: "Your Mac didn\u{2019}t answer."
        }
    }
}
