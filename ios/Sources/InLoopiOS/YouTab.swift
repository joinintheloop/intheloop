import InLoopKit
import SwiftUI

/// The You tab (ADR-067, docs/phone/PARITY.md phase D): Settings, as on the Mac, from the
/// `settings` snapshot. About me, what Claude remembers, the meeting voice, your Mac and
/// Connect, and About. Edits wait on this iPhone for a sleeping Mac (SettingsEdits.swift);
/// what can't wait says it needs the Mac. Grouped like iOS Settings, in the app's own colours.
struct YouTab: View {
    @Environment(AppModel.self) private var model
    /// A screen opened at launch, for screenshots.
    @State private var opened: YouScreen? = YouLaunch.current.screen

    var body: some View {
        ScrollViewReader { proxy in list.task {
            // Fixture screenshots (INLOOP_SCROLL=bottom): down to the rows at the foot.
            guard model.launch.scrollToEnd else { return }
            try? await Task.sleep(for: .seconds(1.5))
            proxy.scrollTo("call-sounds", anchor: .center)
        } }
    }

    private var list: some View {
        List {
            Section {
                YouHeader()
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            if let line = AwayLine(model: model) {
                Section { line.youRow() }
            }
            ForEach(model.edits.refused.filter { $0.method != PhoneMethod.aboutMeSet }) { item in
                Section { RefusedRow(item: item).youRow() }
            }
            youSection
            // ADR-070: what a meeting on this iPhone needs from iOS, set up before one starts.
            Section {
                NavigationLink { ReadyForMeetingsView() } label: {
                    SettingsRow(glyph: .phone, title: "Ready for meetings",
                                subtitle: model.readiness.ready ? nil : readyLine,
                                value: model.readiness.ready ? "Ready" : nil)
                }
                .youRow()
                .accessibilityIdentifier("you-ready")
                CallSoundsRow().id("call-sounds")
                // ADR-081: a screenshot into the meeting, and the meeting in a small window.
                NavigationLink { ScreenSetupView() } label: {
                    SettingsRow(glyph: .screen, title: ScreenWords.title, subtitle: "One press sends a screenshot")
                }
                .youRow()
                .accessibilityIdentifier("you-screen")
                PiPRow().youRow()
            } header: { YouSectionHeader("Meetings on this iPhone") }
            Section {
                NavigationLink { MacSettingsView() } label: {
                    SettingsRow(glyph: .mac, title: model.macName, subtitle: model.routeLine)
                }
                .youRow()
            } header: { YouSectionHeader("Devices") }
            Section {
                TipsRow()
                NavigationLink { AboutAppView() } label: {
                    SettingsRow(glyph: .about, title: "About In the Loop", value: AppVersion.short)
                }
                .youRow()
            } footer: {
                Label {
                    Text(AppVersion.privacy)
                } icon: {
                    GlyphView(glyph: .privacy, size: 14, tint: Theme.ink3)
                }
                .font(.footnote).foregroundStyle(Theme.ink3)
                .padding(.top, 6)
            }
            // ADR-073: screens for judging options, quiet, at the very bottom.
            Section {
                NavigationLink { DeveloperView() } label: {
                    Text("Developer").font(.subheadline).foregroundStyle(Theme.ink3)
                }
                .youRow()
                .accessibilityIdentifier("you-developer")
            }
        }
        .youList()
        .navigationTitle("You")
        // The header is the title, as Today's is (the tab shell's convention); pushed screens
        // get the bar back.
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await model.refreshAll(); await model.refresh(.settings); await model.outer.refresh(model) }
        .settingsFresh()
        // Again once Today says this Mac sorts brain dumps (its capabilities can come after).
        .task(id: "\(model.online)-\(model.outer.supported(model))") { await model.outer.refresh(model) }
        .navigationDestination(item: $opened) { $0.view }
        .navigationDestination(isPresented: Binding(get: { model.readyPageOpen }, set: { model.readyPageOpen = $0 })) {
            ReadyForMeetingsView()
        }
    }

    private var readyLine: String {
        switch model.readiness.next {
        case .talk: ""
        case .ask: "Allow the mic once, before your first meeting"
        case .settings: "The mic is off in Settings"
        case .restricted: "Blocked by a restriction"
        }
    }

