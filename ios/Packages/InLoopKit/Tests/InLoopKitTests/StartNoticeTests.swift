import Foundation
import Testing
@testable import InLoopKit

/// "You're muted": a meeting on this phone that starts muted says so before the person tries to
/// talk (the owner, 2026-11-01), and goes once they talk, type, or close it.
@Suite("The muted notice at the start of a meeting")
struct StartNoticeTests {
    func allowed() -> CallVoice {
        var v = CallVoice()
        v.permission = .granted
        return v
    }

    @Test func showsWhenAMeetingOnThePhoneStartsMutedAndGoesOnUnmute() {
        var v = allowed()
        #expect(!v.showsStartNotice)
        reduce(&v, .meetingOnPhone(true))
        #expect(v.showsStartNotice)
        #expect(reduce(&v, .micTapped) == [.startListening])
        #expect(!v.showsStartNotice && !v.startNotice)
        // Muting again later is the quiet line's job, not the notice's.
        reduce(&v, .micTapped)
        #expect(v.mic == .muted && !v.showsStartNotice)
        // Nor does the call saying again that it's on the phone (a reconnect).
        reduce(&v, .meetingOnPhone(true))
        #expect(!v.showsStartNotice)
    }

    @Test func goesWhenAMessageIsTypedOrItIsClosed() {
        var v = allowed()
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .typed("   "))
        #expect(v.showsStartNotice, "Nothing was sent")
        reduce(&v, .typed("Can the hours go first?"))
        #expect(!v.showsStartNotice)

        var w = allowed()
        reduce(&w, .meetingOnPhone(true))
        reduce(&w, .startNoticeClosed)
        #expect(!w.showsStartNotice)
    }

    @Test func holdingToTalkCountsAsTalking() {
        var v = allowed()
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .holdBegan)
        #expect(!v.showsStartNotice)
        reduce(&v, .holdEnded)
        #expect(!v.showsStartNotice)
    }

    @Test func aFirstUseUnmuteGoesThroughTheExplainerAndStaysUntilTheMicOpens() {
        var v = CallVoice()
        reduce(&v, .meetingOnPhone(true))
        #expect(v.showsStartNotice)
        #expect(reduce(&v, .micTapped) == [.explain])
        #expect(v.showsStartNotice, "Still muted while iOS is asked")
        reduce(&v, .explained(accepted: true))
        reduce(&v, .permission(granted: true))
        #expect(v.mic == .open && !v.showsStartNotice)
    }

    @Test func theMicOffInSettingsIsTheBannersToSayAndPausedHidesIt() {
        var v = CallVoice()
        reduce(&v, .access(CallReadiness(microphone: .denied, speech: .allowed)))
        reduce(&v, .meetingOnPhone(true))
        #expect(v.micOff && !v.showsStartNotice, "One mic message at a time: the mic-off banner")
        // Turned on in Settings after trying to talk: unmuted and told so; the notice is done.
        reduce(&v, .micTapped)
        reduce(&v, .access(.allowed))
        #expect(v.mic == .open && v.backOn && !v.startNotice)

        var w = allowed()
        reduce(&w, .meetingOnPhone(true))
        reduce(&w, .interruptionBegan)
        #expect(!w.showsStartNotice)
        reduce(&w, .resumeTapped)
        #expect(w.showsStartNotice)
    }

    @Test func aMeetingThatStartsUnmutedOrFollowedFromTheMacHasNone() {
        var v = allowed()
        reduce(&v, .micTapped)
        reduce(&v, .meetingOnPhone(true))
        #expect(!v.startNotice)
        var w = allowed()
        // Following a meeting on the Mac: nothing says the phone is on the call.
        #expect(!w.showsStartNotice)
        reduce(&w, .wrapUp)
        #expect(!w.showsStartNotice)
    }

    @Test func eachMeetingGetsItsOwnNoticeAndTheEndClearsIt() {
        var v = allowed()
        reduce(&v, .meetingOnPhone(true))
        reduce(&v, .wrapUp)
        #expect(!v.showsStartNotice)
        reduce(&v, .ended)
        reduce(&v, .meetingOnPhone(true))
        #expect(v.showsStartNotice, "A new meeting, muted again: said again")
        reduce(&v, .meetingOnPhone(false))
        #expect(!v.showsStartNotice)
    }
}
