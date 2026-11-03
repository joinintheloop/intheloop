import InLoopKit
import SwiftUI

/// What Today's slots do now that the other tabs are in (preview v5, ADR-067): "New loop" opens
/// the Loops tab's New loop over Today, "Moodboards" switches to the Moodboard tab, and a saved
/// tile opens the moodboard it went to. `RootTabs` fills these in; Today only calls them.
struct TodayActions {
    var newLoop: () -> Void = {}
    var moodboards: () -> Void = {}
    var openBoard: (MoodRoute) -> Void = { _ in }
}

extension EnvironmentValues {
    @Entry var todayActions = TodayActions()
}

/// A section header's accessory on Today ("New loop", "Moodboards"): pine words, no fill, like
/// Save to moodboard beside the title, so it doesn't compete with the hero.
struct TodayAccessoryButton: View {
    let title: String
    var systemImage: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if let systemImage {
                    Label(title, systemImage: systemImage)
                } else {
                    HStack(spacing: 3) {
                        Text(title)
                        Image(systemName: "chevron.right").font(.caption.weight(.bold))
                    }
                }
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.pine)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

extension OutboxItem {
    /// The moodboard a save is on, for opening it from Today: its loop's, "Everything", or the
    /// inbox while Claude sorts it (where the filing and its reason show once it's done).
    var savedRoute: MoodRoute {
        switch save?.target {
        case let .loop(p, sub)?: .board(sub ?? p)
        case .account?: .board(nil)
        default: .inbox
        }
    }
}
