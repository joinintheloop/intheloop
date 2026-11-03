import ActivityKit
import Foundation
import InLoopKit
import OSLog

private let log = PhoneLogger(.ui)

/// The meeting's Live Activity (ADR-051): started when you join a meeting on this phone, kept
/// in step with the call (who's talking, mute, paused), ended when you leave or the meeting
/// ends. The app updates it itself, from the foreground or from the background the call's
/// audio keeps it running in; there's no push.
@MainActor
final class CallActivity {
    private var activity: Activity<MeetingActivityAttributes>?
    private var shown: CallPill?
    private var starting = false
    /// The meeting iOS wouldn't show a pill for: not asked again on every change.
    private var refused: Date?

    /// Ends pills left by an earlier run (the app was closed mid-meeting): this launch has no call.
    func endLeftovers() {
        for a in Activity<MeetingActivityAttributes>.activities {
            // ActivityKit's handles aren't Sendable, but are safe to use from any thread.
            nonisolated(unsafe) let a = a
            Task { await a.end(nil, dismissalPolicy: .immediate) }
        }
    }

    /// Shows `pill` for this meeting, or ends the activity when `meeting` is nil.
    /// `staleDate`: when the pill stops being true by itself (a meeting paused when you left ends
    /// ten minutes later, ADR-083).
    func show(_ pill: CallPill?, title: String, since: Date?, staleDate: Date? = nil) {
        guard let pill, let since else { return end() }
        if let activity {
            guard pill != shown else { return }
            shown = pill
            nonisolated(unsafe) let activity = activity
            Task { await activity.update(ActivityContent(state: pill, staleDate: staleDate)) }
            return
        }
        guard !starting, refused != since, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        starting = true
        defer { starting = false }
        do {
            activity = try Activity.request(attributes: MeetingActivityAttributes(title: title, startedAt: since),
                                            content: ActivityContent(state: pill, staleDate: staleDate))
            shown = pill
            log.info("live activity started")
        } catch {
            // Turned off in Settings, or started from the background: the call goes on without it.
            refused = since
            log.error("live activity: \(error.localizedDescription)")
        }
    }

    func end() {
        guard let current = activity else { return }
        activity = nil
        shown = nil
        nonisolated(unsafe) let ending = current
        Task { await ending.end(nil, dismissalPolicy: .immediate) }
        log.info("live activity ended")
    }
}
