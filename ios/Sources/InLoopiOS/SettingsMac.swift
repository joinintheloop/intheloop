import InLoopKit
import SwiftUI

/// You › Your Mac: the Mac this iPhone works with, how it reaches it (the Wi-Fi, or Connect from
/// anywhere), every phone paired with that Mac, and Unpair. Turning Connect on or off for the
/// Mac, pairing and approving phones stay on the Mac (PARITY.md rule 6); this iPhone can leave
/// Connect, or join it again by scanning a code from the Mac.
struct MacSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmUnpair = false
    @State private var confirmLeave = false
    @State private var scanning = false

    var body: some View {
        let s = model.youSettings
        List {
            Section {
                HStack(spacing: 16) {
                    GlyphTile(.mac).scaleEffect(1.25).frame(width: 44, height: 44)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(model.macName).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink)
                        HStack(spacing: 6) {
                            Circle().fill(model.online ? Theme.pine : Theme.ink3).frame(width: 7, height: 7)
                            Text(model.routeLine).font(.subheadline).foregroundStyle(Theme.ink2)
                        }
                    }
                }
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
                .youRow()
            }

            Section {
                Toggle(isOn: Binding(get: { model.connectOn }, set: { on in
                    if on { scanning = true } else { confirmLeave = true }
                })) {
                    HStack(spacing: 14) {
                        GlyphTile(.connect)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Connect").font(.body).foregroundStyle(Theme.ink)
                            Text("Reach your Mac away from home").font(.subheadline).foregroundStyle(Theme.ink3)
                        }
                    }
                }
                .tint(Theme.pine)
                .youRow()
            } header: { YouSectionHeader("Away from home") } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(model.connectLine(macHasConnect: s?.connect.on))
                    Label("Encrypted end to end: the relay can\u{2019}t read your loops.", systemImage: "lock.fill")
                }
                .font(.footnote).foregroundStyle(Theme.ink3)
            }

            if let phones = s?.phones, !phones.isEmpty {
                Section {
                    ForEach(phones) { p in PhoneRow(phone: p, isThis: p.id == model.state.welcome?.id).youRow() }
                } header: { YouSectionHeader("Phones on this Mac") } footer: {
                    Text("Rename or remove a phone in In the Loop on \(model.macName): Settings \u{203A} Your phone.")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
            }

            Section {
                Button(role: .destructive) { confirmUnpair = true } label: {
                    Text("Unpair this iPhone").frame(maxWidth: .infinity)
                }
                .foregroundStyle(Theme.red)
                .youRow()
            } footer: {
                Text("This iPhone forgets \(model.macName), its keys and what it saw\(model.connect == nil ? "" : ", and leaves Connect"). Your loops stay on the Mac.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
        .youList()
        .navigationTitle("Your Mac")
        .settingsFresh()
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refreshConnect(); await model.refresh(.settings) }
        .task { await model.refreshConnect() }
        .confirmationDialog("Unpair from \(model.macName)?", isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button("Unpair", role: .destructive) { Task { await model.unpair() } }
        } message: {
            Text("This iPhone forgets the Mac and what it saw. Your loops stay on the Mac.")
        }
        .confirmationDialog("Leave Connect on this iPhone?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("Leave Connect", role: .destructive) { Task { await model.leaveConnect() } }
        } message: {
            Text("This iPhone reaches \(model.macName) on its Wi-Fi only. To use it away from home again, scan a new code from your Mac.")
        }
        .fullScreenCover(isPresented: $scanning) { ScannerSheet() }
    }
}

/// A phone paired with the Mac, as the Mac lists it (read only here).
private struct PhoneRow: View {
    @Environment(AppModel.self) private var model
    let phone: PhoneListed
    let isThis: Bool

    var body: some View {
        HStack(spacing: 14) {
            GlyphTile(.phone)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(phone.name).font(.body).foregroundStyle(Theme.ink)
                    if isThis {
                        Text("This iPhone")
                            .font(.caption.weight(.semibold)).foregroundStyle(Theme.pine)
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Theme.pineSoft, in: .capsule)
                            .fixedSize()
                    }
                }
                if phone.renamed == true, let own = phone.nickname {
                    Text("Calls itself \u{201C}\(own)\u{201D}").font(.subheadline).foregroundStyle(Theme.ink3)
                }
                Text(seen).font(.subheadline).foregroundStyle(Theme.ink3)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var seen: String {
        if phone.connected { return phone.away ? "Connected away" : "Connected" }
        guard let s = phone.lastSeen, let d = ISODate.parse(s) else { return "Not seen yet" }
        return "Seen \(Words.ago(d, now: model.now))"
    }
}

extension AppModel {
    /// How this iPhone reaches the Mac right now, in a few words.
    var routeLine: String {
        switch state.connection {
        case .online(_, .cloud): "Connected \u{B7} away, through Connect"
        case .online: "Connected \u{B7} same Wi-Fi"
        case let .offline(since, .asleep): "Asleep since \(Words.since(since, now: now))"
        case .connecting: "Looking for it\u{2026}"
        default: "Not answering right now"
        }
    }

    /// This iPhone is in Connect, approved by the Mac.
    var connectOn: Bool { connect?.membership == .approved }

    /// What Connect is doing for this iPhone. `macHasConnect` is the Mac's own switch, when its
    /// Settings have said.
    func connectLine(macHasConnect: Bool? = nil) -> String {
        guard let c = connect else {
            if macHasConnect == false {
                return "Only on your Mac\u{2019}s Wi-Fi. To reach it from anywhere, turn on Connect in your Mac\u{2019}s Settings \u{203A} Your phone, then scan its code here."
            }
            return "Only on your Mac\u{2019}s Wi-Fi. To reach it from anywhere, turn this on and scan the code in your Mac\u{2019}s Settings \u{203A} Your phone."
        }
        switch c.membership {
        case .approved:
            let sync = c.lastSync.map { "Last sync \(Words.ago($0, now: now))" } ?? "Not synced yet"
            return "\(sync). Notes and changes you make while your Mac sleeps wait for it."
        case .waiting: return "Waiting for you to approve this iPhone on \(macName)."
        case .removed: return "\(macName) removed this iPhone from Connect. Pair again to use it away from home."
        case .macOff: return "Connect is off on \(macName). Turn it on there, then pair again."
        case .denied, .expired: return "Not set up. Pair again from your Mac to use it away from home."
        }
    }
}
