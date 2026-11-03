import InLoopKit
import SwiftUI
import UIKit

/// What's being saved, before it's a `MoodboardSave`: from the share sheet, the photo picker,
/// the camera, a pasted link or a typed note.
struct SaveDraft {
    var kind: MoodboardSave.Kind
    /// The picture as shared (any format); made into a small JPEG before it's kept.
    var imageData: Data?
    var url = ""
    var title: String?
    var text = ""

    static func image(_ data: Data) -> SaveDraft { SaveDraft(kind: .image, imageData: data) }
    static func link(_ url: String = "", title: String? = nil) -> SaveDraft { SaveDraft(kind: .link, url: url, title: title) }
    static func note(_ text: String = "") -> SaveDraft { SaveDraft(kind: .text, text: text) }
}

/// The one Save sheet, in the share sheet and in the app (ADR-057): what you're saving, a line
/// for why, where it goes, and Save. "Sort it for me" is the default: Claude on the Mac picks
/// the moodboard and says why.
struct SaveSheet: View {
    @State var draft: SaveDraft
    @State var target: MoodboardSave.Target
    let loops: [SharedLoops.Loop]
    let from: MoodboardSave.From
    /// The Mac it goes to, for the line under Save; nil before this iPhone is paired.
    var macName: String?
    var onCancel: () -> Void
    /// The save (cleaned) and its picture as a JPEG within the limit, if it's one. Answers a
    /// problem to show (the sheet stays, with what was typed), or nil once it's kept.
    var onSave: (MoodboardSave, Data?) async -> String?

    @State private var note = ""
    @State private var preview: UIImage?
    @State private var jpeg: Data?
    @State private var preparing = false
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var focus: Field?

    enum Field { case note, url, text }

