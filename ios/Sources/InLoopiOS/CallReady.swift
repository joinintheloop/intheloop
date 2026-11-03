import InLoopKit
import SwiftUI

// MARK: Ready for meetings (ADR-070)
//
// What a meeting on this iPhone needs from iOS, asked before the meeting rather than over it:
// the pre-meeting check, You › Ready for meetings, and the guide back from a "Don't Allow".
// The rules (what to show for never asked, refused, restricted) are InLoopKit's `CallReadiness`.

/// Colours for these screens: the dark call palette inside a meeting, paper outside one.
struct ReadyPalette {
    let background: Color
    let raised: Color
    let ink: Color
    let ink2: Color
    let accent: Color
    let line: Color

    static let call = ReadyPalette(background: Theme.callSurface, raised: Theme.callRaised, ink: Theme.callInk,
                                   ink2: Theme.callInk2, accent: Theme.callPine, line: Theme.callLine)
    static let paper = ReadyPalette(background: Theme.paper, raised: Theme.card, ink: Theme.ink,
                                    ink2: Theme.ink2, accent: Theme.pine, line: Theme.line)
}

/// A sheet as tall as what's in it, under the grabber, scrolling when the text is big. Fixes the
/// explainer that was taller than its half-height sheet, so its icon stuck out above the top
/// (the owner's screenshot, 2026-11-01).
struct FittedSheet: ViewModifier {
    let background: Color
    @State private var height: CGFloat = 460

    func body(content: Content) -> some View {
        ScrollView {
            content
                .padding(.horizontal, 24).padding(.top, 32).padding(.bottom, 16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.height(height), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(background)
        .presentationCornerRadius(28)
    }
}

extension View {
    func fittedSheet(_ background: Color) -> some View { modifier(FittedSheet(background: background)) }
}

/// The round mark at the top of these sheets, inside the sheet.
struct ReadyMark: View {
    let symbol: String
    let tint: Color

    var body: some View {
        ZStack {
            Circle().fill(tint.opacity(0.18))
            Image(systemName: symbol).font(.title2.weight(.semibold)).foregroundStyle(tint)
        }
        .frame(width: 56, height: 56)
        .accessibilityHidden(true)
    }
}

// MARK: The guide back from "Don't Allow"

/// What's off, why Claude can't hear you, and how to turn it back on: Open Settings, then the
/// switches to turn on there (only the ones that are off), drawn as they look. A restriction
/// (Screen Time, a profile) gets no steps, since Settings can't lift it.
struct MicGuide: View {
    let readiness: CallReadiness
    let palette: ReadyPalette
    /// What coming back does here: "You'll be unmuted" in a call.
    var comeBack = "Come back to In the Loop."
    /// Typing instead, when there's somewhere to type.
    var typeLabel = "Type instead"
    var type: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ReadyMark(symbol: restricted.isEmpty ? "mic.slash.fill" : "lock.fill", tint: Theme.amber)
            Text(title).font(Theme.heading(.title2)).foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
            Text(detail).font(.body).foregroundStyle(palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if restricted.isEmpty {
                Button("Open Settings") { CallPermissions.openSettings() }
                    .buttonStyle(PrimaryButtonStyle(tint: palette.accent))
                    .accessibilityIdentifier("mic-guide-settings")
                VStack(alignment: .leading, spacing: 14) {
                    Text("Then, in Settings \u{203A} In the Loop:".uppercased())
                        .font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(palette.ink2)
                    ForEach(Array(off.enumerated()), id: \.element) { i, need in
                        GuideStep(number: i + 1, text: "Turn on \(need.settingsName).", palette: palette) {
                            SettingsSwitchArt(need: need, palette: palette)
                        }
                    }
                    GuideStep(number: off.count + 1, text: comeBack, palette: palette) { EmptyView() }
                }
            } else {
                Text("Only whoever set the restriction can allow it, in Screen Time or the profile from your work or school.")
                    .font(.subheadline).foregroundStyle(palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let type {
                Button(typeLabel, action: type)
                    .buttonStyle(QuietGuideButtonStyle(palette: palette))
                    .accessibilityIdentifier("mic-guide-type")
            }
        }
        // A container of its own, so its identifier doesn't replace its buttons' (UI tests).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mic-guide")
    }

    private var off: [CallReadiness.Need] { readiness.denied }
    private var restricted: [CallReadiness.Need] { readiness.restrictedNeeds }

    private static func names(_ needs: [CallReadiness.Need]) -> String {
        needs.map(\.settingsName).joined(separator: " and ")
    }

    private var title: String {
        restricted.isEmpty ? "Claude can\u{2019}t hear you" : "Blocked on this iPhone"
    }

    private var detail: String {
        if !restricted.isEmpty {
            return "\(Self.names(restricted)) is blocked by a restriction on this iPhone, so Claude can\u{2019}t hear you here. You can still type."
        }
        let names = Self.names(off)
        let verb = off.count > 1 ? "are" : "is"
        let them = off.count > 1 ? "them" : "it"
        return "\(names) \(verb) off for In the Loop, so nothing you say reaches Claude. iOS won\u{2019}t ask again; turn \(them) on in Settings."
    }
}

/// One numbered step, with its drawing under the words.
private struct GuideStep<Art: View>: View {
    let number: Int
    let text: String
    let palette: ReadyPalette
    @ViewBuilder let art: () -> Art

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Text("\(number)")
                .font(.subheadline.weight(.bold).monospacedDigit())
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
                .foregroundStyle(palette == .call ? Theme.call : Theme.onPine)
                .frame(width: 28, height: 28)
                .background(palette.accent, in: .circle)
            VStack(alignment: .leading, spacing: 10) {
                Text(text).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 3)
                art()
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Step \(number). \(text)")
    }
}

extension ReadyPalette: Equatable {
    static func == (a: ReadyPalette, b: ReadyPalette) -> Bool { a.background == b.background }
}

/// A row of the app's page in Settings, drawn: the switch's icon and name, and the switch, off,
/// ringed in amber where your finger goes (the share-sheet guide's way, ShareGuide.swift).
struct SettingsSwitchArt: View {
    let need: CallReadiness.Need
    let palette: ReadyPalette
    var on = false

    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(need == .microphone ? Color(red: 0.96, green: 0.58, blue: 0.2) : Color(white: 0.55))
                .frame(width: 29, height: 29)
                .overlay {
                    Image(systemName: need == .microphone ? "mic.fill" : "waveform")
                        .font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                }
            Text(need.settingsName).font(.body).foregroundStyle(palette.ink).lineLimit(1).minimumScaleFactor(0.7)
            Spacer(minLength: 8)
            ZStack(alignment: on ? .trailing : .leading) {
                Capsule().fill(on ? Color(red: 0.2, green: 0.78, blue: 0.35) : palette.ink2.opacity(0.35))
                Circle().fill(.white).padding(2).shadow(color: .black.opacity(0.15), radius: 1, y: 1)
            }
            .frame(width: 51, height: 31)
            .padding(4)
            .overlay(Capsule().strokeBorder(Theme.amber, lineWidth: on ? 0 : 2.5))
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(palette.raised, in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(palette.line))
        .frame(maxWidth: 340)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityHidden(true)
    }
}

/// The quiet second button, in either palette.
struct QuietGuideButtonStyle: ButtonStyle {
    let palette: ReadyPalette

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(palette.ink)
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 14)
            .background(palette.raised.opacity(configuration.isPressed ? 0.6 : 1), in: .rect(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(palette.line, lineWidth: 1))
    }
}

