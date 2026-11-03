import InLoopKit
import SwiftUI
import UIKit

/// The transcript and a box to type to Claude, as a sheet over the call (Meet's in-call chat).
/// At half height the stage stays visible, and touchable, above it.
struct ChatSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Chat").font(.headline).foregroundStyle(Theme.callInk)
                Spacer()
                Button("Done") { dismiss() }.font(.body.weight(.semibold)).foregroundStyle(Theme.callPine)
            }
            .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 4)
            Transcript(lines: model.state.meeting?.transcript ?? [])
            if let p = model.pointing, p.problem == nil {
                HStack(spacing: 6) {
                    Image(systemName: "hand.point.up.left.fill").foregroundStyle(Theme.callPine)
                    Text(p.text.map { "About \u{201C}\($0)\u{201D}" } ?? "About the spot you pointed at")
                        .lineLimit(1).foregroundStyle(Theme.callInk2)
                    Spacer(minLength: 0)
                    Button { model.clearPointing() } label: { Image(systemName: "xmark").foregroundStyle(Theme.callInk2) }
                        .accessibilityLabel("Stop pointing")
                }
                .font(.footnote)
                .padding(.horizontal, 20).padding(.top, 6)
            }
            HStack(spacing: 10) {
                TextField("", text: $draft, prompt: Text("Type to Claude").foregroundStyle(Theme.callInk2), axis: .vertical)
                    .lineLimit(1...4)
                    .foregroundStyle(Theme.callInk)
                    .focused($typing)
                    .submitLabel(.send)
                    .onSubmit(send)
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(Theme.callRaised, in: .rect(cornerRadius: 20, style: .continuous))
                    .accessibilityLabel("Message to Claude")
                Button(action: send) {
                    Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundStyle(Theme.call)
                        .frame(width: 40, height: 40).background(Theme.callPine, in: .circle)
                }
                .disabled(empty)
                .opacity(empty ? 0.4 : 1)
                .accessibilityLabel("Send")
            }
            .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 12)
        }
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .presentationBackground(Theme.callSurface)
        .presentationDragIndicator(.visible)
        .preferredColorScheme(.dark)
    }

    private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard !empty else { return }
        let t = draft
        draft = ""
        model.audio.typed(t)
        Task { await model.say(t) }
    }
}

/// Before iOS asks for the microphone and speech recognition: why, in plain words. Mostly the
/// pre-meeting check asks now (ADR-070); this is for a call joined another way. As tall as its
/// words, inside its sheet (the icon once stuck out above a half-height sheet).
struct VoiceExplainer: View {
    @Environment(AppModel.self) private var model
    /// For talking into a box (New loop) rather than a call: the same questions, its own words.
    var dictation = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ReadyMark(symbol: "mic.fill", tint: Theme.callPine)
            Text(dictation ? "Talk instead of typing" : "Talk to Claude").font(Theme.heading(.title2)).foregroundStyle(Theme.callInk)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 10) {
                Text(dictation
                     ? "This iPhone turns what you say into words, on the phone itself. The audio never leaves it."
                     : "This iPhone turns what you say into words, on the phone itself. Only the words go to your Mac, the same as typing.")
                Text(dictation
                     ? "Your words go into the box as you talk. Tap the mic again to stop."
                     : "Tap the mic to unmute, or touch and hold it to talk while muted. Talking over Claude stops it.")
                Text("iOS will ask for the microphone and speech recognition next.").foregroundStyle(Theme.callInk2)
            }
            .font(.body).foregroundStyle(Theme.callInk)
            .fixedSize(horizontal: false, vertical: true)
            Button("Continue") { model.audio.send(.explained(accepted: true)) }
                .buttonStyle(PrimaryButtonStyle(tint: Theme.callPine))
                .padding(.top, 4)
                .accessibilityIdentifier("explainer-continue")
            Button("Not now") { model.audio.send(.explained(accepted: false)) }
                .buttonStyle(CallQuietButtonStyle())
        }
        .fittedSheet(Theme.callSurface)
        .preferredColorScheme(.dark)
    }
}

