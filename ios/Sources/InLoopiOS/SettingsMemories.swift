import InLoopKit
import SwiftUI

/// You › What Claude remembers: what Claude has learned about how you like to work, each line
/// editable and forgettable (with Undo), and a switch per loop to keep it out of the others.
/// The Mac's "Claude will remember" and "Your projects", as one iPhone list.
struct MemoriesView: View {
    @Environment(AppModel.self) private var model
    @State private var editing: SettingsSnapshot.Memory?
    @State private var forgotten: Forgotten?

    /// The last line forgotten, for the Undo toast.
    struct Forgotten: Equatable {
        let memory: SettingsSnapshot.Memory
        let position: Int
    }

    var body: some View {
        List {
            if let s = model.youSettings {
                if s.memories.isEmpty {
                    Section {
                        Text("Nothing yet. Tell Claude in a meeting how you like to work, or say \u{201C}don\u{2019}t do that again\u{201D}, and it shows up here.")
                            .font(.subheadline).foregroundStyle(Theme.ink2)
                            .padding(.vertical, 6)
                            .youRow()
                    }
                } else {
                    group(s, kind: "do", heading: "How you like to work",
                          intro: "Claude learns these in meetings and uses them in every loop.")
                    group(s, kind: "dont", heading: "Don\u{2019}t do this")
                }
                if s.loops.count > 1 {
                    Section {
                        ForEach(s.loops) { loop in LoopShareRow(loop: loop).youRow() }
                    } header: { YouSectionHeader("Your loops") } footer: {
                        Text("Each loop\u{2019}s name and goal are shared with your other loops, so Claude can connect them. Turn one off to keep it to itself.")
                            .font(.footnote).foregroundStyle(Theme.ink3)
                    }
                }
            } else {
                Section { SettingsUnavailable().youRow() }
            }
        }
        .youList()
        .navigationTitle("What Claude remembers")
        .settingsFresh()
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh(.settings) }
        .sheet(item: $editing) { MemoryEditor(memory: $0) }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let forgotten {
                UndoToast(text: "Forgotten \u{201C}\(forgotten.memory.text)\u{201D}") { Task { await undo(forgotten) } }
                    .padding(.horizontal, 16).padding(.bottom, 10)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: 0.35), value: forgotten)
        .task(id: forgotten) {
            guard forgotten != nil else { return }
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { forgotten = nil }
        }
    }

    @ViewBuilder
    private func group(_ s: SettingsSnapshot, kind: String, heading: String, intro: String? = nil) -> some View {
        let items = s.memories.filter { $0.kind == kind }
        Section {
            if items.isEmpty {
                Text("Nothing yet").font(.subheadline).foregroundStyle(Theme.ink3).youRow()
            }
            ForEach(items) { m in
                Button { editing = m } label: { MemoryRow(memory: m, from: from(m, s)) }
                    .buttonStyle(.plain)
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { forget(m, at: items.firstIndex(of: m) ?? 0) } label: {
                            Label("Forget", systemImage: "trash")
                        }
                    }
                    .swipeActions(edge: .leading) {
                        Button { editing = m } label: { Label("Edit", systemImage: "pencil") }.tint(Theme.pine)
                    }
                    .contextMenu {
                        Button { editing = m } label: { Label("Edit", systemImage: "pencil") }
                        Button(role: .destructive) { forget(m, at: items.firstIndex(of: m) ?? 0) } label: {
                            Label("Forget", systemImage: "trash")
                        }
                    }
                    .accessibilityHint("Edit it. Swipe up or down for Forget.")
                    .accessibilityActions {
                        Button("Forget") { forget(m, at: items.firstIndex(of: m) ?? 0) }
                    }
                    .youRow()
            }
        } header: {
            VStack(alignment: .leading, spacing: 14) {
                if let intro {
                    Text(intro).font(.subheadline).foregroundStyle(Theme.ink2).textCase(nil)
                        .fixedSize(horizontal: false, vertical: true)
                }
                YouSectionHeader(heading)
            }
        }
    }

    private func from(_ m: SettingsSnapshot.Memory, _ s: SettingsSnapshot) -> String {
        if m.from == "you" { return "Added by you" }
        guard !m.from.isEmpty else { return "" }
        return "From \(s.loops.first { $0.name == m.from }?.title ?? m.from)"
    }

    private func forget(_ m: SettingsSnapshot.Memory, at position: Int) {
        forgotten = Forgotten(memory: m, position: position)
        Task { await model.edit(PhoneMethod.memoryChange, [["op": "forget", "id": .string(m.id)]]) }
    }

    /// Takes the forget back if it hasn't left this iPhone; otherwise asks the Mac to put the
    /// line back where it was.
    private func undo(_ f: Forgotten) async {
        forgotten = nil
        let waiting = model.edits.items.last {
            $0.method == PhoneMethod.memoryChange && $0.envelope.call?.args.first?["op"]?.string == "forget"
                && $0.envelope.call?.args.first?["id"]?.string == f.memory.id
        }
        if let waiting, await model.takeBack(waiting.id) { return }
        guard let s = model.state.settings?.value else { return }
        await model.edit(PhoneMethod.memoryChange, [["op": "restore", "memory": s.restoreArgument(f.memory, position: f.position)]])
    }
}