/// In a call: the guide over the meeting, following the call's own state (it closes itself when
/// the mic comes back on, and the meeting says "You're back on").
struct CallMicGuideSheet: View {
    @Environment(AppModel.self) private var model
    var comeBack = "Come back here. You\u{2019}ll be unmuted."
    let openChat: () -> Void

    var body: some View {
        MicGuide(readiness: model.audio.voice.access, palette: .call,
                 comeBack: comeBack,
                 type: {
                     model.audio.send(.guideClosed)
                     openChat()
                 })
            .fittedSheet(Theme.callSurface)
            .preferredColorScheme(.dark)
    }
}

// MARK: The pre-meeting check

/// Before a meeting on this phone, when the mic or speech recognition isn't allowed: the reason,
/// iOS's prompts here rather than over the live meeting, and a way in anyway (typing).
struct PreJoinCheck: View {
    @Environment(AppModel.self) private var model
    let check: AppModel.PreJoin
    @State private var asking = false

    var body: some View {
        let r = model.readiness
        VStack(alignment: .leading, spacing: 18) {
            switch r.next {
            case .talk:
                ReadyMark(symbol: "checkmark", tint: Theme.pine)
                Text("You\u{2019}re ready").font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("Claude can hear you in \(check.loop.title). Tap the mic in the meeting to unmute.")
                    .font(.body).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Join the meeting") { model.joinFromCheck(typing: false) }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("prejoin-join")
            case .ask:
                ReadyMark(symbol: "mic.fill", tint: Theme.pine)
                Text("Talk to Claude").font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 10) {
                    Text("Before \(check.loop.title) starts: this iPhone turns what you say into words, on the phone itself. Only the words go to your Mac, the same as typing.")
                    Text("iOS asks for the microphone and speech recognition next. You can still type if you\u{2019}d rather not.")
                        .foregroundStyle(Theme.ink2)
                }
                .font(.body).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                Button(asking ? "Asking\u{2026}" : "Allow and join") {
                    asking = true
                    Task {
                        let after = await model.askForCall()
                        asking = false
                        if after.ready { model.joinFromCheck(typing: false) }
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(asking)
                .accessibilityIdentifier("prejoin-allow")
                Button("Join and type") { model.joinFromCheck(typing: true) }
                    .buttonStyle(QuietButtonStyle())
                    .accessibilityIdentifier("prejoin-type")
            case .settings, .restricted:
                MicGuide(readiness: r, palette: .paper,
                         comeBack: "Come back here, and join.",
                         typeLabel: "Join and type",
                         type: { model.joinFromCheck(typing: true) })
            }
        }
        .fittedSheet(Theme.paper)
        .animation(.easeInOut(duration: 0.25), value: r)
        .interactiveDismissDisabled(asking)
    }
}

// MARK: You › Ready for meetings

/// Each thing a meeting on this iPhone needs, with its state in plain words and the one action
/// that fixes it: Allow for what was never asked, the guide for what's off in Settings.
struct ReadyForMeetingsView: View {
    @Environment(AppModel.self) private var model
    @State private var guide = false
    @State private var asking = false

