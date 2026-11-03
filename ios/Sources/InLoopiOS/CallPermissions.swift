import ActivityKit
import AVFoundation
import InLoopKit
import Speech
import UIKit

/// What iOS lets a meeting on this phone do: the microphone and speech recognition, read and
/// asked for. Outside any actor on purpose: iOS answers its prompts on a background queue, and a
/// closure written inside main-actor code would trap there (`SystemCallback` says why; the crash
/// after Allow on 2026-11-01). The callers hop back to the main actor themselves.
enum CallPermissions {
    /// Fixture runs (screenshots, UI tests): what to pretend iOS says, from INLOOP_PERMS. Set once
    /// at launch, before anything reads it.
    nonisolated(unsafe) static var pretend: CallReadiness?

    /// What iOS says now. Reading it never prompts.
    nonisolated static func current() -> CallReadiness {
        if let pretend { return pretend }
        return CallReadiness(
            microphone: CallReadiness.Access(AVAudioApplication.shared.recordPermission),
            speech: CallReadiness.Access(SFSpeechRecognizer.authorizationStatus())
        )
    }

    /// iOS's two prompts, the microphone first, for whichever haven't been asked. Returns what
    /// iOS says afterwards.
    nonisolated static func ask() async -> CallReadiness {
        if let pretend {
            // A fixture's prompts: "Allow" to both.
            var r = pretend
            if r.microphone == .notAsked { r.microphone = .allowed }
            if r.speech == .notAsked { r.speech = .allowed }
            self.pretend = r
            return r
        }
        if current().microphone == .notAsked {
            _ = await SystemCallback.value { done in AVAudioApplication.requestRecordPermission(completionHandler: done) }
        }
        if current().speech == .notAsked {
            _ = await SystemCallback.value { done in SFSpeechRecognizer.requestAuthorization(done) }
        }
        return current()
    }

    /// Whether the call can show on the Lock Screen and in the Dynamic Island. There's no prompt
    /// for it; it's a switch on the app's page in Settings.
    @MainActor static var liveActivities: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    /// The app's own page in Settings, where its Microphone and Speech Recognition switches are.
    @MainActor static func openSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }
}