/// The call, minimized (FaceTime's picture in picture): floats over Today with Claude's orb and
/// what it's saying. A tap goes back in.
struct MeetingPill: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting

    var body: some View {
        let v = model.audio.voice
        let speaking = v.speaking || meeting.presence == .speaking
        let line = v.saying ?? (meeting.caption.isEmpty ? Words.presence(meeting.presence, caption: "", opening: callOpening(meeting, v)) : meeting.caption)
        HStack(spacing: 4) {
            Button { model.openLiveMeeting() } label: {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().strokeBorder(Theme.callPine, lineWidth: 2).opacity(speaking ? 1 : 0)
                        Orb(size: 30, presence: speaking ? .speaking : .init(meeting.presence.rawValue)).id(speaking)
                    }
                    .frame(width: 40, height: 40)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Circle().fill(Theme.red).frame(width: 6, height: 6)
                            Text(meeting.title ?? "Meeting").font(.caption.weight(.semibold)).foregroundStyle(Theme.callInk).lineLimit(1)
                            if let start = meeting.startedAt {
                                PillClock(since: start, offset: model.clockOffset)
                            }
                        }
                        Text(pillLine(line))
                            .font(.footnote).foregroundStyle(meeting.ask != nil && !meeting.isWrappingUp ? Theme.amber : Theme.callInk2).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Meeting on: \(meeting.title ?? "your loop"). \(line)")
            .accessibilityHint("Goes back to the meeting")
            // Mute without going back in, the way a call's banner lets you.
            if !meeting.isWrappingUp {
                Button {
                    // The first unmute explains the microphone, and that sheet lives in the call:
                    // go back in for it rather than tap into nothing (Codex review).
                    if v.permission != .granted { model.openLiveMeeting() }
                    model.audio.send(.micTapped)
                } label: {
                    // The call's own mic button, small: muted is bright with the slash, off in
                    // Settings is amber.
                    Image(systemName: v.listening ? "mic.fill" : "mic.slash.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(v.micOff ? Theme.amber : (v.listening ? Theme.callInk : Theme.call))
                        .frame(width: 40, height: 40)
                        .background(v.micOff ? Theme.amber.opacity(0.14) : (v.listening ? Theme.callRaised : Theme.callInk), in: .circle)
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: v.mic)
                .accessibilityLabel("Microphone")
                .accessibilityValue(v.micOff ? "Off in Settings" : (v.listening ? "On" : "Muted"))
            }
        }
        .padding(.leading, 8).padding(.trailing, 8).padding(.vertical, 8)
        .background(Theme.call, in: .capsule)
        .overlay(Capsule().strokeBorder(Theme.callLine))
        .shadow(color: .black.opacity(0.25), radius: 16, y: 6)
        .scaleEffect(model.pressed == "pill" ? 0.96 : 1)
        .environment(\.colorScheme, .dark)
    }
}

extension MeetingPill {
    func pillLine(_ line: String) -> String {
        if meeting.isWrappingUp { return "Wrapping up · see what's next" }
        if meeting.ask != nil { return "Claude has a question for you" }
        return line.isEmpty ? "Tap to go back" : line
    }
}

private struct PillClock: View {
    let since: Date
    let offset: TimeInterval

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            let s = max(0, Int(ctx.date.addingTimeInterval(offset).timeIntervalSince(since)))
            Text(String(format: "%d:%02d", s / 60, s % 60)).font(.caption.monospacedDigit()).foregroundStyle(Theme.callInk2)
        }
    }
}

/// Today and the rest stay upright; the meeting turns with the phone.
@MainActor
enum Orientation {
    static var mask: UIInterfaceOrientationMask = .portrait

    static func allowLandscape(_ on: Bool) {
        mask = on ? .allButUpsideDown : .portrait
        refresh()
        if !on { request(.portrait) }
    }

    /// For screenshots and the demo: turn the call sideways (or back).
    static func turn(landscape: Bool) {
        refresh()
        request(landscape ? .landscapeRight : .portrait)
    }

    /// Every controller on screen, presented ones included, asks again what it supports.
    private static func refresh() {
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for w in scene.windows {
                var vc = w.rootViewController
                while let c = vc {
                    c.setNeedsUpdateOfSupportedInterfaceOrientations()
                    vc = c.presentedViewController
                }
            }
        }
    }

    private static func request(_ o: UIInterfaceOrientationMask) {
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: o)) { @Sendable error in
                print("[orientation] \(error.localizedDescription)")
            }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        MainActor.assumeIsolated { Orientation.mask }
    }
}
