import InLoopKit
import SwiftUI

// MARK: Can't reach the Mac (ADR-074)
//
// Wherever the app says the Mac isn't answering (Today's connection line, a loop page, Meet now,
// New loop, the You tab), it says which case it is, as precisely as the phone can tell, and the
// one step that fixes it. Tapping the line opens one small sheet: the likely cause first, the
// fix as a button where there is one, the short checklist, and the reminder that In the Loop
// runs on the Mac. The rules are InLoopKit's `Reach`; the words are `ReachAdvice`.

extension AppModel {
    /// What the phone knows about why the Mac is quiet. While it's looking again after a miss
    /// ("Finding…"), the miss still counts, so the line doesn't flicker on every retry.
    var reachFacts: Reach.Facts {
        var connection = state.connection
        if case .connecting = connection, let missed = lastMiss { connection = missed }
        return Reach.Facts(connection: connection, connectOn: connectOn, relayAnswered: relayAnswered,
                           network: network, localNetworkDenied: localNetworkDenied, macAway: state.macAway)
    }

    /// Why the Mac isn't answering and what fixes it; nil while it answers (or when the case has
    /// its own words: unpaired, removed from Connect, an older Mac).
    var reach: ReachAdvice? {
        let facts = reachFacts
        guard let cause = Reach.diagnose(facts) else { return nil }
        return ReachAdvice(cause, facts: facts, mac: macName, ago: { Words.ago($0, now: self.now) })
    }
}

extension ReachAdvice {
    /// The sheet's mark, by cause.
    var symbol: String {
        switch cause {
        case .asleep: "moon.zzz.fill"
        case .closed: "power"
        case .phoneOffline: "wifi.slash"
        case .localNetworkOff: "lock.fill"
        case .notOnWifi: "wifi.exclamationmark"
        case .relayUnreachable: "icloud.slash"
        case .noAnswerOnWifi, .unknown: "desktopcomputer"
        }
    }
}

/// Anything that opens the sheet: the line on Today, a loop's line, the note under Meet now.
/// The sheet is its own (not the root's), so it opens from inside other sheets too (New loop).
struct ReachButton<Label: View>: View {
    @Environment(AppModel.self) private var model
    @State private var open = false
    var identifier = "reach-line"
    /// Opens once by itself (`INLOOP_SHOW=reach`, for screenshots).
    var autoOpen = false
    @ViewBuilder var label: () -> Label

    var body: some View {
        Button { open = true } label: { label().contentShape(.rect) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)
            .accessibilityHint("Shows why, and what to check")
            .sheet(isPresented: $open) { ReachSheet() }
            .task {
                guard autoOpen, model.reach != nil else { return }
                try? await Task.sleep(for: .milliseconds(600))
                open = true
            }
    }
}

