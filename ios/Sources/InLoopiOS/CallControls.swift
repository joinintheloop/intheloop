import InLoopKit
import SwiftUI
import UIKit

/// The call's hooks for the meeting screen (ADR-051): the pause after a phone call or Siri, and
/// where the audio goes. Small on purpose; the meeting's layout decides where they sit.

/// Says the call is paused while iOS has its audio (a phone call, Siri), with Resume: iOS may
/// never say the interruption ended. A Resume during the other call just stays paused.
/// Nothing shows otherwise.
struct PausedLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let paused = model.audio.voice.paused {
            HStack(spacing: 10) {
                Label(paused == .interrupted ? "Paused for another call" : "Paused. Your mic and Claude's voice are off.",
                      systemImage: "pause.circle.fill")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.amber)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Resume") { model.audio.resume() }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.callPine)
                    .accessibilityHint("Turns the call's audio back on")
            }
            .padding(.horizontal, 20)
        }
    }
}

/// The mic is off in Settings (or blocked): Claude can't hear you, said plainly, with the way
/// back and typing beside it (ADR-070).
struct MicOffBanner: View {
    @Environment(AppModel.self) private var model
    let openChat: () -> Void

    var body: some View {
        let v = model.audio.voice
        HStack(spacing: 10) {
            Image(systemName: v.permission == .restricted ? "lock.fill" : "mic.slash.fill")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.amber)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("Claude can\u{2019}t hear you").font(.footnote.weight(.semibold)).foregroundStyle(Theme.callInk)
                Text(detail(v)).font(.caption).foregroundStyle(Theme.callInk2).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Button(v.permission == .restricted ? "Why" : "Turn on") { model.audio.send(.micTapped) }
                .font(.footnote.weight(.semibold))
                .buttonStyle(.borderedProminent).tint(Theme.callPine)
                .foregroundStyle(Theme.call)
                .accessibilityIdentifier("mic-off-fix")
            Button("Type", action: openChat)
                .font(.footnote.weight(.semibold))
                .buttonStyle(.bordered).tint(Theme.callInk)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.amber.opacity(0.12), in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.amber.opacity(0.35)))
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mic-off-banner")
        .onAppear {
            UIAccessibility.post(notification: .announcement, argument: "Claude can\u{2019}t hear you. \(detail(v)).")
        }
    }

    private func detail(_ v: CallVoice) -> String {
        let off = v.access.denied.map(\.settingsName)
        let blocked = v.access.restrictedNeeds.map(\.settingsName)
        if !blocked.isEmpty { return "\(blocked.joined(separator: " and ")) is blocked on this iPhone" }
        if off.isEmpty { return "The microphone is off for In the Loop" }
        return "\(off.joined(separator: " and ")) \(off.count > 1 ? "are" : "is") off for In the Loop"
    }
}

/// A meeting on this phone that starts muted says so before you try to talk (the owner,
/// 2026-11-01: "if muted when a meeting starts -- make that clear to user before trying to
/// talk"), right above the mic: Unmute, or type. It stays until you talk, send a line or close
/// it; muting later is the quiet line's job (`CallVoice.showsStartNotice`). The words match the
/// Mac's.
struct StartMutedNotice: View {
    @Environment(AppModel.self) private var model
    let openChat: () -> Void

