import Foundation

/// When a meeting on this iPhone makes a sound (ADR-075): what changed between two moments of the
/// call, as one cue or none. Pure, so the rules are tested without a speaker.
///
/// - Only a meeting that runs on this phone sounds here. One followed from the Mac sounds on the
///   Mac, and twice would be an echo.
/// - Joining (the call starts here) and leaving (you hung up, or it ended) always sound.
/// - A card landing or a decision being made sounds only live: a backlog caught up after
///   reconnecting is read, not replayed.
/// - One cue at a time; a decision outranks a new card arriving in the same update.
public struct CallCueMoment: Sendable, Equatable {
    /// The meeting runs on this phone (`CallVoice.phoneSpeaks`).
    public var onPhone: Bool
    /// The decision or confirmation card that's up, by id (a rating isn't one).
    public var card: String?
    /// How many decisions this meeting has made.
    public var decided: Int

    public init(onPhone: Bool, card: String?, decided: Int) {
        self.onPhone = onPhone; self.card = card; self.decided = decided
    }

    public init(onPhone: Bool, meeting m: LiveMeeting?) {
        var card: String?
        if let ask = m?.ask {
            switch ask {
            case let .choice(id, _, _), let .confirm(id, _): card = id
            case .rate: card = nil
            }
        }
        // "Skipped" (Next past a card) is recorded as an answer, but nothing was decided.
        let decided = m?.decided.filter { $0.answer != "Skipped" }.count ?? 0
        self.init(onPhone: onPhone, card: card, decided: decided)
    }
}

public func callCue(from before: CallCueMoment, to after: CallCueMoment, live: Bool) -> CallCue? {
    if !before.onPhone, after.onPhone { return .join }
    if before.onPhone, !after.onPhone { return .leave }
    guard after.onPhone, live else { return nil }
    if after.decided > before.decided { return .decided }
    if let card = after.card, card != before.card { return .card }
    return nil
}