/// "Can't reach Jack's Mac mini": the likely cause, the fix, the checklist, the reminder.
struct ReachSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 520
    @State private var detent: PresentationDetent = .height(520)
    /// Your Mac is pushed (Turn on Connect): the sheet goes full height for it.
    @State private var pushed = false
    @State private var retrying = false

    var body: some View {
        NavigationStack {
            ScrollView {
                content
                    .padding(.horizontal, 24).padding(.top, 32).padding(.bottom, 16)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: {
                        height = $0
                        if !pushed { detent = .height($0) }
                    }
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(Theme.paper.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
        .presentationDetents([.height(height), .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.paper)
        .presentationCornerRadius(28)
        // It answered: nothing left to fix.
        .onChange(of: model.online) { _, online in if online { dismiss() } }
    }

    @ViewBuilder private var content: some View {
        let advice = model.reach
        VStack(alignment: .leading, spacing: 18) {
            ReadyMark(symbol: advice?.symbol ?? (model.online ? "checkmark" : "desktopcomputer"),
                      tint: model.online ? Theme.pine : Theme.amber)
            Text(model.online ? "Connected to \(model.macName)" : "Can\u{2019}t reach \(model.macName)")
                .font(Theme.serif(.title2)).foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
            if let advice {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Likely: \(advice.headline)").font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(advice.detail).font(.body).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("reach-cause")
                VStack(spacing: 10) {
                    fixButton(advice)
                    Button(retrying ? "Looking for it\u{2026}" : "Try again") {
                        retrying = true
                        Task { await model.connect(); retrying = false }
                    }
                    .buttonStyle(QuietButtonStyle())
                    .disabled(retrying)
                    .accessibilityIdentifier("reach-retry")
                }
                checklist(advice)
            } else if !model.online {
                // Finding it, or a case with its own words (unpaired, removed, an older Mac):
                // the connection line says which; nothing here pretends it's connected.
                ConnectionLine()
            }
            reminder
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reach-sheet")
    }

    @ViewBuilder private func fixButton(_ advice: ReachAdvice) -> some View {
        switch advice.fix {
        case .openSettings?:
            Button(advice.fixTitle ?? "Open Settings") { CallPermissions.openSettings() }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("reach-fix")
        case .turnOnConnect?:
            NavigationLink {
                MacSettingsView()
                    .toolbar(.visible, for: .navigationBar)
                    .onAppear { pushed = true; detent = .large }
            } label: {
                Text(advice.fixTitle ?? "Turn on Connect")
            }
            .buttonStyle(PrimaryButtonStyle())
            .accessibilityIdentifier("reach-fix")
            .accessibilityHint("Opens Your Mac, where Connect reaches it from anywhere")
        case nil:
            EmptyView()
        }
    }

    private func checklist(_ advice: ReachAdvice) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("What to check".uppercased())
                .font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
                .accessibilityAddTraits(.isHeader)
            ForEach(advice.checklist) { check in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: icon(check.known)).foregroundStyle(tint(check.known))
                        .font(.body.weight(.semibold)).frame(width: 22)
                    Text(check.text).font(.subheadline).foregroundStyle(check.known == .problem ? Theme.ink : Theme.ink2)
                        .fontWeight(check.known == .problem ? .semibold : .regular)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(check.text). \(spoken(check.known))")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.line))
    }

    private var reminder: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "laptopcomputer.and.iphone").foregroundStyle(Theme.pine)
                    .font(.body.weight(.semibold)).frame(width: 22)
                Text(ReachAdvice.reminder(model.macName)).font(.footnote).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let seen = model.state.home?.receivedAt, !model.online {
                Text("Showing what you saw \(Words.ago(seen, now: model.now)).")
                    .font(.footnote).foregroundStyle(Theme.ink3)
                    .padding(.leading, 32)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func icon(_ k: ReachAdvice.Check.Known) -> String {
        switch k {
        case .fine: "checkmark.circle.fill"
        case .problem: "exclamationmark.circle.fill"
        case .unknown: "circle"
        }
    }

    private func tint(_ k: ReachAdvice.Check.Known) -> Color {
        switch k {
        case .fine: Theme.pine
        case .problem: Theme.amber
        case .unknown: Theme.ink3
        }
    }

    private func spoken(_ k: ReachAdvice.Check.Known) -> String {
        switch k {
        case .fine: "Fine."
        case .problem: "This is likely it."
        case .unknown: "Worth checking."
        }
    }
}

/// The one line on the green field (Today's hero, a loop's header, New loop) where Meet now or
/// making a loop would be: why it can't now, and a way into the sheet.
struct ReachFieldLine: View {
    @Environment(AppModel.self) private var model
    /// Why it waits: "Meetings run on your Mac."
    let lead: String
    /// Name the case here too. A loop page says it in the line right under its header, so the
    /// header only says why there's no Start.
    var named = true

    var body: some View {
        if let advice = model.reach {
            ReachButton(identifier: "reach-field-line") {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(named ? "\(lead) \(advice.headline)." : lead)
                        .font(.footnote).foregroundStyle(Theme.onField2)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Text("Why").font(.footnote.weight(.semibold)).foregroundStyle(Theme.onField)
                    Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.onField2)
                }
                .frame(minHeight: 32)
            }
        } else if !model.online {
            Text(lead)
                .font(.footnote).foregroundStyle(Theme.onField2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