    var body: some View {
        let r = model.readiness
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(r.ready ? "Ready for meetings" : "Get ready for meetings")
                        .font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(summary(r)).font(.subheadline).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.vertical, 6)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 4, trailing: 4))
            }
            Section {
                ForEach(CallReadiness.Need.allCases, id: \.self) { need in
                    NeedRow(need: need, access: r.access(need), asking: asking) { act(on: need, r) }
                        .youRow()
                }
                LiveActivityRow().youRow()
            } header: { YouSectionHeader("This iPhone") } footer: {
                Text("What you say becomes words on this iPhone; only the words go to your Mac.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
            Section {
                ClaudeVoiceRow().youRow()
            } header: { YouSectionHeader("Claude\u{2019}s voice") }
        }
        .youList()
        .navigationTitle("Ready for meetings")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { model.refreshReadiness() }
        .sheet(isPresented: $guide) {
            MicGuide(readiness: model.readiness, palette: .paper, comeBack: "Come back to In the Loop.")
                .fittedSheet(Theme.paper)
        }
        // Back from Settings with everything on: the guide has done its job.
        .onChange(of: model.readiness.off) { _, off in if !off { guide = false } }
    }

    private func act(on need: CallReadiness.Need, _ r: CallReadiness) {
        switch r.access(need) {
        case .notAsked:
            asking = true
            Task { _ = await model.askForCall(); asking = false }
        case .denied, .restricted:
            guide = true
        case .allowed:
            break
        }
    }

    private func summary(_ r: CallReadiness) -> String {
        switch r.next {
        case .talk: return "Claude can hear you in meetings on this iPhone."
        case .ask: return "Allow these once, and every meeting on this iPhone can start straight away."
        case .settings: return "Something is off in Settings, so Claude can\u{2019}t hear you. You can still type."
        case .restricted: return "A restriction on this iPhone stops Claude hearing you. You can still type."
        }
    }
}