    @ViewBuilder private var youSection: some View {
        if let s = model.youSettings {
            Section {
                NavigationLink { AboutMeView() } label: {
                    SettingsRow(glyph: .me, title: "About me", subtitle: preview(s.aboutMe),
                                waiting: model.edits.pending(PhoneMethod.aboutMeSet))
                }
                .youRow()
                NavigationLink { MemoriesView() } label: {
                    SettingsRow(glyph: .remembers, title: "What Claude remembers",
                                subtitle: s.memories.isEmpty ? "Nothing yet" : nil,
                                value: s.memories.isEmpty ? nil : "\(s.memories.count)",
                                waiting: model.edits.pending(PhoneMethod.memoryChange))
                }
                .youRow()
            } header: { YouSectionHeader("You") }
            // ADR-069: brain dumps, beside what Claude knows about you.
            OuterLoopSection()
            Section {
                NavigationLink { VoiceSettingsView() } label: {
                    SettingsRow(glyph: .voice, title: "Voice", subtitle: VoiceSettingsView.summary(s.voice),
                                waiting: model.edits.pending(PhoneMethod.voiceSet))
                }
                .youRow()
                // ADR-076: only from a Mac that offers the choice.
                if let hosts = s.voice.hosts, !hosts.isEmpty {
                    NavigationLink { HostSettingsView() } label: {
                        SettingsRow(glyph: .host, title: "Who hosts",
                                    subtitle: HostSettingsView.summary(s.voice),
                                    waiting: model.edits.pending(PhoneMethod.voiceSet))
                    }
                    .youRow()
                }
            } header: { YouSectionHeader("Meetings on your Mac") }
        } else {
            Section {
                SettingsUnavailable().youRow()
            } header: { YouSectionHeader("You") }
            OuterLoopSection()
        }
    }

    private func preview(_ text: String) -> String {
        let t = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return t.isEmpty ? "Tell Claude who you are" : t
    }
}

/// No Settings yet: why, honestly, and what to do about it.
struct SettingsUnavailable: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            if model.online && supported {
                ProgressView().frame(width: 30, height: 30)
            } else {
                GlyphTile(.mac)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(detail).font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    /// Nil from a Mac that hasn't said (an older one, or before Today arrives): try anyway.
    private var supported: Bool { model.state.capabilities.map { $0.contains("settings") } ?? true }

    private var title: String {
        if !supported { return "Your Mac needs an update" }
        return model.online ? "Asking \(model.macName)\u{2026}" : "Needs your Mac"
    }

    private var detail: String {
        if !supported { return "Update In the Loop on \(model.macName) to see About me, what Claude remembers and the voice here." }
        if model.online { return "About me, what Claude remembers and the voice come from your Mac." }
        return "About me, what Claude remembers and the voice show here once \(model.macName) answers. Open In the Loop on it, then pull to refresh."
    }
}

/// The Mac is away: what's on screen is what it last sent, and changes wait.
struct AwayLine: View {
    let model: AppModel

    init?(model: AppModel) {
        guard !model.online, model.isPaired else { return nil }
        self.model = model
    }

    var body: some View {
        // ADR-074: which case it is; the row opens what fixes it.
        if let advice = model.reach {
            ReachButton(identifier: "you-reach") { row(advice.headline, symbol: advice.symbol, more: true) }
        } else {
            row(model.routeLine, symbol: "moon.zzz.fill", more: false)
        }
    }

    private func row(_ title: String, symbol: String, more: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol).font(.body).foregroundStyle(Theme.amberInk).frame(width: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(detail).font(.footnote).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if more { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        guard let got = model.state.settings?.receivedAt else {
            return "Changes you make here wait on this iPhone and go when it answers."
        }
        return "Showing what it sent \(Words.ago(got, now: model.now)). Changes you make wait on this iPhone and go when it answers."
    }
}

/// A change the Mac said no to, in its words, until the person has read it.
struct RefusedRow: View {
    @Environment(AppModel.self) private var model
    let item: OutboxItem

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.red).font(.body).frame(width: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(what).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(item.message ?? "Your Mac couldn't do that.").font(.footnote).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            Button("OK") { Task { await model.edits.remove(item.id) } }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.borderless)
        }
        .padding(.vertical, 4)
    }

    private var what: String {
        switch item.method {
        case PhoneMethod.memoryChange: "A change to what Claude remembers didn\u{2019}t go through"
        case PhoneMethod.voiceSet: "A change to the voice didn\u{2019}t go through"
        default: "A change didn\u{2019}t go through"
        }
    }
}