private struct MemoryRow: View {
    @Environment(AppModel.self) private var model
    let memory: SettingsSnapshot.Memory
    let from: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(memory.text).font(.body).foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                if !from.isEmpty { Text(from).font(.footnote).foregroundStyle(Theme.ink3) }
                if waiting { WaitingMark() }
            }
        }
        .padding(.trailing, 22)
        .overlay(alignment: .trailing) {
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3.opacity(0.6))
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var waiting: Bool {
        model.edits.pending(PhoneMethod.memoryChange) { arg in
            arg["id"]?.string == memory.id || arg["memory"]?["id"]?.string == memory.id
        }
    }
}

/// A loop, and whether its name and goal are shared with the others.
private struct LoopShareRow: View {
    @Environment(AppModel.self) private var model
    let loop: SettingsSnapshot.Loop

    var body: some View {
        Toggle(isOn: Binding(get: { !loop.leftOut }, set: { shared in
            Task { await model.edit(PhoneMethod.memoryChange, [["op": "leave-out", "name": .string(loop.name), "leftOut": .bool(!shared)]]) }
        })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(loop.title).font(.body).foregroundStyle(Theme.ink)
                HStack(spacing: 8) {
                    Text(loop.leftOut ? "Kept to itself" : "Shared with your other loops")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                    if waiting { WaitingMark(label: false) }
                }
            }
        }
        .tint(Theme.pine)
        .padding(.vertical, 2)
    }

    private var waiting: Bool {
        model.edits.pending(PhoneMethod.memoryChange) { $0["op"]?.string == "leave-out" && $0["name"]?.string == loop.name }
    }
}

/// Changing one line of what Claude remembers.
private struct MemoryEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let memory: SettingsSnapshot.Memory
    @State private var text = ""
    @FocusState private var focused: Bool

    private static let limit = 300

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text(memory.kind == "dont" ? "DON\u{2019}T DO THIS" : "HOW YOU LIKE TO WORK")
                    .font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
                TextField("What Claude remembers", text: $text, axis: .vertical)
                    .font(.body).foregroundStyle(Theme.ink)
                    .lineLimit(2...8)
                    .focused($focused)
                    .onChange(of: text) { _, v in if v.count > Self.limit { text = String(v.prefix(Self.limit)) } }
                    .card(padding: 14)
                Spacer(minLength: 0)
            }
            .padding(20)
            .background(Theme.paper.ignoresSafeArea())
            .navigationTitle("Edit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        dismiss()
                        guard t != memory.text else { return }
                        Task { await model.edit(PhoneMethod.memoryChange, [["op": "edit", "id": .string(memory.id), "text": .string(t)]]) }
                    }
                    .fontWeight(.semibold)
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { text = memory.text; focused = true }
        }
        .presentationDetents([.medium])
    }
}

/// A short "done, and you can take it back" bar at the bottom, like Mail's Undo.
struct UndoToast: View {
    let text: String
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(text).font(.subheadline).foregroundStyle(Theme.callInk).lineLimit(1)
            Spacer(minLength: 8)
            Button("Undo", action: undo)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.amber)
        }
        .padding(.horizontal, 16).frame(minHeight: 50)
        .background(Theme.call, in: .rect(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
    }
}
