import InLoopKit
import SwiftUI

/// ADR-095: a question Claude is looking into in the background, in the call's status line (one
/// chip, the newest job; "+1" when another is open too). While it works: the question, how long
/// it's been, and Tell me now (a tap on the chip shows the whole question and Cancel). Once the
/// answer is back, "Claude's answer is ready" with Tell me; while it's said, "Claude's answer";
/// a job that found nothing says so for a few seconds. You can also just say "tell me".
struct JobChipView: View {
    @Environment(AppModel.self) private var model
    let chip: JobChip
    /// The phone's clock, moved to the Mac's (fixture runs live at the fixtures' moment).
    let now: Date
    @State private var open = false

    private var job: PhoneJob { chip.job }
    private var busy: Bool { model.jobBusy == job.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                Button { if chip.cancellable { withAnimation(.easeOut(duration: 0.2)) { open.toggle() } } } label: {
                    HStack(spacing: 10) {
                        mark
                        VStack(alignment: .leading, spacing: 1) {
                            Text(chip.title)
                                .font(.footnote.weight(.semibold)).foregroundStyle(Theme.callInk)
                                .lineLimit(open ? 4 : 1)
                                .fixedSize(horizontal: false, vertical: open)
                            if let second = secondLine {
                                Text(second).font(.caption.monospacedDigit()).foregroundStyle(Theme.callInk2).lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if chip.more > 0 {
                            Text("+\(chip.more)").font(.caption2.weight(.bold)).foregroundStyle(Theme.callInk2)
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(Theme.callInk.opacity(0.1), in: .capsule)
                                .accessibilityLabel("and \(chip.more) more")
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("job-chip")
                .accessibilityHint(chip.cancellable ? (open ? "Hides Cancel" : "Shows the whole question and Cancel") : "")
                .accessibilityAction(named: "Cancel") { if chip.cancellable { Task { await model.cancelJob(job.id) } } }
                if let tell = chip.tell {
                    Button { Task { await model.tellJob(job.id) } } label: {
                        Text(tell).font(.caption.weight(.semibold)).foregroundStyle(Theme.call)
                            .padding(.horizontal, 12).frame(height: 30)
                            .background(Theme.callPine, in: .capsule)
                            .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .opacity(busy ? 0.5 : 1)
                    .accessibilityIdentifier("job-tell")
                    .accessibilityHint(job.state == .ready ? "Claude says the answer now" : "Claude says what it has so far")
                }
            }
            if open, chip.cancellable {
                HStack(spacing: 10) {
                    Spacer(minLength: 0)
                    Button(role: .destructive) { Task { await model.cancelJob(job.id) } } label: {
                        Text("Cancel").font(.caption.weight(.semibold)).foregroundStyle(Theme.callInk)
                            .padding(.horizontal, 14).frame(height: 30)
                            .background(Theme.callInk.opacity(0.1), in: .capsule)
                            .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .opacity(busy ? 0.5 : 1)
                    .accessibilityIdentifier("job-cancel")
                    .accessibilityHint("Claude stops looking into it")
                }
                .transition(.opacity)
            }
        }
        .padding(.leading, 12).padding(.trailing, chip.tell == nil ? 12 : 6).padding(.vertical, open ? 10 : 4)
        .background(Theme.callSurface, in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(border.opacity(0.55)))
        .padding(.horizontal, 12)
        .onChange(of: job.state) { _, s in if s != .working { open = false } }
    }

    /// Under the title: the time it's been looking and its note, or the answer's topic.
    private var secondLine: String? {
        if chip.counts {
            let time = job.since.map { jobElapsed(since: $0, now: now) }
            return [time, chip.subtitle].compactMap { $0 }.joined(separator: " · ")
        }
        return chip.subtitle
    }

    private var border: Color {
        switch job.state {
        case .failed: Theme.amber
        case .ready, .saying: Theme.callPine
        default: Theme.callLine
        }
    }

    @ViewBuilder private var mark: some View {
        Group {
            switch job.state {
            case .working: LookingMark()
            case .ready: Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.callPine)
            case .saying: Image(systemName: "waveform").foregroundStyle(Theme.callPine)
            default: Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.amber)
            }
        }
        .font(.body.weight(.semibold))
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}

/// Claude at work on it: a short arc going round, the orb's thinking look in small. With Reduce
/// Motion, a still dotted ring.
private struct LookingMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Circle().strokeBorder(Theme.callPine.opacity(0.8), style: StrokeStyle(lineWidth: 2, dash: [2, 3]))
        } else {
            TimelineView(.animation) { ctx in
                let t = ctx.date.timeIntervalSinceReferenceDate
                ZStack {
                    Circle().stroke(Theme.callPine.opacity(0.2), lineWidth: 2)
                    Circle().trim(from: 0, to: 0.3)
                        .stroke(Theme.callPine, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(t.truncatingRemainder(dividingBy: 1.4) / 1.4 * 360))
                }
                .padding(2)
            }
        }
    }
}
