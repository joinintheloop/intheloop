import InLoopKit
import SwiftUI

/// The Work tab of a loop with nothing on its shelf yet (the owner, Nov 1: "a better screen in
/// loop design when nothing created yet"). Not an empty box: what Claude is doing now, the way
/// a loop goes (the first meeting, Claude makes the first piece, you see it next time) with where
/// this one is, the first meeting with Start, what you'll have after it (the template's own
/// words), and its moodboard. Everything here comes from what the Mac sent; nothing is made up.
struct LoopFirstSteps: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary
    let detail: LoopSnapshot?
    @State private var starting = false

    /// Where the loop is on its way to a first piece.
    enum Stage: Int { case meet, make, see }

    private var stage: Stage {
        switch loop.state {
        // `waiting`: tasks open and nothing built yet, so the first piece is still to make (Codex).
        case .building, .planning, .waiting: .make
        case .ready: .see
        default: loop.lastMeeting == nil && (detail?.meetings.isEmpty ?? true) ? .meet : .make
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            nowCard
            journey
            if stage == .meet { firstMeeting }
            if let after { afterCard(after) }
            moodboard
        }
        // A container of its own, so its identifier doesn't replace its buttons' (UI tests).
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("loop-first-steps")
    }

    // MARK: What Claude is doing now

    private var nowCard: some View {
        let (line, working) = doing
        return HStack(alignment: .center, spacing: 14) {
            OpenOMark(size: 34, look: working ? .working : .rest)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("WHAT CLAUDE IS DOING").font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.pine)
                Text(line).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if working, let p = loop.progress, p.total > 0 {
                    ProgressView(value: p.done, total: p.total).tint(Theme.pine).padding(.top, 4)
                        .accessibilityLabel("\(Int(p.done)) of \(Int(p.total)) tasks done")
                }
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .background(Theme.pineSoft.opacity(0.55), in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// The Mac's own state, in the words the header uses.
    private var doing: (String, Bool) {
        if model.liveMeeting(on: loop.name) { return ("In the first meeting with you now", false) }
        if let b = loop.lastBuild, b.status == "failed" || b.status == "paused" { return (b.text, false) }
        switch loop.state {
        case .building:
            if let c = loop.progress?.current, !c.isEmpty { return ("Making the first piece: \(c)", true) }
            return ("Making the first piece", true)
        case .planning: return ("Drafting the plan for your next meeting", true)
        case .ready: return ("Done for now: it’s ready to show you", false)
        // The Mac's Home words for the same state (home-logic.ts).
        case .waiting: return ("Waiting to build: \(Words.plural(loop.openTasks, "task")) planned. Claude builds while In the Loop is open on \(model.macName).", false)
        default:
            return stage == .meet
                ? ("Waiting for your first meeting. It’s ready when you are.", false)
                : ("Resting until your next meeting", false)
        }
    }

    // MARK: The way it goes

    private var journey: some View {
        VStack(alignment: .leading, spacing: 0) {
            step(.meet, "Your first meeting", "You say what it’s for and how you want to work.")
            step(.make, "Claude makes the first piece", "On \(model.macName), between meetings.")
            step(.see, "You see it in your next meeting", "Claude shows what it made, and you steer.", last: true)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .card(padding: 0)
    }

    private func step(_ s: Stage, _ title: String, _ line: String, last: Bool = false) -> some View {
        let done = s.rawValue < stage.rawValue
        let here = s == stage
        return HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 0) {
                ZStack {
                    Circle().fill(here ? Theme.amber : done ? Theme.pine : Theme.line).frame(width: 22, height: 22)
                    if done {
                        Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(Theme.onPine)
                    } else {
                        Text("\(s.rawValue + 1)").font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(here ? Color.rgb(0x2b1d02) : Theme.ink3)
                    }
                }
                if !last {
                    Rectangle().fill(done ? Theme.pine.opacity(0.5) : Theme.line).frame(width: 2).frame(maxHeight: .infinity)
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(here ? .semibold : .medium))
                    .foregroundStyle(here || done ? Theme.ink : Theme.ink2)
                Text(line).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, last ? 0 : 14)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(here ? "Now" : done ? "Done" : "Next")
    }

    // MARK: The first meeting

    private var firstMeeting: some View {
        let blocker = model.firstMeetingBlocker(for: loop.name)
        let booked = loop.nextMeeting.flatMap(ISODate.parse)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("The first meeting").font(Theme.heading(.title3)).foregroundStyle(.white)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Text(booked.map { Words.when($0, now: model.now) } ?? "About ten minutes")
                    .font(.footnote.weight(.medium)).foregroundStyle(.white.opacity(0.75))
            }
            // The Mac's Home says the same of a new project (home-logic.ts).
            Text("Claude asks what you want to make, who it’s for and what done looks like, then starts.")
                .font(.subheadline).foregroundStyle(.white.opacity(0.88))
                .fixedSize(horizontal: false, vertical: true)
            if model.liveMeeting(on: loop.name) {
                Button { model.openLiveMeeting() } label: { Label("Join", systemImage: "video.fill") }
                    .buttonStyle(PineFieldButtonStyle())
            } else if let blocker {
                Text(blocker).font(.footnote).foregroundStyle(.white.opacity(0.8))
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Button {
                    starting = true
                    Task { await model.startMeeting(loop); starting = false }
                } label: {
                    Label(starting ? "Starting…" : "Start the first meeting", systemImage: "video.fill")
                }
                .buttonStyle(PineFieldButtonStyle())
                .disabled(starting)
                .accessibilityIdentifier("first-steps-start")
            }
        }
        .padding(18)
        .background(alignment: .topTrailing) { LoopHeroField(seed: loop.name) }
        .clipShape(.rect(cornerRadius: 20, style: .continuous))
    }

    // MARK: What you'll have

    /// The template's or starting point's own words for what the first meeting leads to.
    private var after: String? {
        let catalog = model.state.catalog?.value
        if let from = detail?.charter?.startedFrom, from.kind == "starting-point",
           let f = catalog?.featured.first(where: { $0.name == from.name || $0.repo == from.repo }) {
            return f.after ?? f.promise
        }
        guard let id = loop.loop, id != "open", let s = catalog?.starters.first(where: { $0.id == id }) else { return nil }
        return s.after ?? s.deliverable ?? s.promise
    }

    private func afterCard(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("AFTER THE FIRST MEETING").font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.amberInk)
            Text(text).font(Theme.serif(.body)).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Theme.amberSoft.opacity(0.7), in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    // MARK: Its moodboard

    @ViewBuilder private var moodboard: some View {
        if model.macTakesSaves != false {
            let count = model.state.moodboards?.value.boards.first { $0.key == loop.name }?.count ?? 0
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: "pin.fill").font(.body).foregroundStyle(Theme.pine)
                    .frame(width: 40, height: 40)
                    .background(Theme.pineSoft, in: .rect(cornerRadius: 12, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(count > 0 ? "Its moodboard · \(Words.plural(count, "pin"))" : "Start its moodboard")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text("Pictures, links and notes for how it should look and feel. Claude reads them before it makes anything.")
                        .font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                SaveMenu(target: .loop(loop.name)) {
                    Text("Add").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                        .padding(.horizontal, 14).frame(minHeight: 36)
                        .background(Theme.pineSoft, in: .capsule)
                }
                .accessibilityLabel("Add to its moodboard")
                .accessibilityIdentifier("first-steps-moodboard")
            }
            .padding(14)
            .card(padding: 0)
        }
    }
}