private struct NeedRow: View {
    let need: CallReadiness.Need
    let access: CallReadiness.Access
    let asking: Bool
    let act: () -> Void

    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.pineSoft)
                Image(systemName: need == .microphone ? "mic.fill" : "waveform")
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.pine)
            }
            .frame(width: 34, height: 34)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(need.settingsName).font(.body).foregroundStyle(Theme.ink)
                Text(stateLine).font(.subheadline).foregroundStyle(access == .allowed ? Theme.ink3 : Theme.amberInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            switch access {
            case .allowed:
                Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(Theme.pine)
                    .accessibilityHidden(true)
            case .notAsked:
                Button("Allow", action: act).buttonStyle(.borderedProminent).tint(Theme.pine).disabled(asking)
                    .accessibilityIdentifier("ready-allow-\(need.rawValue)")
            case .denied:
                Button("Turn on", action: act).buttonStyle(.bordered).tint(Theme.pine)
                    .accessibilityIdentifier("ready-fix-\(need.rawValue)")
            case .restricted:
                Button("Why", action: act).buttonStyle(.bordered).tint(Theme.ink2)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var stateLine: String {
        switch access {
        case .allowed: "Allowed \u{00B7} \(need.why.lowercased().replacingOccurrences(of: "claude", with: "Claude"))"
        case .notAsked: "Not yet \u{00B7} \(need.why.lowercased().replacingOccurrences(of: "claude", with: "Claude"))"
        case .denied: "Off in Settings"
        case .restricted: "Blocked by a restriction"
        }
    }
}

/// The call on the Lock Screen and in the Dynamic Island: there's no prompt for it, only a
/// switch on the app's page in Settings.
private struct LiveActivityRow: View {
    @Environment(\.scenePhase) private var phase
    @State private var on = CallPermissions.liveActivities

    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Theme.pineSoft)
                Image(systemName: "phone.fill").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.pine)
            }
            .frame(width: 34, height: 34)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("The call on your Lock Screen").font(.body).foregroundStyle(Theme.ink)
                Text(on ? "On \u{00B7} Live Activities" : "Off \u{00B7} Live Activities, in Settings")
                    .font(.subheadline).foregroundStyle(on ? Theme.ink3 : Theme.amberInk)
            }
            Spacer(minLength: 8)
            if on {
                Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(Theme.pine).accessibilityHidden(true)
            } else {
                Button("Settings") { CallPermissions.openSettings() }.buttonStyle(.bordered).tint(Theme.pine)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .onChange(of: phase) { _, now in if now == .active { on = CallPermissions.liveActivities } }
    }
}

/// Where Claude's voice comes from on this iPhone, and how to make the fallback sound better.
private struct ClaudeVoiceRow: View {
    @Environment(AppModel.self) private var model
    @State private var enhanced = CallAudio.hasEnhancedVoice

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(VoicePrefs.load().phoneAlways ? "This iPhone\u{2019}s voice, chosen in the Voice lab"
                 : model.macSpeaks ? "Your Mac\u{2019}s voice, on its Wi-Fi" : "Your Mac\u{2019}s voice on its Wi-Fi; this iPhone\u{2019}s away from home")
                .font(.body).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("In a meeting on this iPhone, Claude speaks in the voice you chose on your Mac, made there. Away from home, or if your Mac is slow to answer, this iPhone reads it instead.")
                .font(.subheadline).foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if !enhanced {
                Label {
                    Text("For a better voice away from home, download an Enhanced English voice: Settings \u{203A} Accessibility \u{203A} Spoken Content \u{203A} Voices \u{203A} English.")
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "sparkles").foregroundStyle(Theme.amber)
                }
                .font(.footnote).foregroundStyle(Theme.ink2)
                .padding(10)
                .background(Theme.amberSoft.opacity(0.6), in: .rect(cornerRadius: 12, style: .continuous))
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

// MARK: A quiet hint, once

/// Today's one-time card: meetings on this iPhone need two permissions, and here's where. Shown
/// only while something was never asked, never with the share-sheet card, and gone for good
/// after a tap on it or its ×.
struct ReadyHintCard: View {
    @Environment(AppModel.self) private var model
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            // Claude asking (ADR-092).
            ClaudeMark(size: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(TipsData.Card.readyTitle).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(TipsData.Card.readyLine)
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Get ready") {
                    dismiss()
                    model.openReadyForMeetings()
                }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                .padding(.top, 2)
                .accessibilityIdentifier("ready-hint-open")
            }
            Spacer(minLength: 0)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                    .frame(width: 32, height: 32).contentShape(.rect)
            }
            .accessibilityLabel("Not now")
        }
        .card(padding: 14)
    }
}

/// Today's tip slot: the meetings hint while the mic was never asked (and it wasn't put away),
/// otherwise the share-sheet card. Never both.
struct TodayTip: View {
    @Environment(AppModel.self) private var model
    @AppStorage("inloop.readyHintDismissed") private var dismissed = false

    var body: some View {
        if showsHint {
            ReadyHintCard { withAnimation(.easeOut(duration: 0.25)) { dismissed = true } }
                .transition(.opacity.combined(with: .scale(scale: 0.98)))
        } else {
            ShareSheetCard()
        }
    }

    private var showsHint: Bool {
        guard !dismissed, model.isPaired, model.readiness.next == .ask else { return false }
        // Fixture runs show it only when they pretend the mic was never asked (INLOOP_PERMS).
        if model.launch.fixtures { return model.launch.permissions != nil && !model.launch.demo }
        return true
    }
}
