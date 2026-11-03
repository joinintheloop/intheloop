import Foundation
#if canImport(Speech)
import Speech
#endif
#if canImport(AVFAudio)
import AVFAudio
#endif

/// What a meeting on this phone needs from iOS before Claude can hear you: the microphone and
/// speech recognition (the words are made on the phone). Plain values, so every case of "what
/// does the person see now" is tested without a phone: the pre-meeting check, You › Ready for
/// meetings, and the mic button in a call all decide from this.
public struct CallReadiness: Sendable, Equatable {
    /// One permission as iOS reports it.
    public enum Access: Sendable, Equatable {
        /// Allowed.
        case allowed
        /// Never asked: our explainer, then iOS's own prompt.
        case notAsked
        /// Refused. iOS won't ask again; only the app's page in Settings turns it back on.
        case denied
        /// Blocked by Screen Time or a device profile. Settings can't change it; only whoever
        /// set the restriction can.
        case restricted
    }

    /// The two things a call needs, in the order Settings lists them on the app's page.
    public enum Need: String, Sendable, Equatable, CaseIterable {
        case microphone, speech

        /// The switch's name on the app's page in Settings.
        public var settingsName: String {
            switch self {
            case .microphone: "Microphone"
            case .speech: "Speech Recognition"
            }
        }

        /// Why a meeting needs it, in a few words.
        public var why: String {
            switch self {
            case .microphone: "So Claude can hear you"
            case .speech: "Turns what you say into words on this iPhone"
            }
        }
    }

    /// What to show when the person wants to talk (or before a meeting).
    public enum Next: Sendable, Equatable {
        /// Everything's allowed: talk.
        case talk
        /// Something was never asked: explain, then let iOS ask.
        case ask
        /// Something was refused: the guide to the app's page in Settings, naming only the
        /// switches that are off.
        case settings([Need])
        /// Something is blocked by a restriction: say so, and that only its owner can allow it.
        case restricted([Need])
    }

    public var microphone: Access
    public var speech: Access

    public init(microphone: Access = .notAsked, speech: Access = .notAsked) {
        self.microphone = microphone
        self.speech = speech
    }

    public static let allowed = CallReadiness(microphone: .allowed, speech: .allowed)

    public func access(_ need: Need) -> Access {
        switch need {
        case .microphone: microphone
        case .speech: speech
        }
    }

    public var ready: Bool { microphone == .allowed && speech == .allowed }

    /// The switches that are off in Settings.
    public var denied: [Need] { Need.allCases.filter { access($0) == .denied } }
    public var restrictedNeeds: [Need] { Need.allCases.filter { access($0) == .restricted } }

    /// A restriction wins (Settings can't fix it, so steps there would be a dead end), then a
    /// refusal (iOS won't ask again), then anything not asked yet.
    public var next: Next {
        if ready { return .talk }
        let blocked = restrictedNeeds
        if !blocked.isEmpty { return .restricted(blocked) }
        let off = denied
        if !off.isEmpty { return .settings(off) }
        return .ask
    }

    /// The person can't be heard and asking won't help: refused or restricted.
    public var off: Bool {
        switch next {
        case .settings, .restricted: true
        case .talk, .ask: false
        }
    }
}

#if canImport(Speech)
extension CallReadiness.Access {
    public init(_ status: SFSpeechRecognizerAuthorizationStatus) {
        switch status {
        case .authorized: self = .allowed
        case .denied: self = .denied
        case .restricted: self = .restricted
        case .notDetermined: self = .notAsked
        @unknown default: self = .notAsked
        }
    }
}
#endif

#if canImport(AVFAudio) && !os(watchOS)
@available(iOS 17.0, macOS 14.0, *)
extension CallReadiness.Access {
    public init(_ permission: AVAudioApplication.recordPermission) {
        switch permission {
        case .granted: self = .allowed
        case .denied: self = .denied
        case .undetermined: self = .notAsked
        @unknown default: self = .notAsked
        }
    }
}
#endif
