import InLoopKit

/// Every tip on the iPhone, in Claude's words (ADR-092). Edit the copy here; the rules are
/// InLoopKit's `TipRules`, the view is `ClaudeTip.swift`, and the Mac's list is
/// src/app/shared/tips-data.ts.
///
/// The voice: Claude telling you, in the first person, one line, a little playful and always
/// clear. Say what to do and where.
enum TipID: String, CaseIterable, Sendable {
    case todayScreenLive = "today-screen-live"
    case loopsSearch = "loops-search"
    case loopPicture = "loop-picture"
    case afterPiP = "after-pip"
    case meetingMutedTalk = "meeting-muted-talk"
}

struct TipDef: Sendable {
    let id: TipID
    let rule: TipRule
    /// What Claude says.
    let line: String
    /// The "Show me" button, when there's something to show.
    let show: String?
}

enum TipsData {
    static let all: [TipID: TipDef] = Dictionary(uniqueKeysWithValues: [
        // Today: a feature that just shipped, before the meeting where it's used.
        TipDef(id: .todayScreenLive, rule: TipRule(id: "today-screen-live", trigger: .new),
               line: "New: in a meeting, tap ⋯ and share your screen live while you test an app. I’ll watch.",
               show: nil),
        // Loops: the first time there's work to find.
        TipDef(id: .loopsSearch, rule: TipRule(id: "loops-search", trigger: .first),
               line: "I keep everything I make. Search it all here, even the words inside.",
               show: nil),
        // A loop's page: the picture Claude drew.
        TipDef(id: .loopPicture, rule: TipRule(id: "loop-picture", trigger: .first),
               line: "I drew this picture for your loop. Tap it to pick another, or ask me for a new one.",
               show: "Change it"),
        // After a meeting on this iPhone: picture in picture, for showing Claude another app.
        TipDef(id: .afterPiP, rule: TipRule(id: "after-pip", trigger: .first),
               line: "Want to show me another app? In a meeting, tap ⋯ › Picture in picture and I’ll stay in a little window.",
               show: nil),
        // Stuck on the mic: talking while muted, mid-meeting.
        TipDef(id: .meetingMutedTalk, rule: TipRule(id: "meeting-muted-talk", trigger: .stuck, max: 3, again: true),
               line: "You’re muted, so I can’t hear you. Tap the mic to talk.",
               show: "Unmute"),
    ].map { ($0.id, $0) })

    /// What Claude says after "No more tips", before it goes.
    static let bye = "Okay, I’ll keep quiet. You › Tips brings me back."

    /// The cards and notices that aren't tips (they're how a screen works), in the same voice.
    enum Card {
        static let readyTitle = "Let me hear you"
        static let readyLine = "Allow the mic once, and I can start the moment you join."
        static let mutedTitle = "You’re muted"
        static let mutedLine = "So I can’t hear you yet. Unmute to talk, or just type to me."
        static let point = "Tap the page to point something out to me"
        static let shareTitle = "Put me in your share sheet"
        static let shareLine = "Then anything you find in Safari, Photos or any app is two taps from a moodboard."
        static let tipsTitle = "Tips from Claude"
        static let tipsLine = "A shortcut or a new feature, once, where it is"
    }
}
