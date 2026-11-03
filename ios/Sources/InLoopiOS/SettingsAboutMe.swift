import InLoopKit
import SwiftUI

/// You › About me: the words Claude reads before every meeting and build, in every loop. Saved
/// with the revision it was edited from (`brain:set`), so an edit that waited for a sleeping Mac
/// never overwrites a newer one made there: the Mac says no, this iPhone keeps the words, and
/// the person picks which to keep.
struct AboutMeView: View {
    @Environment(AppModel.self) private var model
    @State private var draft = ""
    @State private var loaded = false
    /// The revision the words in the editor were read at: an edit says it was made from this one,
    /// so a change made on the Mac while the person typed is never silently overwritten.
    @State private var base: String?
    @State private var status: Status = .idle
    @FocusState private var focused: Bool

    enum Status: Equatable { case idle, saving, saved, waiting, notSaved }

    static let limit = 20_000
    static let hint = "Anything Claude should know in every loop: who you are, how you like to work, what you\u{2019}re good at, what to avoid."

    /// An edit the Mac refused because About me changed there since.
    private var conflict: OutboxItem? { model.edits.refused.last { $0.method == PhoneMethod.aboutMeSet } }
    /// About me as the Mac has it, with an edit still waiting here shown.
    private var current: String { model.youSettings?.aboutMe ?? "" }
    private var dirty: Bool { loaded && draft != current }
    private var available: Bool { model.state.settings != nil }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Claude reads this before every meeting and every build, in all your loops. It stays on your Mac.")
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                if let conflict { conflictCard(conflict) }
                if available { editor } else { SettingsUnavailable().card() }
                statusLine
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(YouBackground())
        .navigationTitle("About me")
        .settingsFresh()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if dirty {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.fontWeight(.semibold)
                }
            }
        }
        .onAppear {
            guard !loaded else { return }
            draft = conflict?.envelope.call?.args.first?.string ?? current
            base = model.aboutMeBase
            loaded = true
        }
        // The Mac's words arrive (or change there) while nothing's been typed: follow them.
        .onChange(of: current) { old, new in
            if draft == old, conflict == nil { draft = new; base = model.aboutMeBase }
        }
        // The Mac refused an edit (it changed there since): the person's words come back here.
        .onChange(of: conflict?.id) { _, id in
            if id != nil, let mine = conflict?.envelope.call?.args.first?.string { draft = mine }
        }
        // Leaving with changes keeps them: they're saved as they'd be with Save.
        .onDisappear { if dirty, conflict == nil { Task { await save() } } }
    }

    private var editor: some View {
        ZStack(alignment: .topLeading) {
            if draft.isEmpty {
                Text(Self.hint)
                    .font(.body).foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 5).padding(.vertical, 8)
                    .accessibilityHidden(true)
            }
            TextEditor(text: $draft)
                .font(.body).foregroundStyle(Theme.ink)
                .scrollContentBackground(.hidden)
                .focused($focused)
                .frame(minHeight: 240)
                .accessibilityLabel("About me")
                .accessibilityHint(Self.hint)
                .onChange(of: draft) { _, v in
                    if v.count > Self.limit { draft = String(v.prefix(Self.limit)) }
                    if status != .saving { status = .idle }
                }
        }
        .card(padding: 12)
    }

    @ViewBuilder private var statusLine: some View {
        switch status {
        case .saving:
            HStack(spacing: 8) { ProgressView(); Text("Saving\u{2026}").font(.footnote).foregroundStyle(Theme.ink3) }
        case .saved:
            Label("Saved on \(model.macName)", systemImage: "checkmark")
                .font(.footnote.weight(.semibold)).foregroundStyle(Theme.pine)
        case .waiting:
            HStack(spacing: 8) {
                WaitingMark()
                Text("It goes when \(model.macName) answers.").font(.footnote).foregroundStyle(Theme.ink3)
            }
        case .notSaved:
            Text("This iPhone couldn\u{2019}t keep it. Try again.").font(.footnote).foregroundStyle(Theme.red)
        case .idle:
            if model.edits.pending(PhoneMethod.aboutMeSet) {
                HStack(spacing: 8) {
                    WaitingMark()
                    Text("It goes when \(model.macName) answers.").font(.footnote).foregroundStyle(Theme.ink3)
                }
            } else if draft.count > Self.limit - 2000 {
                Text("\(draft.count) of \(Self.limit) characters").font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }

    private func conflictCard(_ item: OutboxItem) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label {
                Text(changedOnMac(item) ? "About me changed on your Mac" : "Your Mac didn\u{2019}t save About me")
                    .font(.headline).foregroundStyle(Theme.ink)
            } icon: {
                Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(Theme.amberInk)
            }
            // The Mac's own words, unless they only repeat the title.
            if !changedOnMac(item), let why = item.message {
                Text(why).font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Your words are kept below. Pick which to keep.")
                    .font(.subheadline).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("ON YOUR MAC NOW").font(.caption2.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
                Text(current.isEmpty ? "Nothing" : current)
                    .font(.subheadline).foregroundStyle(Theme.ink)
                    .lineLimit(6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Theme.card.opacity(0.7), in: .rect(cornerRadius: 10, style: .continuous))
            }
            .accessibilityElement(children: .combine)
            HStack(spacing: 10) {
                Button("Use the Mac\u{2019}s") {
                    Task {
                        await model.edits.remove(item.id)
                        draft = current
                    }
                }
                .buttonStyle(QuietButtonStyle())
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.amberInk.opacity(0.35)))
                Button("Keep mine") { Task { await save() } }
                    .buttonStyle(PrimaryButtonStyle())
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.amberSoft, in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.amber.opacity(0.35)))
    }

    /// The Mac's revision check said no (rather than something else going wrong).
    private func changedOnMac(_ item: OutboxItem) -> Bool {
        item.message.map { $0.localizedCaseInsensitiveContains("changed on your Mac") } ?? true
    }

    private func save() async {
        guard model.state.settings != nil else { return }
        status = .saving
        // Keeping mine after a refusal: it goes again, from the revision the Mac has now (read
        // again when it refused). Otherwise from the revision the editor was read at.
        if let c = conflict {
            await model.edits.remove(c.id)
            base = model.aboutMeBase
        }
        guard let base = base ?? model.aboutMeBase else { status = .idle; return }
        let outcome = await model.edit(PhoneMethod.aboutMeSet, [.string(draft), .string(base)],
                                       replacing: { $0.method == PhoneMethod.aboutMeSet })
        switch outcome {
        case .done, .waiting: self.base = model.aboutMeBase
        default: break
        }
        switch outcome {
        case .done: status = .saved
        case .waiting: status = .waiting
        case .refused: status = .idle // the conflict card says what happened
        case .notSaved: status = .notSaved
        }
    }
}
