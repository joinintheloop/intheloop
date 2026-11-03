import InLoopKit
import SwiftUI

/// The loop's header: its name in Figtree SemiBold on a deep pine field with the Open O behind it, as
/// the Mac's Home hero has it. The state chip and how Claude works with you, the goal, the next
/// meeting, what Claude is doing now, and Start a meeting or Join.
struct LoopHero: View {
    @Environment(AppModel.self) private var model
    let loop: LoopSummary
    let detail: LoopSnapshot?
    /// The loop's first meeting is still to come: it sets the loop up.
    var first = false
    var show: (LoopSegment) -> Void = { _ in }
    @State private var starting = false
    /// The picture sheet (ADR-080), from the picture beside the name.
    @State private var picture = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            chips
            HStack(alignment: .center, spacing: 14) {
                pictureButton
                Text(loop.title)
                    .font(Theme.heading(.largeTitle))
                    .foregroundStyle(.white)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .background(GeometryReader { g in
                        Color.clear.preference(key: HeroTitleBottom.self, value: g.frame(in: .scrollView).maxY)
                    })
            }
            if !loop.goal.isEmpty {
                Text(loop.goal)
                    .font(.subheadline).foregroundStyle(.white.opacity(0.78))
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 10) {
                nextMeeting
                if now != nil { doingNow }
            }
            .padding(.top, 2)
            action
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .topTrailing) { LoopHeroField(seed: loop.name) }
        .clipped()
        .accessibilityElement(children: .contain)
        .sheet(isPresented: $picture) { LoopVisualSheet(loop: loop) }
    }

    // MARK: Parts

    /// The loop's picture; a tap opens the one place to change it, when this Mac can.
    @ViewBuilder private var pictureButton: some View {
        let tile = LoopVisualTile(loop: loop, size: 58)
            .shadow(color: .black.opacity(0.25), radius: 8, y: 4)
        if model.state.capabilities?.contains("visual") == true {
            Button { picture = true } label: { tile.accessibilityHidden(false) }
                .buttonStyle(PressableStyle())
                .accessibilityIdentifier("loop-visual")
                .accessibilityLabel("Loop picture")
                .accessibilityHint("Change the picture, or keep it as it is")
                .claudeTip(.loopPicture) { picture = true }
        } else {
            tile
        }
    }

    private var chips: some View {
        ChipFlowLayout(spacing: 8) {
            HStack(spacing: 6) {
                Circle().fill(chipDot).frame(width: 7, height: 7)
                Text(Words.status(loop)).font(.footnote.weight(.semibold))
            }
            .foregroundStyle(chipInk)
            .padding(.horizontal, 10).padding(.vertical, 4).frame(minHeight: 26)
            .background(chipFill, in: .capsule)
            if let role = RoleWords.chip(loop.role) ?? loop.modeChip {
                Text(role).font(.footnote.weight(.medium)).foregroundStyle(.white.opacity(0.9))
                    .padding(.horizontal, 10).padding(.vertical, 4).frame(minHeight: 26)
                    .overlay(Capsule().strokeBorder(.white.opacity(0.35), lineWidth: 1))
                    .accessibilityLabel("Claude is \(role.lowercased())")
            }
            // A shared loop (ADR-091): who it's with, as their discs.
            if model.sharedLoopsOn, let shared = loop.shared, !shared.paused {
                HStack(spacing: 7) {
                    PersonDiscs(people: shared.members, size: 18, ring: LoopHeroField.top)
                    Text(SharedWords.with(shared.members)).font(.footnote.weight(.medium))
                }
                .foregroundStyle(.white.opacity(0.9))
                .padding(.leading, 4).padding(.trailing, 10).padding(.vertical, 4).frame(minHeight: 26)
                .overlay(Capsule().strokeBorder(.white.opacity(0.35), lineWidth: 1))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Shared loop, \(LoopWords.lower(SharedWords.with(shared.members)))")
                .accessibilityIdentifier("loop-shared")
            }
        }
    }

    private var chipFill: Color { loop.state == .ready ? Theme.amber : .white.opacity(0.14) }
    private var chipInk: Color { loop.state == .ready ? .rgb(0x2a1d05) : .white }
    private var chipDot: Color {
        switch loop.state {
        case .ready: .rgb(0x2a1d05)
        case .building, .planning, .inMeeting: Theme.callPine
        default: .white.opacity(0.5)
        }
    }

    private var nextMeeting: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "calendar").font(.subheadline).foregroundStyle(.white.opacity(0.7)).frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(loop.next.map { "Next meeting · \(Words.when($0, now: model.now))" } ?? "No meeting booked")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                if let sections = loop.prepared?.sections, !sections.isEmpty {
                    Text("Agenda: " + sections.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.white.opacity(0.7)).lineLimit(2)
                } else if loop.next == nil {
                    Text("Book one from your Mac, or start one now.")
                        .font(.footnote).foregroundStyle(.white.opacity(0.7))
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// What Claude is doing now, in one line, with progress while it builds.
    private var doingNow: some View {
        let (symbol, line, working) = now ?? ("", "", false)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Group {
                    if working {
                        OpenOMark(size: 15, look: .working, arc: .white.opacity(0.85), dot: Theme.amber)
                    } else {
                        Image(systemName: symbol).font(.subheadline)
                    }
                }
                .foregroundStyle(failed ? Theme.amber : .white.opacity(0.7)).frame(width: 18)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
                Text(line).font(.subheadline).foregroundStyle(.white.opacity(0.92))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if loop.state == .building, let p = loop.progress, p.total > 0 {
                ProgressView(value: min(p.done, p.total), total: p.total)
                    .tint(Theme.amber)
                    .padding(.leading, 26)
                    .accessibilityLabel("Building, \(Int(p.done)) of \(Int(p.total)) done")
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var failed: Bool { loop.lastBuild != nil && loop.state != .building }

    /// What the chip doesn't already say: nothing for ready or waiting.
    private var now: (String, String, Bool)? {
        if model.liveMeeting(on: loop.name) { return ("video.fill", "In a meeting now", false) }
        // A shared loop (ADR-091): someone meeting or building on another Mac says so here.
        if let s = SharedWords.now(loop.shared, on: model.sharedLoopsOn), s != SharedWords.paused {
            return (s.symbol, s.text, s.working)
        }
        if failed, let b = loop.lastBuild {
            return ("exclamationmark.triangle.fill", b.status == "paused" ? "The build is paused. \(b.text)" : b.text, false)
        }
        switch loop.state {
        case .building:
            if let c = loop.progress?.current, !c.isEmpty { return ("hammer", "Building: \(c)", true) }
            return ("hammer", "Claude is building", true)
        case .planning: return ("list.bullet.rectangle", "Planning your next meeting", true)
        case .ready, .waiting: return nil
        case .new: return ("circle.dashed", "Not started: the first meeting sets it up", false)
        default: return ("cup.and.saucer", "Resting until your next meeting", false)
        }
    }

    @ViewBuilder private var action: some View {
        if model.liveMeeting(on: loop.name) {
            Button { model.openLiveMeeting() } label: {
                HStack(spacing: 8) {
                    Circle().fill(Theme.red).frame(width: 8, height: 8)
                    Text("Join")
                }
            }
            .buttonStyle(HeroButtonStyle())
            .accessibilityIdentifier("loop-join")
            .padding(.top, 4)
        } else if loop.state != .inMeeting, model.online || failed {
            HStack(spacing: 10) {
                if model.online {
                    Button {
                        starting = true
                        Task { await model.startMeeting(loop); starting = false }
                    } label: {
                        Label(starting ? "Starting…" : first ? "Start the first meeting" : "Start a meeting", systemImage: "video.fill")
                    }
                    .buttonStyle(HeroButtonStyle())
                    .disabled(starting)
                    .accessibilityIdentifier("loop-start")
                    .accessibilityHint("Starts the meeting now; it runs on your Mac")
                }
                if failed {
                    Button { show(.plan) } label: { Text("See why") }
                        .buttonStyle(HeroButtonStyle(quiet: true))
                }
            }
            .padding(.top, 4)
        }
        if !model.liveMeeting(on: loop.name), loop.state != .inMeeting, !model.online {
            // ADR-074: why there's no Start, and a way into what fixes it.
            ReachFieldLine(lead: "Meetings run on your Mac, so they start once it answers.", named: false)
        }
    }
}

/// The header's colour field: deep pine, a soft light, and the Open O large in the corner with
/// its amber dot, like the Mac's Home hero.
struct LoopHeroField: View {
    var seed: String = ""
    // The same vivid pine in dark mode, as the Mac's dark hero keeps it.
    static let top = Color.rgb(0x1f4f45)
    static let bottom = Color.rgb(0x2f6f62)

    var body: some View {
        ZStack(alignment: .topTrailing) {
            LinearGradient(colors: [Self.top, Self.bottom], startPoint: .top, endPoint: .bottom)
            RadialGradient(colors: [.white.opacity(0.10), .clear], center: .topTrailing, startRadius: 10, endRadius: 320)
            OpenOMark(size: 220, arc: .white.opacity(0.08), dot: Theme.amber.opacity(0.95))
                .offset(x: 6, y: -10)
                .accessibilityHidden(true)
        }
        .ignoresSafeArea(edges: .top)
    }
}

/// White on the pine field (the Mac hero's "Join early"); `quiet` is the outlined one beside it.
struct HeroButtonStyle: ButtonStyle {
    var quiet = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(quiet ? .white : Color.rgb(0x17201d))
            .padding(.horizontal, 20).frame(minHeight: 46)
            .background {
                if quiet { Capsule().strokeBorder(.white.opacity(0.4), lineWidth: 1) }
                else { Capsule().fill(.white.opacity(enabled ? (configuration.isPressed ? 0.85 : 1) : 0.6)) }
            }
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
