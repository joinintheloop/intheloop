import InLoopKit
import SwiftUI

/// You › Voice: how meetings on the Mac sound. Whether you talk or type, when Claude hears you,
/// whether Claude speaks or writes, and its voice (`voice:set`). A call on this iPhone has its own
/// microphone and speaker; this is the Mac's (PARITY.md, phase D).
struct VoiceSettingsView: View {
    @Environment(AppModel.self) private var model

    /// One line for the You tab's row.
    static func summary(_ v: SettingsSnapshot.Voice) -> String {
        let you = v.talk ? "You talk" : "You type"
        guard v.speak else { return "\(you) \u{B7} Claude writes" }
        let name = v.voices.first { $0.id == v.claude }?.name ?? "Claude"
        return "\(you) \u{B7} \(name) speaks"
    }

    private static let privacy = "These voices run on your Mac. What you say is turned into text there; the text is sent to Claude so it can answer."

    var body: some View {
        List {
            if let v = model.youSettings?.voice {
                Section {
                    Picker("In meetings, you", selection: Binding(get: { v.talk }, set: { set(["talk": .bool($0)]) })) {
                        Text("Talk").tag(true)
                        Text("Type").tag(false)
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                } header: {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("For meetings on \(model.macName). A call on this iPhone uses its own microphone and speaker.")
                                .font(.subheadline).foregroundStyle(Theme.ink2).textCase(nil)
                                .fixedSize(horizontal: false, vertical: true)
                            if model.edits.pending(PhoneMethod.voiceSet) { WaitingMark(label: false) }
                        }
                        YouSectionHeader("You, in meetings")
                    }
                } footer: {
                    if !v.talk {
                        Text("You join without the mic and type in the chat. Nothing is captured.")
                            .font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }

                if v.talk {
                    Section {
                        ChoiceRow(title: "Whenever you talk", detail: "Claude listens while you\u{2019}re unmuted",
                                  on: v.listening == "always") { set(["listening": "always"]) }
                        ChoiceRow(title: "While you hold Space", detail: "Like a walkie-talkie, on the Mac\u{2019}s keyboard",
                                  on: v.listening == "push-to-talk") { set(["listening": "push-to-talk"]) }
                    } header: { YouSectionHeader("Claude hears you") }
                }

                Section {
                    Picker("In meetings, Claude", selection: Binding(get: { v.speak }, set: { set(["speak": .bool($0)]) })) {
                        Text("Speaks").tag(true)
                        Text("Writes").tag(false)
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                } header: { YouSectionHeader("Claude, in meetings") } footer: {
                    if !v.speak {
                        Text("Claude\u{2019}s replies show as text in the chat.").font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }

                if v.speak {
                    Section {
                        ForEach(v.voices) { option in
                            ChoiceRow(title: option.name, detail: option.blurb, on: v.claude == option.id) {
                                set(["claude": .string(option.id)])
                            }
                        }
                    } header: { YouSectionHeader("Claude\u{2019}s voice") } footer: {
                        VStack(alignment: .leading, spacing: 6) {
                            if !v.naturalReady, v.claude != "mac" {
                                Text("The natural voices are still downloading on \(model.macName). Until they\u{2019}re ready, Claude uses the Mac voice.")
                            }
                            Text(Self.privacy)
                        }
                        .font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }
            } else {
                Section { SettingsUnavailable().youRow() }
            }
        }
        .youList()
        .navigationTitle("Voice")
        .settingsFresh()
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh(.settings) }
        .sensoryFeedback(.selection, trigger: model.youSettings?.voice)
    }

    private func set(_ patch: [String: JSONValue]) {
        Task { await model.edit(PhoneMethod.voiceSet, [.object(patch)]) }
    }
}

/// You › Who hosts (ADR-076): which Claude hosts meetings, Haiku (fast, the default) or Sonnet
/// (slower, sharper), as `voice:set`'s `host`. The Mac reads it when a meeting starts, on the Mac
/// or on this iPhone, so a change applies from the next meeting. Another host set up on the Mac
/// (ADR-101: Gemini, an OpenAI-compatible server) comes as one more choice in `hosts`; keys and
/// setting one up stay on the Mac.
struct HostSettingsView: View {
    @Environment(AppModel.self) private var model

    /// One line for the You tab's row.
    static func summary(_ v: SettingsSnapshot.Voice) -> String {
        guard let host = v.host else { return "" }
        return v.hosts?.first { $0.id == host }?.name ?? host
    }

    var body: some View {
        List {
            if let v = model.youSettings?.voice, let hosts = v.hosts {
                Section {
                    ForEach(hosts) { option in
                        ChoiceRow(title: option.name, detail: option.blurb, on: v.host == option.id) {
                            Task { await model.edit(PhoneMethod.voiceSet, [["host": .string(option.id)]]) }
                        }
                    }
                } header: {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("Who runs your meetings, on this iPhone and on \(model.macName). It applies from your next meeting. Other hosts are set up in Settings on \(model.macName).")
                                .font(.subheadline).foregroundStyle(Theme.ink2).textCase(nil)
                                .fixedSize(horizontal: false, vertical: true)
                            if model.edits.pending(PhoneMethod.voiceSet) { WaitingMark(label: false) }
                        }
                        YouSectionHeader("Who hosts")
                    }
                } footer: {
                    if let host = v.host, !hosts.contains(where: { $0.id == host }) {
                        Text("\(model.macName) is set to another model, \(host). Choosing one here replaces it.")
                            .font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }
            } else {
                Section { SettingsUnavailable().youRow() }
            }
        }
        .youList()
        .navigationTitle("Who hosts")
        .settingsFresh()
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh(.settings) }
        .sensoryFeedback(.selection, trigger: model.youSettings?.voice.host)
    }
}

/// One choice of a few, with a check on the chosen one (as iOS Settings lists them).
struct ChoiceRow: View {
    let title: String
    var detail: String? = nil
    let on: Bool
    let choose: () -> Void

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body).foregroundStyle(Theme.ink)
                    if let detail { Text(detail).font(.subheadline).foregroundStyle(Theme.ink3) }
                }
                Spacer(minLength: 0)
                if on {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.pine)
                }
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .youRow()
    }
}