    // In Claude's voice (ADR-092), from TipsData.
    static let title = TipsData.Card.mutedTitle
    static let detail = TipsData.Card.mutedLine

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                // Claude says it (ADR-092): its mark, not a crossed-out mic.
                ClaudeMark(size: 34, dark: true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.title).font(Theme.heading(.headline)).foregroundStyle(Theme.callInk)
                        .accessibilityAddTraits(.isHeader)
                    Text(Self.detail).font(.footnote).foregroundStyle(Theme.callInk2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                Button {
                    model.audio.send(.startNoticeClosed)
                } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.callInk2)
                        .frame(width: 30, height: 30)
                        .background(Theme.callInk.opacity(0.08), in: .circle)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.top, -6).padding(.trailing, -8)
                .accessibilityLabel("Close")
                .accessibilityIdentifier("start-muted-close")
            }
            HStack(spacing: 10) {
                Button {
                    model.audio.checkPermission()
                    model.audio.send(.micTapped)
                } label: {
                    Label("Unmute", systemImage: "mic.fill").frame(maxWidth: .infinity)
                }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.borderedProminent).tint(Theme.callPine)
                .foregroundStyle(Theme.call)
                .controlSize(.large)
                .accessibilityHint("Turns your microphone on so Claude can hear you")
                .accessibilityIdentifier("start-muted-unmute")
                Button(action: openChat) {
                    Label("Type", systemImage: "keyboard").frame(maxWidth: .infinity)
                }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.bordered).tint(Theme.callInk)
                .controlSize(.large)
                .accessibilityIdentifier("start-muted-type")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Theme.amber.opacity(0.14), in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.amber.opacity(0.45)))
        .padding(.horizontal, 12).padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("start-muted")
        .onAppear {
            UIAccessibility.post(notification: .announcement, argument: "\(Self.title). \(Self.detail)")
        }
    }
}

/// Back from Settings with the mic on: said once, then gone.
struct BackOnLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Label("You\u{2019}re back on. Claude can hear you.", systemImage: "checkmark.circle.fill")
            .font(.footnote.weight(.semibold)).foregroundStyle(Theme.callPine)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Theme.callPine.opacity(0.14), in: .capsule)
            .accessibilityIdentifier("mic-back-on")
            .task {
                try? await Task.sleep(for: .seconds(model.launch.fixtures ? 30 : 4))
                model.audio.send(.backOnSeen)
            }
            .onAppear { UIAccessibility.post(notification: .announcement, argument: "You're back on. Claude can hear you.") }
    }
}

/// You're muted, said where your eyes are (the owner, 2026-11-01: "More clear if muted").
/// A tap unmutes, as the mic button does.
struct MutedLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        // With the mic off in Settings a tap can't unmute; it opens the way back (the guide).
        let off = model.audio.voice.micOff
        Button {
            model.audio.checkPermission()
            model.audio.send(.micTapped)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "mic.slash.fill").foregroundStyle(off ? Theme.amber : Theme.red)
                Text(off ? "Mic off in Settings" : "You\u{2019}re muted").fontWeight(.semibold).foregroundStyle(Theme.callInk)
                Text(off ? "\u{00B7} Tap to turn it on" : "\u{00B7} Tap to talk, or hold the mic").foregroundStyle(Theme.callInk2).lineLimit(1)
            }
            .font(.footnote)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Theme.callSurface, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(off ? "Microphone off in Settings" : "You're muted")
        .accessibilityHint(off ? "Shows how to turn it back on" : "Unmutes you")
        .accessibilityIdentifier("muted-line")
    }
}

/// Where the call's audio goes: the loudspeaker, the iPhone's earpiece, or the headset that's
/// connected. A touch and hold on the speaker button shows it, like the Phone app's Audio menu.
struct OutputPicker: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let v = model.audio.voice
        Picker("Audio", selection: Binding(get: { v.output }, set: { model.audio.send(.outputChosen($0)) })) {
            if let headset = v.headset {
                Label(headset, systemImage: CallVoice.Output.headset.symbol(headset)).tag(CallVoice.Output.headset)
            }
            Label("iPhone", systemImage: CallVoice.Output.receiver.symbol(nil)).tag(CallVoice.Output.receiver)
            Label("Speaker", systemImage: CallVoice.Output.speaker.symbol(nil)).tag(CallVoice.Output.speaker)
        }
    }
}

extension CallVoice {
    /// The speaker button's word: where Claude's voice is playing.
    var outputLabel: String {
        switch output {
        case .speaker: "Speaker"
        case .receiver: "iPhone"
        case .headset: headset?.localizedCaseInsensitiveContains("airpods") == true ? "AirPods" : "Headset"
        }
    }

    var outputSymbol: String { output.symbol(headset) }
}

extension CallVoice.Output {
    func symbol(_ headset: String?) -> String {
        switch self {
        case .speaker: "speaker.wave.2.fill"
        case .receiver: "iphone"
        case .headset: headset?.localizedCaseInsensitiveContains("airpods") == true ? "airpods" : "headphones"
        }
    }
}
