import Foundation

/// Leaving the app during a meeting on this phone (ADR-083). The owner, 2026-11-01: "still
/// talking and going when I close up. Should probably end the meeting. If within 10 minutes,
/// opening app should have option to resume. But hearing it talk is weird."
///
/// - Leaving the app (the home screen, another app) pauses the meeting: Claude stops, the mic
///   stops, and the Mac is told the person stepped away (`meeting:away`).
/// - Back within `limit`: the meeting waits with Resume and End.
/// - Back after `limit` (or not back at all: the Mac ends it by itself): the meeting ends as
///   Leave does.
/// - Locking the phone counts as leaving while `lockPauses` is on. Off, a lock keeps the call
///   going the way FaceTime does (ADR-051's background audio line).
public enum CallAway {
    /// How long a paused meeting waits for you to come back.
    public static let limit: TimeInterval = 10 * 60
    /// Locking the phone pauses the meeting too. The decision for now (ADR-083); option B is
    /// `false`: a lock keeps the call going like FaceTime.
    public static let lockPauses = true

    /// What coming back to the app does to a meeting paused when you left.
    public enum Return: Sendable, Equatable {
        /// Show "Paused when you left" with Resume and End.
        case offerResume
        /// Too long away: end it, as Leave does.
        case end
    }

    public static func onReturn(awaySince: Date, now: Date, limit: TimeInterval = limit) -> Return {
        now.timeIntervalSince(awaySince) >= limit ? .end : .offerResume
    }

    /// A meeting that began this long before the app launched, found running on this phone, was
    /// already under way when the app was opened again.
    public static let relaunchGap: TimeInterval = 20

    /// Whether a meeting on this phone, found as the app starts following it, comes back paused
    /// (ADR-087's relaunch rule): only one that was already live, and joined, before this launch
    /// (something was said in it, or it began well before the app did). Never one this launch
    /// started, or one started as the app was opened for it: the owner's meeting (Nov 2) began
    /// 0.2 s before a fresh launch, was taken for a relaunch, and waited 20 s for Resume.
    public static func pausesAfterRelaunch(
        joinedHere: Bool,
        startedHere: Bool,
        startedAt: Date?,
        launchedAt: Date,
        saidBefore: Bool
    ) -> Bool {
        if joinedHere || startedHere { return false }
        if saidBefore { return true }
        guard let startedAt else { return false }
        return launchedAt.timeIntervalSince(startedAt) > relaunchGap
    }

    /// Whether the app going to the background pauses the meeting: always when you left for
    /// the home screen or another app; for a lock, only while `lockPauses` is on.
    public static func pausesOnLeaving(locked: Bool, lockPauses: Bool = lockPauses) -> Bool {
        !locked || lockPauses
    }
}
