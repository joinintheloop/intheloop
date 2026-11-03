import InLoopKit
import SwiftUI

/// The save inbox: what you saved without picking a moodboard, Claude sorting it, and where each
/// went and why. Move anything it got wrong; it learns how you sort (the Mac's Inbox, the same).
struct InboxView: View {
    @Environment(AppModel.self) private var model
    @State private var said: String?
    @State private var problem: String?
    @State private var moving: String?

    var body: some View {
        let snap = model.state.moodboards
        let inbox = snap?.value.inbox
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Inbox").font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("What you save without picking a moodboard lands here, and Claude sorts it. Move anything it got wrong, and it learns how you sort.")
                        .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
                if let line = model.moodAwayLine(since: snap?.receivedAt) { MoodAwayNote(text: line) }
                if let said { MoodBanner(text: said, symbol: "checkmark.circle.fill", tint: Theme.pine) }
                if let problem = problem ?? inbox?.error { MoodBanner(text: problem, symbol: "exclamationmark.circle.fill", tint: Theme.red) }
                if let inbox {
                    if !inbox.waiting.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionLabel(text: "To sort", count: inbox.waiting.count)
                            ForEach(inbox.waiting) { w in waitingRow(w, sorting: inbox.sorting) }
                        }
                    }
                    if !inbox.filed.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionLabel(text: "Sorted lately")
                            ForEach(inbox.filed) { f in filedRow(f) }
                        }
                    }
                    if inbox.waiting.isEmpty, inbox.filed.isEmpty {
                        MoodMessage(title: "Nothing to sort", line: "Share anything to In the Loop without picking a moodboard, and it comes here first.")
                    }
                }
            }
            .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 32)
        }
        .background(Theme.paper.ignoresSafeArea())
        .refreshable { await model.refresh(.moodboards) }
        // Opened straight from a link or a screenshot run, the list may not be here yet.
        .task(id: model.reachable) { await model.refresh(.moodboards) }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func waitingRow(_ w: MoodInboxItem, sorting: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Capsule().fill(Theme.amber).frame(width: 4)
            VStack(alignment: .leading, spacing: 4) {
                Text(w.title ?? moodKindWord(w.kind)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                HStack(spacing: 6) {
                    if sorting { ProgressView().controlSize(.mini) }
                    Text(sorting ? "Claude is sorting it\u{2026}" : "Claude sorts it when your Mac is next awake.")
                        .font(.footnote).foregroundStyle(Theme.ink2)
                }
            }
            Spacer(minLength: 0)
        }
        .card(padding: 14)
        .accessibilityElement(children: .combine)
    }

    private func filedRow(_ f: MoodInboxItem) -> some View {
        let boards = model.state.moodboards?.value.boards ?? []
        let movedTitle: String? = f.wasMoved ? (boards.first { $0.key == f.movedTo }?.title ?? (f.movedTo == nil ? "Everything you like" : "another moodboard")) : nil
        return HStack(alignment: .top, spacing: 12) {
            Capsule().fill(f.by == "claude" && !f.wasMoved ? Theme.amber : Theme.pine).frame(width: 4)
            VStack(alignment: .leading, spacing: 4) {
                Text(f.title ?? moodKindWord(f.kind)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                if let movedTitle {
                    NavigationLink(value: MoodRoute.board(f.movedTo)) {
                        Text("You moved it to ").foregroundStyle(Theme.ink2) + Text(movedTitle).foregroundStyle(Theme.pine).underline()
                    }
                    .font(.footnote)
                } else {
                    NavigationLink(value: MoodRoute.board(f.board)) {
                        Text(f.boardTitle ?? "A moodboard").foregroundStyle(Theme.pine).underline()
                    }
                    .font(.footnote.weight(.medium))
                }
                Text(reason(f)).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if !f.wasMoved {
                Menu {
                    Section("Move to") {
                        ForEach(boards.filter { $0.key != f.board }) { b in
                            Button(b.level == "sub" ? "\u{2003}\(b.title)" : b.title) { Task { await move(f, to: b.key) } }
                        }
                    }
                } label: {
                    Group {
                        if moving == f.id { ProgressView().controlSize(.small) } else { Text("Move") }
                    }
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 12).frame(minHeight: 32)
                    .background(Theme.paper, in: .capsule)
                    .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
                    .foregroundStyle(Theme.ink)
                }
                .disabled(moving != nil)
                .accessibilityLabel("Move \(f.title ?? moodKindWord(f.kind)) to another moodboard")
            }
        }
        .card(padding: 14)
    }

    private func reason(_ f: MoodInboxItem) -> String {
        let r = f.reason ?? ""
        if f.by != "claude" { return r.isEmpty ? "You put it there." : r }
        if f.wasMoved { return "Claude had put it on \(f.boardTitle ?? "another moodboard") because \(r)." }
        return "Moved here by Claude because \(r)."
    }

    private func move(_ f: MoodInboxItem, to: String?) async {
        moving = f.id
        problem = nil
        let to: JSONValue = to.map(JSONValue.string) ?? .null
        let failed = await model.moodChange(f.board, ["op": "move", "id": .string(f.id), "to": to])
        moving = nil
        withAnimation {
            if let failed { problem = failed } else { said = "Moved. Claude will sort things like it that way next time." }
        }
    }
}

/// A one-line result at the top of a screen.
struct MoodBanner: View {
    let text: String
    let symbol: String
    let tint: Color
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(text).font(.footnote).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(tint.opacity(0.1), in: .rect(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}