    init(draft: SaveDraft, target: MoodboardSave.Target = .sort, loops: [SharedLoops.Loop], from: MoodboardSave.From,
         macName: String?, onCancel: @escaping () -> Void, onSave: @escaping (MoodboardSave, Data?) async -> String?) {
        _draft = State(initialValue: draft)
        _target = State(initialValue: target)
        self.loops = loops; self.from = from; self.macName = macName
        self.onCancel = onCancel; self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    what
                    VStack(alignment: .leading, spacing: 8) {
                        SectionLabel(text: "Why I saved this")
                        TextField("", text: $note, prompt: Text("Optional: the colour, the feel, the idea").foregroundStyle(Theme.ink3), axis: .vertical)
                            .lineLimit(1...4)
                            .focused($focus, equals: .note)
                            .padding(12)
                            .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                            .accessibilityLabel("Why I saved this, optional")
                    }
                    TargetPicker(target: $target, loops: loops)
                    if let problem {
                        Text(problem).font(.footnote).foregroundStyle(Theme.red)
                    }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 8) {
                    Button { Task { await save() } } label: {
                        if saving || preparing {
                            ProgressView().tint(Theme.onPine)
                        } else {
                            Text("Save")
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!ready || saving)
                    .accessibilityIdentifier("save-confirm")
                    Text(footnote).font(.footnote).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
                }
                .padding(.horizontal, 20).padding(.top, 10).padding(.bottom, 12)
                .background(Theme.paper)
            }
            .navigationTitle("Save to moodboard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel) }
            }
            .toolbarBackground(Theme.paper, for: .navigationBar)
        }
        .tint(Theme.pine)
        .task { await prepare() }
    }

    // MARK: What's being saved

    @ViewBuilder private var what: some View {
        switch draft.kind {
        case .image:
            ZStack {
                if let preview {
                    Image(uiImage: preview).resizable().scaledToFit()
                        .clipShape(.rect(cornerRadius: 14, style: .continuous))
                        .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
                        .accessibilityLabel("The picture you're saving")
                } else {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.line).frame(height: 180)
                        .overlay(ProgressView())
                }
            }
            .frame(maxWidth: .infinity, maxHeight: 260)
        case .link:
            VStack(alignment: .leading, spacing: 8) {
                if let title = draft.title, !title.isEmpty {
                    Text(title).font(.headline).foregroundStyle(Theme.ink).lineLimit(3)
                }
                HStack(spacing: 8) {
                    Image(systemName: "link").foregroundStyle(Theme.pine)
                    TextField("", text: $draft.url, prompt: Text("Paste or type a link").foregroundStyle(Theme.ink3))
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .focused($focus, equals: .url)
                        .accessibilityLabel("Link")
                    if draft.url.isEmpty {
                        PasteButton(payloadType: URL.self) { urls in
                            if let u = urls.first { draft.url = u.absoluteString }
                        }
                        .labelStyle(.titleOnly).buttonBorderShape(.capsule).tint(Theme.pine)
                    }
                }
            }
            .card(padding: 14)
            .onAppear { if draft.url.isEmpty { focus = .url } }
        case .text:
            TextField("", text: $draft.text, prompt: Text("A quote, an idea, a colour you love…").foregroundStyle(Theme.ink3), axis: .vertical)
                .lineLimit(3...10)
                .font(Theme.heading(.title3))
                .focused($focus, equals: .text)
                .card(padding: 16)
                .accessibilityLabel("Note")
                .onAppear { if draft.text.isEmpty { focus = .text } }
        }
    }

    private var ready: Bool {
        switch draft.kind {
        case .image: jpeg != nil
        case .link: candidate?.cleaned() != nil
        case .text: !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private var footnote: String {
        guard let macName else { return "It goes to your Mac once In the Loop is paired with it." }
        switch target {
        case .sort: return "Claude on \(macName) puts it on the right moodboard."
        case .account: return "Goes on the moodboard every loop shares."
        case let .loop(name, _):
            let title = loops.first { $0.name == name }?.title ?? name
            return "Goes on \(title)\u{2019}s moodboard."
        }
    }

    private var candidate: MoodboardSave? {
        var url = draft.url.trimmingCharacters(in: .whitespacesAndNewlines)
        if draft.kind == .link, !url.isEmpty, !url.contains("://") { url = "https://" + url }
        return MoodboardSave(from: from, target: target, kind: draft.kind,
                             url: draft.kind == .link ? url : nil,
                             title: draft.title,
                             text: draft.kind == .text ? draft.text : nil,
                             note: note)
    }

    /// Makes the picture's preview and its JPEG off the main thread, while you type.
    private func prepare() async {
        guard draft.kind == .image, let data = draft.imageData, jpeg == nil else { return }
        preparing = true
        defer { preparing = false }
        let (small, out) = await Task.detached(priority: .userInitiated) {
            (SaveImage.preview(from: data, maxPixel: 900), SaveImage.jpeg(from: data))
        }.value
        if let small { preview = UIImage(cgImage: small) }
        jpeg = out
        if out == nil { problem = "That picture couldn't be read. Try a screenshot of it instead." }
    }

    private func save() async {
        guard let s = candidate?.cleaned() else { return }
        saving = true
        problem = await onSave(s, draft.kind == .image ? jpeg : nil)
        saving = false
    }
}

/// Where it goes: Sort it for me, Everything, or one loop. Rows like Settings, one checkmark.
struct TargetPicker: View {
    @Binding var target: MoodboardSave.Target
    let loops: [SharedLoops.Loop]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel(text: "Where it goes")
            VStack(spacing: 0) {
                row(.sort, "Sort it for me", "Claude picks the moodboard", icon: "sparkles")
                Divider().overlay(Theme.line).padding(.leading, 50)
                row(.account, "Everything", "The moodboard all your loops share", icon: "square.grid.2x2")
                ForEach(loops) { loop in
                    Divider().overlay(Theme.line).padding(.leading, 50)
                    row(.loop(loop.name), loop.title, nil, icon: "circle.dashed")
                }
            }
            .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
            if loops.isEmpty {
                Text("Your loops show here once In the Loop has heard from your Mac.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }

    private func row(_ t: MoodboardSave.Target, _ title: String, _ subtitle: String?, icon: String) -> some View {
        let on = target == t
        return Button { target = t } label: {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.body.weight(.medium)).foregroundStyle(on ? Theme.pine : Theme.ink3)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body).foregroundStyle(Theme.ink).lineLimit(1)
                    if let subtitle { Text(subtitle).font(.footnote).foregroundStyle(Theme.ink3) }
                }
                Spacer(minLength: 0)
                if on { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.pine) }
            }
            .padding(.horizontal, 14).frame(minHeight: 52).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected] : [])
        .accessibilityIdentifier("target-\(title)")
    }
}