/// The app's version and the line about privacy, for the tab's foot and About.
enum AppVersion {
    static var short: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0" }
    static var build: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1" }
    static var commit: String? {
        guard let c = Bundle.main.object(forInfoDictionaryKey: "InLoopGitCommit") as? String, !c.isEmpty, c != "dev" else { return nil }
        return String(c.prefix(7))
    }
    static let privacy = "Your work stays on your Mac; Connect is end-to-end encrypted."
}

/// The You tab's screens, for opening one at launch.
enum YouScreen: String, Hashable, Identifiable {
    case aboutMe = "aboutme", memories, voice, host, mac, about, licence, developer, voiceLab = "voicelab", screen
    var id: String { rawValue }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .aboutMe: AboutMeView()
        case .memories: MemoriesView()
        case .voice: VoiceSettingsView()
        case .host: HostSettingsView()
        case .mac: MacSettingsView()
        case .about: AboutAppView()
        case .licence: LicenceView(font: "Fraunces")
        case .developer: DeveloperView()
        case .voiceLab: VoiceLabView()
        case .screen: ScreenSetupView()
        }
    }
}

/// Screenshots of the You tab (fixtures only): `INLOOP_YOU=<screen>[,<demo>]` opens a screen,
/// and the demo makes changes first. `waiting` (with `INLOOP_MAC=asleep`): a forgotten memory, a
/// loop kept out and a new voice, all waiting for the Mac. `conflict`: an About me edit the Mac
/// refuses because About me changed there.
struct YouLaunch {
    var screen: YouScreen?
    var demo: String?

    static let current: YouLaunch = {
        let raw = ProcessInfo.processInfo.environment["INLOOP_YOU"] ?? UserDefaults.standard.string(forKey: "INLOOP_YOU") ?? ""
        let parts = raw.split(separator: ",").map(String.init)
        return YouLaunch(screen: parts.first.flatMap(YouScreen.init(rawValue:)), demo: parts.dropFirst().first)
    }()

    @MainActor private static var ran = false

    /// The demo's changes, once per launch.
    @MainActor static func runOnce(_ model: AppModel) async {
        guard model.launch.fixtures, !ran, let demo = current.demo else { return }
        ran = true
        await run(demo, model)
    }

    @MainActor static func run(_ demo: String, _ model: AppModel) async {
        // The snapshot first: from the fixture Mac, or the cache when it's asleep.
        for _ in 0..<60 where model.state.settings == nil { try? await Task.sleep(for: .milliseconds(100)) }
        switch demo {
        case "waiting":
            await model.edit(PhoneMethod.memoryChange, [["op": "forget", "id": "mem_2"]])
            await model.edit(PhoneMethod.memoryChange, [["op": "leave-out", "name": "party", "leftOut": true]])
            await model.edit(PhoneMethod.voiceSet, [["claude": "bf_emma"]])
        case "conflict":
            await model.edit(PhoneMethod.aboutMeSet, ["I run a sourdough bakery with Ana. Afternoons are best for meetings.", "an-older-revision"])
        default: break
        }
    }
}

/// Every You screen reads Settings again when it opens and whenever the Mac comes back (a
/// refresh while it's away does nothing), so one opened straight from a link is never empty.
private struct SettingsFresh: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.task(id: model.online) {
            if model.online || model.state.connection.relayOnly { await model.refresh(.settings) }
            await YouLaunch.runOnce(model)
        }
    }
}

extension View {
    func settingsFresh() -> some View { modifier(SettingsFresh()) }
}

/// You › Call sounds (ADR-075): a soft sound as you join and leave a meeting on this iPhone, when a
/// decision comes up, and when it's made. This iPhone's own choice, kept here, so it works with
/// the Mac asleep; the Mac has its own in Settings › Audio and voice. Like FaceTime's, they're
/// part of the call, so they play with the ringer switch on silent too.
struct CallSoundsRow: View {
    @State private var on = CallAudio.soundsOn

    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { v in
            on = v
            CallAudio.soundsOn = v
        })) {
            HStack(spacing: 14) {
                GlyphTile(.sounds)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Call sounds").font(.body).foregroundStyle(Theme.ink)
                    Text("Joining, leaving and decisions").font(.subheadline).foregroundStyle(Theme.ink3)
                }
            }
        }
        .tint(Theme.pine)
        .youRow()
        .accessibilityIdentifier("you-call-sounds")
    }
}
