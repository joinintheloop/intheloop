import Foundation
#if canImport(Speech)
import Speech
#endif
import Testing
@testable import InLoopKit

@Suite("What the person sees before Claude can hear them")
struct CallReadinessTests {
    @Test("everything allowed: talk")
    func allowed() {
        #expect(CallReadiness.allowed.next == .talk)
        #expect(CallReadiness.allowed.ready)
        #expect(!CallReadiness.allowed.off)
    }

    @Test("never asked: explain, then iOS asks")
    func notAsked() {
        #expect(CallReadiness().next == .ask)
        #expect(CallReadiness(microphone: .allowed, speech: .notAsked).next == .ask)
        #expect(!CallReadiness().off)
    }

    @Test("refused: the Settings guide names only the switches that are off")
    func denied() {
        #expect(CallReadiness(microphone: .denied, speech: .allowed).next == .settings([.microphone]))
        #expect(CallReadiness(microphone: .denied, speech: .denied).next == .settings([.microphone, .speech]))
        // One refused and one never asked: Settings first (iOS won't ask for the refused one).
        #expect(CallReadiness(microphone: .notAsked, speech: .denied).next == .settings([.speech]))
        #expect(CallReadiness(microphone: .denied, speech: .allowed).off)
    }

    @Test("restricted: no Settings steps, because they wouldn't work")
    func restricted() {
        #expect(CallReadiness(microphone: .allowed, speech: .restricted).next == .restricted([.speech]))
        #expect(CallReadiness(microphone: .denied, speech: .restricted).next == .restricted([.speech]))
    }

    #if canImport(Speech)
    @Test("iOS's speech statuses map one to one")
    func speechStatus() {
        #expect(CallReadiness.Access(SFSpeechRecognizerAuthorizationStatus.authorized) == .allowed)
        #expect(CallReadiness.Access(SFSpeechRecognizerAuthorizationStatus.denied) == .denied)
        #expect(CallReadiness.Access(SFSpeechRecognizerAuthorizationStatus.restricted) == .restricted)
        #expect(CallReadiness.Access(SFSpeechRecognizerAuthorizationStatus.notDetermined) == .notAsked)
    }
    #endif

    #if canImport(AVFAudio)
    @Test("iOS's microphone statuses map one to one")
    func micStatus() {
        #expect(CallReadiness.Access(AVAudioApplication.recordPermission.granted) == .allowed)
        #expect(CallReadiness.Access(AVAudioApplication.recordPermission.denied) == .denied)
        #expect(CallReadiness.Access(AVAudioApplication.recordPermission.undetermined) == .notAsked)
    }
    #endif

    /// The crash after allowing speech recognition (2026-11-01): a callback made in main-actor
    /// code and called by iOS on a background queue. `SystemCallback` hands out a handler that
    /// works from any thread; this calls it from one, from the main actor, as iOS does.
    @Test("a system callback from a background queue, awaited on the main actor")
    @MainActor
    func callbackOffMain() async {
        let value = await SystemCallback.value { (done: @escaping @Sendable (Int) -> Void) in
            DispatchQueue.global().async { done(42) }
        }
        #expect(value == 42)
        MainActor.assertIsolated()
    }
}
