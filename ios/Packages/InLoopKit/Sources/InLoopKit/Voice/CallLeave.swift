import Foundation

/// What happens to a meeting on this iPhone when the person leaves the app mid-call (ADR-081):
/// the one place that decides it, so picture in picture and pausing never both apply.
///
/// - `.pip`: picture in picture is on and iOS can show it, so the meeting carries on in a small
///   window over the other app (Claude's orb and the caption), and Claude keeps talking.
/// - `.pause`: the meeting pauses until the person comes back (Resume within 10 minutes), the
///   behaviour without picture in picture.
///
/// Locking the phone isn't leaving the app: picture in picture never shows over the Lock Screen,
/// so a lock follows the pause rule for locks (ADR-083's `CallAway.lockPauses`), not this one.
/// Only a meeting taken on this phone is asked; one followed from the Mac goes on there.
public enum CallLeave: Sendable, Hashable {
    case pip
    case pause

    public static func onLeaveApp(pipEnabled: Bool, pipPossible: Bool) -> CallLeave {
        pipEnabled && pipPossible ? .pip : .pause
    }

    /// The setting, kept on this iPhone (UserDefaults `inloop.pip`). On unless turned off.
    public static let settingKey = "inloop.pip"

    public static func enabled(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: settingKey) as? Bool ?? true
    }
}
