import InLoopKit
import SwiftUI

/// A mic in a text box: talk instead of typing (the owner, 2026-11-01, on New loop's "What do
/// you want to work on?": "add a voice to text button as well"). The call's own mic, on-device
/// recognizer and permission flow (`CallAudio.startDictation`): the explainer before iOS asks
/// the first time, and the way back to Settings when the mic or speech recognition is off, as in
/// a meeting. While it listens, a ring moves with your voice and the words appear in the box; a
/// tap stops it.
struct DictateButton: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var text: String
    /// Before listening starts (the keyboard goes away).
    var before: () -> Void = {}
    @State private var pulse = false

    private var audio: CallAudio { model.audio }

    var body: some View {
        let listening = audio.dictating
        Button {
            if listening {
                if let t = audio.stopDictation() { text = t }
            } else {
                before()
                audio.startDictation(after: text)
            }
        } label: {
            ZStack {
                if listening {
                    // The level ring: your voice, as on the call's own chip.
                    Circle()
                        .stroke(Theme.pine.opacity(0.35), lineWidth: 3)
                        .scaleEffect(1 + 0.45 * audio.level + (pulse ? 0.12 : 0))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: audio.level)
                }
                Circle().fill(listening ? Theme.pine : Theme.ink.opacity(0.06))
                Image(systemName: listening ? "stop.fill" : "mic.fill")
                    .font(.system(size: listening ? 14 : 17, weight: .semibold))
                    .foregroundStyle(listening ? Color.white : Theme.pine)
            }
            .frame(width: 40, height: 40)
            .frame(width: 44, height: 44)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(listening ? "Stop dictating" : "Dictate")
        .accessibilityHint(listening ? "Your words stay in the box" : "Talk, and your words go into the box")
        .accessibilityIdentifier("dictate")
        .overlay(alignment: .bottomTrailing) {
            if listening {
                Text("Listening\u{2026}")
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.pine)
                    .fixedSize()
                    .offset(x: -50, y: -12)
                    .accessibilityHidden(true)
                    .transition(.opacity)
            }
        }
        // The words, live, as they're heard.
        .onChange(of: audio.dictationText) { _, now in
            if let now, audio.dictation != nil { text = now }
        }
        .onChange(of: listening) { _, now in
            if now { UIAccessibility.post(notification: .announcement, argument: "Listening") }
            pulse = false
            guard now, !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true }
        }
        // Leaving the box (the sheet closes, the app goes away) stops listening, keeping the words.
        .onDisappear { if let t = audio.stopDictation() { text = t } }
        .onChange(of: phase) { _, now in
            if now != .active, let t = audio.stopDictation() { text = t }
        }
        // The call's own questions: why, before iOS asks; and the way back when it's off.
        .sheet(isPresented: Binding(get: { audio.dictation != nil && audio.voice.permission == .explaining },
                                    set: { if !$0, audio.voice.permission == .explaining { audio.send(.explained(accepted: false)) } })) {
            VoiceExplainer(dictation: true)
        }
        .sheet(isPresented: Binding(get: { audio.dictation != nil && audio.voice.guide },
                                    set: { if !$0, audio.voice.guide { audio.send(.guideClosed) } })) {
            CallMicGuideSheet(comeBack: "Come back here and tap the mic.", openChat: {
                if let t = audio.stopDictation() { text = t }
            })
        }
    }
}
