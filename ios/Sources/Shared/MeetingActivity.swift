import ActivityKit
import Foundation
import InLoopKit

/// The meeting in progress as a Live Activity (ADR-051): compiled into the app, which starts,
/// updates and ends it, and into the widget extension, which draws it on the Lock Screen and in
/// the Dynamic Island. What changes during the call is InLoopKit's `CallPill` (tested there).
struct MeetingActivityAttributes: ActivityAttributes {
    typealias ContentState = CallPill

    /// The loop's title ("Crumb and Co website").
    var title: String
    /// When the meeting started, on this phone's clock: the pill counts up from it.
    var startedAt: Date
}

/// Opens the meeting from a tap on the pill (`onOpenURL`).
enum MeetingLink {
    static let url = URL(string: "inloop://meeting")!
}
