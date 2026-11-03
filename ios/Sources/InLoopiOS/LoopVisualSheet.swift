import InLoopKit
import PhotosUI
import SwiftUI

/// The one place to change a loop's picture (ADR-080), from the picture on its page: the picture
/// now, Claude's other ideas to pick, the loop's colour, "Draw again" with what to change, your
/// own emoji or photo, and Keep this picture (Claude stops changing it as the work grows). Each
/// change goes to the Mac (`visual:set`), which keeps the picture and makes the phone's copy.
struct LoopVisualSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let loop: LoopSummary

    @State private var view: LoopVisualView?
    @State private var problem: String?
    @State private var busy = false
    @State private var note = ""
    @State private var emoji = ""
    @State private var photo: PhotosPickerItem?
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    now
                    if let view, !view.variants.isEmpty { ideas(view) }
                    if let view, view.current.pictureKind != .photo { colors(view) }
                    redo
                    own
                    if let problem {
                        Text(problem).font(.footnote).foregroundStyle(Theme.red)
                            .accessibilityIdentifier("visual-problem")
                    }
                }
                .padding(20)
            }
            .background(Theme.paper)
            .navigationTitle("Loop picture")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .task { await load() }
        .task(id: model.state.home?.rev) { if view?.current.isDrawing == true { await load() } }
        .onChange(of: photo) { _, item in Task { await usePhoto(item) } }
    }

    // MARK: Parts

    private var current: LoopVisual? { view?.current ?? loop.visual }

    private var now: some View {
        HStack(alignment: .top, spacing: 18) {
            LoopVisualTile(name: loop.name, visual: current, size: 104)
                .shadow(color: .black.opacity(0.14), radius: 14, y: 8)
            VStack(alignment: .leading, spacing: 8) {
                Text(loop.title).font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                if let idea = current?.idea, current?.pictureKind == .drawn {
                    Text(idea).font(.subheadline).foregroundStyle(Theme.ink2)
                }
                HStack(spacing: 6) {
                    if current?.isDrawing == true { OpenOMark(size: 13, look: .working, arc: Theme.pine, dot: Theme.pine) }
                    Text(status).font(.footnote).foregroundStyle(Theme.ink3)
                }
                Toggle(isOn: Binding(get: { current?.locked ?? false }, set: { on in Task { await change(.lock(on)) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Keep this picture").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                        Text("Claude stops changing it as the work grows.").font(.caption).foregroundStyle(Theme.ink3)
                    }
                }
                .tint(Theme.pine)
                .disabled(busy || view == nil)
                .accessibilityIdentifier("visual-keep")
            }
        }
    }

    private var status: String {
        guard let c = current else { return "Claude draws one once it knows what this loop is about." }
        if c.isDrawing { return "Claude is drawing new ones…" }
        if c.pictureKind == .pattern { return "Claude draws one once it knows what this loop is about." }
        if c.byYou { return "Your choice. Claude leaves it as it is." }
        return c.locked ? "Claude drew this, and keeps it as it is." : "Claude drew this, and updates it as the work takes shape."
    }

    private func heading(_ s: String) -> some View {
        Text(s.uppercased()).font(.caption.weight(.semibold)).tracking(0.8).foregroundStyle(Theme.ink3)
    }

    private func ideas(_ v: LoopVisualView) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Claude's ideas")
            HStack(alignment: .top, spacing: 12) {
                ForEach(v.variants) { idea in
                    Button { Task { await change(.pick(idea.id)) } } label: {
                        VStack(spacing: 8) {
                            Group {
                                if let image = LoopVisualTile.image(jpeg: idea.jpeg) {
                                    Image(uiImage: image).resizable().scaledToFill()
                                } else {
                                    LoopPatternView(name: loop.name)
                                }
                            }
                            .frame(width: 72, height: 72)
                            .clipShape(.rect(cornerRadius: 20, style: .continuous))
                            Text(idea.idea).font(.caption).foregroundStyle(idea.chosen ? Theme.ink : Theme.ink2)
                                .multilineTextAlignment(.center).lineLimit(3)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity)
                        .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(idea.chosen ? Theme.pine : Theme.line, lineWidth: idea.chosen ? 2 : 1))
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(busy)
                    .accessibilityIdentifier("visual-variant-\(idea.id)")
                    .accessibilityLabel(idea.idea)
                    .accessibilityAddTraits(idea.chosen ? .isSelected : [])
                }
            }
        }
    }

    private func colors(_ v: LoopVisualView) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Colour")
            HStack(spacing: 12) {
                ForEach(v.colors) { c in
                    Button { Task { await change(.color(c.id)) } } label: {
                        Circle().fill(Color(loopHex: c.hex)).frame(width: 34, height: 34)
                            .overlay(Circle().strokeBorder(.black.opacity(0.1), lineWidth: 1))
                            .padding(3)
                            .overlay(Circle().strokeBorder(v.colorId == c.id ? Theme.ink : .clear, lineWidth: 2))
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(busy)
                    .accessibilityIdentifier("visual-color-\(c.id)")
                    .accessibilityLabel(c.name)
                    .accessibilityAddTraits(v.colorId == c.id ? .isSelected : [])
                }
            }
        }
    }

    private var redo: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Ask Claude for another")
            TextField("More blue, a whisk instead of a loaf…", text: $note, axis: .vertical)
                .lineLimit(1...3)
                .focused($typing)
                .padding(.horizontal, 14).padding(.vertical, 11)
                .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                .accessibilityIdentifier("visual-note")
            Button {
                typing = false
                Task {
                    await change(.redo(note: note.trimmingCharacters(in: .whitespacesAndNewlines)))
                    note = ""
                }
            } label: {
                Label("Draw again", systemImage: "sparkles").font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.onPine)
                    .padding(.horizontal, 18).frame(minHeight: 44)
                    .background(Theme.pine, in: .capsule)
            }
            .buttonStyle(PressableStyle())
            .disabled(busy || current?.isDrawing == true)
            .accessibilityIdentifier("visual-redo")
            if let asked = view?.asked, !asked.isEmpty, current?.isDrawing == true {
                Text("Asked: \u{201C}\(asked)\u{201D}").font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
    }

    private var own: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Or use your own")
            HStack(spacing: 10) {
                TextField("🍞", text: $emoji)
                    .font(.title2).multilineTextAlignment(.center)
                    .frame(width: 64, height: 48)
                    .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                    .accessibilityLabel("An emoji")
                    .accessibilityIdentifier("visual-emoji")
                Button("Use emoji") { Task { await change(.emoji(emoji.trimmingCharacters(in: .whitespaces))) } }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                    .disabled(busy || emoji.trimmingCharacters(in: .whitespaces).isEmpty)
                Spacer(minLength: 0)
                PhotosPicker(selection: $photo, matching: .images) {
                    Label("Photo", systemImage: "photo").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                }
                .disabled(busy)
            }
            if current?.byYou == true {
                Button("Back to Claude's picture") { Task { await change(.claude) } }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                    .disabled(busy)
                    .padding(.top, 4)
            }
        }
    }

    // MARK: Talking to the Mac

    private func load() async {
        switch await model.ask(PhoneMethod.visualGet, [.string(loop.name)], as: LoopVisualView.self) {
        case let .success(v): view = v; problem = v.problem.map { "The last drawing didn't work: \($0)" }
        case let .failure(e): problem = message(e)
        }
    }

    private func change(_ c: LoopVisualChange) async {
        busy = true
        defer { busy = false }
        switch await model.ask(PhoneMethod.visualSet, [.string(loop.name), c.json], as: LoopVisualView.self) {
        case let .success(v):
            view = v
            problem = nil
            await model.refresh(.home)
        case let .failure(e): problem = message(e)
        }
    }

    /// A photo, made small enough for the route: about 40 KB through Connect.
    private func usePhoto(_ item: PhotosPickerItem?) async {
        guard let item, let data = try? await item.loadTransferable(type: Data.self) else { return }
        let max = model.state.connection.route == .lan ? 1_000_000 : 38_000
        guard let jpeg = SaveImage.jpeg(from: data, maxBytes: max) else {
            problem = "That photo couldn't be used."
            return
        }
        await change(.photo(jpeg.base64EncodedString()))
        photo = nil
    }

    private func message(_ e: AppModel.ParityError) -> String {
        switch e {
        case let .refused(m): m
        case .notDelivered: "Your Mac didn't answer. Changes to the picture need it awake."
        }
    }
}
