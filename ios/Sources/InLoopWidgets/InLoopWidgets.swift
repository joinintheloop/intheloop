import SwiftUI
import WidgetKit

/// The app's widgets: for now only the meeting in progress (ADR-051).
@main
struct InLoopWidgets: WidgetBundle {
    var body: some Widget {
        MeetingLiveActivity()
    }
}
