import CallKit
import InLoopKit
import SwiftUI

/// What New loop does after Create (the owner, Nov 1: "can I go straight into an interview?"):
/// the first meeting is offered at once, as the Mac's New project goes straight to its pre-join.
/// The kickoff's plan is built on the Mac in code (no wait), and when the call ends the Mac builds
/// in the background (ADR-072).
enum NewLoopNext {
    /// Start the first meeting now, over the loop's page.
    case meetNow
    /// Open the loop's page; the first meeting waits.
    case later
}

extension AppModel {
    /// Why the first meeting can't start from this iPhone now, in plain words; nil when it can.
    func firstMeetingBlocker(for loop: String) -> String? {
        switch state.meetingBlock(for: loop) {
        case .macAway?:
            return "\(macName) isn’t answering, and meetings run there. Start it from the loop’s page when it’s awake."
        case .macTooOld?:
            return "\(macName) needs an update to run meetings from this iPhone. Start it on the Mac, or update it first."
        case let .busy(title)?:
            return "A meeting on \(title) is on now. Start this one from the loop’s page when it’s over."
        case nil:
            return onPhoneCall ? "You’re on a phone call. Start the first meeting from the loop’s page when you’re off it." : nil
        }
    }

    /// A phone or FaceTime call is going on: the meeting's audio would fight it.
    private var onPhoneCall: Bool {
        guard !launch.fixtures else { return false }
        return CXCallObserver().calls.contains { !$0.hasEnded }
    }

    /// Straight from New loop into the loop's first meeting. The meeting is a cover of its own, so
    /// it opens once New loop's has gone.
    func startFirstMeeting(_ loop: LoopSummary) {
        Task {
            try? await Task.sleep(for: .milliseconds(650))
            await startMeeting(loop)
        }
    }
}

/// The page after Create, on New loop's pine field: the loop is made, and the first meeting can
/// start now (primary) or later. When the phone can't take the meeting now it says why, plainly,
/// and offers the loop's page.
struct NewLoopMadePage: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary
    let next: (NewLoopNext) -> Void

    var body: some View {
        let blocker = model.firstMeetingBlocker(for: loop.name)
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    FieldEyebrow(text: "Loop made")
                    Text(loop.title)
                        .font(Theme.heading(.largeTitle)).foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text("The first meeting sets it up. Claude asks what you’re after, what done looks like and how you want to work, and writes it into the charter as you talk. About ten minutes, on a call.")
                        .font(.body).foregroundStyle(.white.opacity(0.88))
                        .fixedSize(horizontal: false, vertical: true)
                    VStack(alignment: .leading, spacing: 12) {
                        Line(symbol: "bolt.fill", text: "Ready now: Claude doesn’t need to prepare for this one.")
                        Line(symbol: "hammer.fill", text: "When you hang up, Claude starts on the first piece on \(model.macName). You can put your phone away.")
                    }
                    .padding(16)
                    .background(.white.opacity(0.1), in: .rect(cornerRadius: 16, style: .continuous))
                    if let blocker {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: "info.circle.fill").font(.footnote)
                            Text(blocker).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        }
                        .foregroundStyle(.white)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.rgb(0xe8b03a).opacity(0.22), in: .rect(cornerRadius: 14, style: .continuous))
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("new-loop-cant-meet")
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 40)
                .padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(spacing: 6) {
                if blocker == nil {
                    Button { next(.meetNow) } label: {
                        Label("Start the first meeting", systemImage: "video.fill")
                    }
                    .buttonStyle(PineFieldButtonStyle())
                    .accessibilityIdentifier("new-loop-meet-now")
                    .accessibilityHint("Opens a call with Claude for this loop; it runs on your Mac")
                    Button { next(.later) } label: { Text("Later").frame(maxWidth: .infinity, minHeight: 44) }
                        .font(.body.weight(.semibold)).foregroundStyle(.white)
                        .accessibilityIdentifier("new-loop-later")
                        .accessibilityHint("Opens the loop; start the first meeting from there")
                } else {
                    Button { next(.later) } label: { Text("Open the loop") }
                        .buttonStyle(PineFieldButtonStyle())
                        .accessibilityIdentifier("new-loop-later")
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 8)
        }
        // A container of its own, so its identifier doesn't replace its buttons' (UI tests).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("new-loop-made")
    }

    private struct Line: View {
        let symbol: String
        let text: String

        var body: some View {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: symbol).font(.footnote).foregroundStyle(Color.rgb(0xe8b03a)).frame(width: 18)
                    .accessibilityHidden(true)
                Text(text).font(.subheadline).foregroundStyle(.white.opacity(0.9))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
