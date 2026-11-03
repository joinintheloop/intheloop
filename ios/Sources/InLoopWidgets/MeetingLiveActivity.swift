import ActivityKit
import InLoopKit
import SwiftUI
import WidgetKit

/// The call pill outside the app, like FaceTime's: the loop, who's talking, how long it's been
/// on, and whether you're muted. A tap opens the meeting.
struct MeetingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: MeetingActivityAttributes.self) { context in
            LockScreenCall(title: context.attributes.title, since: context.attributes.startedAt, pill: context.state)
                .activityBackgroundTint(Pill.call)
                .activitySystemActionForegroundColor(Pill.ink)
                .widgetURL(MeetingLink.url)
        } dynamicIsland: { context in
            let pill = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Who(pill: pill, size: 40).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    MuteMark(muted: pill.muted).font(.title3).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 2) {
                        Text(context.attributes.title).font(.headline).lineLimit(1)
                        Elapsed(since: context.attributes.startedAt).font(.subheadline.monospacedDigit()).foregroundStyle(Pill.ink2)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(pill.line).font(.subheadline).foregroundStyle(Pill.color(pill)).lineLimit(1)
                }
            } compactLeading: {
                Who(pill: pill, size: 22)
            } compactTrailing: {
                HStack(spacing: 4) {
                    if pill.muted { Image(systemName: "mic.slash.fill").font(.caption2).foregroundStyle(Pill.ink2) }
                    Elapsed(since: context.attributes.startedAt)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(Pill.pine)
                        .frame(maxWidth: 44)
                }
            } minimal: {
                Who(pill: pill, size: 22)
            }
            .widgetURL(MeetingLink.url)
            .keylineTint(Pill.pine)
        }
    }
}

private struct LockScreenCall: View {
    let title: String
    let since: Date
    let pill: CallPill

    var body: some View {
        HStack(spacing: 14) {
            Who(pill: pill, size: 44)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Circle().fill(Pill.red).frame(width: 7, height: 7)
                    Text(title).font(.headline).foregroundStyle(Pill.ink).lineLimit(1)
                }
                Text(pill.line).font(.subheadline).foregroundStyle(Pill.color(pill)).lineLimit(1)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 6) {
                Elapsed(since: since).font(.headline.monospacedDigit()).foregroundStyle(Pill.ink)
                MuteMark(muted: pill.muted).font(.subheadline)
            }
        }
        .padding(16)
        .accessibilityElement(children: .combine)
    }
}

/// The Open O, so the pill says which app it is (FaceTime shows its icon). Bright while Claude
/// talks; quieter while it listens; faded under your waveform while you talk, or under a pause.
/// The amber dot is the mark's own (you, in the break); no other amber is added. A Live
/// Activity doesn't animate, so the mark stays at rest.
private struct Who: View {
    let pill: CallPill
    let size: CGFloat

    var body: some View {
        ZStack {
            OpenOMark(size: size, arc: Pill.pine.opacity(arcOpacity), dot: Pill.amber)
                .opacity(pill.isPaused ? 0.45 : 1)
            if pill.speaker == .you {
                Image(systemName: "waveform").font(.system(size: size * 0.32, weight: .bold)).foregroundStyle(Pill.ink)
            } else if pill.isPaused {
                Image(systemName: "pause.fill").font(.system(size: size * 0.28, weight: .bold)).foregroundStyle(Pill.ink)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(pill.line)
    }

    private var arcOpacity: Double {
        switch pill.speaker {
        case .claude: 1
        case .you: 0.4
        case .nobody: 0.7
        }
    }
}

private struct MuteMark: View {
    let muted: Bool

    var body: some View {
        Image(systemName: muted ? "mic.slash.fill" : "mic.fill")
            .foregroundStyle(muted ? Pill.red : Pill.pine)
            .accessibilityLabel(muted ? "Muted" : "Mic on")
    }
}

/// How long the call has been on, counting up by itself (no updates needed).
private struct Elapsed: View {
    let since: Date

    var body: some View {
        Text(timerInterval: since...Date.distantFuture, countsDown: false, showsHours: true)
            .multilineTextAlignment(.trailing)
    }
}

/// The call's colors (the app's Theme isn't in this target).
enum Pill {
    static let call = Color(red: 0x14 / 255, green: 0x1b / 255, blue: 0x19 / 255)
    static let ink = Color(red: 0xee / 255, green: 0xf2 / 255, blue: 0xee / 255)
    static let ink2 = Color(red: 0xa7 / 255, green: 0xb3 / 255, blue: 0xad / 255)
    static let pine = Color(red: 0x67 / 255, green: 0xb8 / 255, blue: 0xa4 / 255)
    static let red = Color(red: 0xe0 / 255, green: 0x7a / 255, blue: 0x6f / 255)
    static let amber = Color(red: 0xe8 / 255, green: 0xb0 / 255, blue: 0x3a / 255)

    static func color(_ p: CallPill) -> Color {
        switch p.status {
        case .asking, .paused, .away, .reconnecting: amber
        default: p.speaker == .nobody ? ink2 : pine
        }
    }
}
