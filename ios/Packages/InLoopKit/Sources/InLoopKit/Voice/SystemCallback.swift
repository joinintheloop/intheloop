import Foundation

/// Waits for a system callback that may arrive on any thread.
///
/// Why this exists: under Swift 6, a plain closure written inside `@MainActor` code is
/// main-actor isolated, and Swift checks that at run time when the closure is called. Many
/// Apple callbacks aren't marked `@Sendable` (`SFSpeechRecognizer.requestAuthorization`,
/// `AVAudioNode.installTap`, `AVAudioPlayerNode.scheduleBuffer`), so the compiler lets such a
/// closure through, and iOS then calls it on a background queue: the app stops at
/// `_dispatch_assert_queue_fail` ("incorrect actor executor"). That was the crash right after
/// allowing speech recognition in the first phone meeting (2026-11-01).
///
/// The handler this hands out is made here, outside any actor, and is `@Sendable`, so it can be
/// called from anywhere. Hop to the main actor yourself after the `await`.
///
///     let status = await SystemCallback.value { done in SFSpeechRecognizer.requestAuthorization(done) }
public enum SystemCallback {
    public static func value<T: Sendable>(
        isolation: isolated (any Actor)? = #isolation,
        _ register: (@escaping @Sendable (T) -> Void) -> Void
    ) async -> T {
        await withCheckedContinuation { (done: CheckedContinuation<T, Never>) in
            register(handler(done))
        }
    }

    /// Made in a nonisolated function, so it carries no actor: callable from any thread.
    private nonisolated static func handler<T: Sendable>(_ done: CheckedContinuation<T, Never>) -> @Sendable (T) -> Void {
        { @Sendable value in done.resume(returning: value) }
    }
}
