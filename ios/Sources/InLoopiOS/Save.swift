import InLoopKit
import PhotosUI
import SwiftUI
import UIKit

/// The Save sheet, open: what's being saved and where it goes by default.
struct SaveRequest: Identifiable {
    let id = UUID()
    var draft: SaveDraft
    var target: MoodboardSave.Target = .sort
}

/// The "Saved" confirmation: which save it follows, and a picture of it.
struct SavedToast: Equatable {
    var id: String
    var kind: MoodboardSave.Kind
    var preview: UIImage?
    var shownAt: Date
}

// MARK: Saving (ADR-057)

extension AppModel {
    /// The loops the Save sheet offers, from the last Today.
    var saveLoops: [SharedLoops.Loop] {
        (state.home?.value.loops ?? []).map { SharedLoops.Loop(name: $0.name, title: $0.title) }
    }

    /// Saves now (into the save outbox, on disk), then sends it if the Mac is there. Answers a
    /// problem when it couldn't be kept, so the sheet stays open with the draft.
    @discardableResult
    func save(_ s: MoodboardSave, image: Data?) async -> String? {
        guard let env = try? s.envelope(at: now) else { return "That couldn\u{2019}t be saved." }
        do {
            try await saves.enqueue(env, attachment: image, at: now)
        } catch {
            return "This iPhone couldn\u{2019}t keep it. Free up some space and try again."
        }
        saveItems = await saves.items
        previews.put(env.id, image: image)
        previews.prune(keeping: saveItems.map(\.id))
        showSaved(env.id, kind: s.kind, image: image)
        Task { await drainOutbox() }
        return nil
    }

    /// Saves made in the share sheet: into the save outbox (same command id each time, so a
    /// pick-up that's interrupted never sends one twice), then out of the shared folder.
    func pickUpShared() async {
        guard !launch.fixtures, isPaired, let drop = SaveDrop.shared() else { return }
        let pending = drop.pending()
        guard !pending.isEmpty else { return }
        // Only the share extension writes here: the share sheet works, so its card can go.
        noteSharedOnce()
        for p in pending {
            guard let env = try? p.save.envelope(id: p.id, at: p.savedAt) else { drop.remove(p); continue }
            do {
                let image = drop.image(p)
                try await saves.enqueue(env, attachment: image, at: p.savedAt)
                previews.put(env.id, image: image)
                drop.remove(p)
            } catch {
                break // out of space: they stay in the shared folder for next time
            }
        }
        saveItems = await saves.items
        previews.prune(keeping: saveItems.map(\.id))
        if let last = pending.last { showSaved(last.id, kind: last.save.kind, image: drop.image(last)) }
        await drainOutbox(force: true)
    }

    private func showSaved(_ id: String, kind: MoodboardSave.Kind, image: Data?) {
        let preview = image.flatMap { SaveImage.preview(from: $0, maxPixel: 160) }.map { UIImage(cgImage: $0) }
        withAnimation(.spring(duration: 0.35)) {
            savedToast = SavedToast(id: id, kind: kind, preview: preview, shownAt: Date())
        }
    }

    /// Hands the share extension this Mac's name and loops (App Group), when they change.
    func shareLoops() {
        guard !launch.fixtures, isPaired else { return }
        let next = SharedLoops(mac: macName, loops: saveLoops, takesSaves: macTakesSaves)
        if let c = currentSharedLoops, c.mac == next.mac, c.loops == next.loops, c.takesSaves == next.takesSaves { return }
        // Before any Today (a cold start, before the cache is read): don't blank a good list.
        if state.home == nil, currentSharedLoops == nil, SharedLoops.load() != nil { return }
        next.save()
        currentSharedLoops = next
    }

    /// Unpairing, or another Mac: saves not sent yet, and the extension's copy of the loops, go.
    func forgetSaves() async {
        await saves.clear()
        saveItems = []
        savedToast = nil
        saveFilings = [:]
        previews.clear()
        currentSharedLoops = nil
        guard !launch.fixtures else { return }
        SaveDrop.shared()?.clear()
        SharedLoops.remove()
    }

    /// Filings the Mac announced, as they arrive (events, and Today's list).
    func noteFilings(_ env: PhoneEnvelope) {
        let found = SaveFiling.announced(in: env)
        guard !found.isEmpty else { return }
        saveFilings.merge(found) { _, new in new }
        rememberSaveBoards()
    }

    /// Today's list of the last day's filings, however Today arrived (Wi-Fi, Connect, the cache).
    private var todayFilings: [String: SaveFiling] {
        Dictionary((state.home?.value.moodboardFiled ?? []).map { ($0.id, SaveFiling($0)) }, uniquingKeysWith: { a, _ in a })
    }

    /// What a save is doing, in words, for the confirmation: "Sorted into Crumb and Co by
    /// Claude" once the Mac says, "On its way" until then.
    func saveStatus(_ id: String) -> (subtitle: String, symbol: String, color: Color, settled: Bool) {
        guard let item = saveItems.first(where: { $0.id == id }) else { return ("On its way", "checkmark.circle.fill", Theme.pine, false) }
        let titles = Dictionary(saveLoops.map { ($0.name, $0.title) }, uniquingKeysWith: { a, _ in a })
        switch item.state {
        case .sent:
            // In the answer (a Mac that files at once), or announced once it's filed (ADR-056).
            let inbox = item.result?["id"]?.string
            let announced = inbox.flatMap { saveFilings[$0] ?? todayFilings[$0] }
            if let f = SaveFiling.from(result: item.result, titles: titles) ?? announced {
                let board = f.account ? "the moodboard every loop shares" : f.board
                return (f.byClaude ? "Sorted into \(board) by Claude" : f.account ? "On \(board)" : "On \(board)\u{2019}s moodboard",
                        "checkmark.circle.fill", Theme.pine, true)
            }
            switch item.save?.target {
            // With the Mac, which files it next (ADR-056): said as where it's going, not where it is.
            case let .loop(p, _)?: return ("For \(titles[p] ?? p)\u{2019}s moodboard", "checkmark.circle.fill", Theme.pine, true)
            case .account?: return ("For the moodboard every loop shares", "checkmark.circle.fill", Theme.pine, true)
            default: return ("On its way", "checkmark.circle.fill", Theme.pine, true)
            }
        case .rejected:
            return ("\(macName) couldn\u{2019}t take it: \(item.message ?? "try again")", "exclamationmark.circle.fill", Theme.red, true)
        case .queued where item.held == true:
            return ("Pictures go when you\u{2019}re on \(macName)\u{2019}s Wi-Fi", "wifi", Theme.ink2, true)
        case .waiting where item.relayed == true:
            return ("\(macName) gets it when it wakes", "tray.and.arrow.down.fill", Theme.ink2, true)
        case .queued where !reachable:
            return ("Goes to \(macName) when it\u{2019}s back", "clock.fill", Theme.ink2, true)
        default:
            return ("On its way", "checkmark.circle.fill", Theme.pine, false)
        }
    }
}

// MARK: Recent saves, for Today's moodboard peek

/// A small picture of each recent save that had one, kept after the outbox lets the full one go
/// (once the Mac has it), and the moodboard each landed on once the Mac said: its answer and its
/// announcements don't outlive a launch, and Today lists only the last day's filings. On disk in
/// Caches, so the system may clear it; in memory for fixture runs and the demo.
@MainActor
final class SavePreviews {
    private let directory: URL?
    private var memory: [String: UIImage] = [:]
    private(set) var boards: [String: String] = [:]

    init(persist: Bool) {
        directory = persist
            ? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appending(path: "save-previews")
            : nil
        if let directory {
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            if let data = try? Data(contentsOf: directory.appending(path: "boards.json")),
               let b = try? JSONDecoder().decode([String: String].self, from: data) { boards = b }
        }
    }

    /// Remembers where saves went (the ones not known yet).
    func remember(_ found: [String: String]) {
        let new = found.filter { boards[$0.key] != $0.value }
        guard !new.isEmpty else { return }
        boards.merge(new) { _, n in n }
        writeBoards()
    }

    private func writeBoards() {
        guard let directory, let data = try? JSONEncoder().encode(boards) else { return }
        try? data.write(to: directory.appending(path: "boards.json"), options: .atomic)
    }

    func put(_ id: String, image: Data?) {
        guard let image, let small = SaveImage.preview(from: image, maxPixel: 360) else { return }
        let ui = UIImage(cgImage: small)
        memory[id] = ui
        if let url = file(id), let jpeg = ui.jpegData(compressionQuality: 0.8) { try? jpeg.write(to: url, options: .atomic) }
    }

    func image(_ id: String) -> UIImage? {
        if let m = memory[id] { return m }
        guard let url = file(id), let data = try? Data(contentsOf: url), let ui = UIImage(data: data) else { return nil }
        memory[id] = ui
        return ui
    }

    /// Only the saves the outbox still lists (a week) keep their picture.
    func prune(keeping ids: [String]) {
        let keep = Set(ids)
        memory = memory.filter { keep.contains($0.key) }
        if boards.keys.contains(where: { !keep.contains($0) }) {
            boards = boards.filter { keep.contains($0.key) }
            writeBoards()
        }
        guard let directory, let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return }
        let files = Set(keep.compactMap { file($0)?.lastPathComponent } + ["boards.json"])
        for name in names where !files.contains(name) { try? FileManager.default.removeItem(at: directory.appending(path: name)) }
    }

    func clear() {
        memory = [:]
        boards = [:]
        if let directory { try? FileManager.default.removeItem(at: directory) }
        if let directory { try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
    }

    private func file(_ id: String) -> URL? {
        let safe = String(id.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" })
        return directory?.appending(path: safe + ".jpg")
    }
}

extension AppModel {
    /// The latest saves from this iPhone, newest first (the outbox keeps a week of them).
    var recentSaves: [OutboxItem] {
        saveItems.filter { $0.save != nil && $0.state != .rejected }.sorted { $0.createdAt > $1.createdAt }
    }

    /// Where a save is, in a word or two, under its tile: the moodboard it's on, or "Sorting".
    func saveBoard(_ id: String) -> String {
        guard let item = saveItems.first(where: { $0.id == id }) else { return "On its way" }
        if let known = previews.boards[id] ?? filedBoard(item) { return known }
        let titles = Dictionary(saveLoops.map { ($0.name, $0.title) }, uniquingKeysWith: { a, _ in a })
        switch item.save?.target {
        case let .loop(p, _)?: return titles[p] ?? p
        case .account?: return "Everything"
        default: return item.state == .sent ? "Claude is sorting it" : "On its way"
        }
    }

    /// The moodboard a sent save landed on, from the Mac's answer, its announcement or Today's
    /// list of the last day's filings.
    private func filedBoard(_ item: OutboxItem) -> String? {
        guard item.state == .sent else { return nil }
        let titles = Dictionary(saveLoops.map { ($0.name, $0.title) }, uniquingKeysWith: { a, _ in a })
        let inbox = item.result?["id"]?.string
        guard let f = SaveFiling.from(result: item.result, titles: titles) ?? inbox.flatMap({ saveFilings[$0] ?? todayFilings[$0] })
        else { return nil }
        return f.account ? "Everything" : f.board
    }

    /// Keeps where each save landed (Caches), so a tile still says it after a relaunch and once
    /// Today stops listing the filing. Run when saves, filings or Today change.
    func rememberSaveBoards() {
        var found: [String: String] = [:]
        for item in saveItems where previews.boards[item.id] == nil {
            if let b = filedBoard(item) { found[item.id] = b }
        }
        previews.remember(found)
    }

    /// Fixture runs and the demo: a few things already saved this week, so the peek isn't empty.
    func seedFixtureSaves() async {
        guard launch.fixtures, launch.show == .today || launch.show == .live || launch.demo,
              let dir = Bundle.main.url(forResource: "Fixtures", withExtension: nil), await saves.items.isEmpty else { return }
        let picture = { (name: String) in (try? Data(contentsOf: dir.appending(path: "demo/stage/\(name)"))).flatMap { SaveImage.jpeg(from: $0) } }
        let seeds: [(MoodboardSave, Data?, TimeInterval)] = [
            (MoodboardSave(from: .share, target: .loop("running"), kind: .text, text: "Flat loops by the river before 7. Never two hard days in a row."),
             nil, -30 * 3600),
            (MoodboardSave(from: .share, target: .loop("party"), kind: .text, text: "Long tables under the pear tree, paper lanterns, nobody in a hurry.",
                           note: "The feel for Mia's party"), nil, -26 * 3600),
            (MoodboardSave(from: .share, target: .account, kind: .link, url: "https://www.kinfolk.com/bakeries-with-soul/", title: "Bakeries with soul"), nil, -5 * 3600),
            (MoodboardSave(from: .phone, kind: .image, note: "The warm cream and the hand-drawn logo"), picture("crumb-before.jpg"), -40 * 60),
        ]
        for (save, image, ago) in seeds {
            guard let env = try? save.envelope(at: now.addingTimeInterval(ago)) else { continue }
            _ = try? await saves.enqueue(env, attachment: image, at: now.addingTimeInterval(ago))
            previews.put(env.id, image: image)
        }
        saveItems = await saves.items
        await drainOutbox(force: true)
    }
}

// MARK: The Save button

/// Save: a photo, the camera, a link or a note, for the moodboards. On Today it's "Sort it for
/// me" by default; on a loop's page, that loop.
struct SaveMenu<Label: View>: View {
    @Environment(AppModel.self) private var model
    var target: MoodboardSave.Target = .sort
    @ViewBuilder var label: () -> Label

    @State private var picking = false
    @State private var picked: PhotosPickerItem?
    @State private var camera = false

    var body: some View {
        Menu {
            Section("Save to moodboard") {
            Button { picking = true } label: { SwiftUI.Label("Choose a photo", systemImage: "photo.on.rectangle") }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { camera = true } label: { SwiftUI.Label("Take a photo", systemImage: "camera") }
            }
            Button { open(.link()) } label: { SwiftUI.Label("Paste a link", systemImage: "link") }
            Button { open(.note()) } label: { SwiftUI.Label("Write a note", systemImage: "text.quote") }
            }
        } label: { label() }
        .photosPicker(isPresented: $picking, selection: $picked, matching: .images, preferredItemEncoding: .compatible)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) { open(.image(data)) }
            }
        }
        .fullScreenCover(isPresented: $camera) {
            CameraPicker { data in
                camera = false
                if let data { open(.image(data)) }
            }
            .ignoresSafeArea()
        }
    }

    private func open(_ draft: SaveDraft) {
        model.saving = SaveRequest(draft: draft, target: target)
    }
}

/// The camera, for "Take a photo".
struct CameraPicker: UIViewControllerRepresentable {
    var done: (Data?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let c = UIImagePickerController()
        c.sourceType = .camera
        c.delegate = context.coordinator
        return c
    }

    func updateUIViewController(_ c: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (Data?) -> Void
        init(done: @escaping (Data?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done((info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.9))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// The sheet, from the app.
struct AppSaveSheet: View {
    @Environment(AppModel.self) private var model
    let request: SaveRequest

    var body: some View {
        SaveSheet(draft: request.draft, target: request.target, loops: model.saveLoops, from: .phone,
                  macName: model.macName, onCancel: { model.saving = nil }) { save, image in
            let problem = await model.save(save, image: image)
            if problem == nil { model.saving = nil }
            return problem
        }
    }
}

/// "Saved", small, at the bottom: then what the Mac did with it. Goes by itself.
struct SavedToastView: View {
    @Environment(AppModel.self) private var model
    let toast: SavedToast

    var body: some View {
        let s = model.saveStatus(toast.id)
        HStack(spacing: 12) {
            if let p = toast.preview {
                Image(uiImage: p).resizable().scaledToFill().frame(width: 40, height: 40)
                    .clipShape(.rect(cornerRadius: 8, style: .continuous))
            } else {
                Image(systemName: toast.kind == .link ? "link" : "text.quote")
                    .font(.body.weight(.semibold)).foregroundStyle(Theme.pine)
                    .frame(width: 40, height: 40).background(Theme.pineSoft, in: .rect(cornerRadius: 8, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Image(systemName: s.symbol).foregroundStyle(s.color)
                    Text("Saved").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                }
                Text(s.subtitle).font(.footnote).foregroundStyle(Theme.ink2).lineLimit(2)
                    .contentTransition(.opacity)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .onTapGesture { withAnimation { model.savedToast = nil } }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("saved-toast")
        .animation(.easeOut(duration: 0.2), value: s.subtitle)
        // Stays while it's on its way, then a few seconds once it has landed (or can't yet).
        .task(id: "\(toast.id)|\(s.settled)") {
            if model.launch.show == .saved { return } // the screenshot of it
            try? await Task.sleep(for: .seconds(s.settled ? 4 : 12))
            guard !Task.isCancelled, model.savedToast?.id == toast.id else { return }
            withAnimation(.easeOut(duration: 0.3)) { model.savedToast = nil }
        }
    }
}

// MARK: Today's moodboard peek

/// The last few things saved from this iPhone, pinned up like a cork board: a little tilted,
/// with where each one went under it. Says once what a moodboard is for. "Moodboards" in the
/// header switches to the Moodboard tab, and a tile opens the board it went to (preview v5).
struct MoodboardPeek: View {
    @Environment(AppModel.self) private var model
    @Environment(\.todayActions) private var actions

    var body: some View {
        if model.macTakesSaves != false {
            let saves = Array(model.recentSaves.prefix(12))
            TodaySection(title: "Moodboard",
                         subtitle: "Pictures, links and notes Claude looks at before it makes anything.") {
                TodayAccessoryButton(title: "Moodboards") { actions.moodboards() }
                    .accessibilityIdentifier("today-moodboards")
                    .accessibilityHint("Opens the Moodboard tab")
            } content: {
                if saves.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        SaveMenu {
                            Label("Save the first one", systemImage: "pin.fill")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 16).frame(minHeight: 40)
                                .background(Theme.pineSoft, in: .capsule)
                                .foregroundStyle(Theme.pine)
                        }
                        .accessibilityIdentifier("save-menu-first")
                        shareHint
                    }
                    .card(padding: 16)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        ScrollView(.horizontal) {
                            HStack(alignment: .top, spacing: 14) {
                                ForEach(Array(saves.enumerated()), id: \.element.id) { i, item in
                                    Button { actions.openBoard(item.savedRoute) } label: {
                                        SaveTile(item: item, tilt: [-1.2, 0.8, -0.6, 1.2, -0.9, 0.6][i % 6])
                                    }
                                    .buttonStyle(PressableStyle())
                                    .accessibilityHint("Opens the moodboard it's on")
                                }
                            }
                            .padding(.horizontal, 20).padding(.vertical, 8)
                        }
                        .scrollIndicators(.hidden)
                        .padding(.horizontal, -20)
                        shareHint
                    }
                }
            }
        }
    }

    /// The share sheet keeps the app's name, so it's said here.
    private var shareHint: some View {
        Text("Or in any app, tap Share, then In the Loop.")
            .font(.footnote).foregroundStyle(Theme.ink3)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// One save, pinned up: the picture, the link or the note on a paper card, then the moodboard
/// it's on and when.
struct SaveTile: View {
    @Environment(AppModel.self) private var model
    let item: OutboxItem
    var tilt: Double

    var body: some View {
        let save = item.save
        VStack(alignment: .leading, spacing: 8) {
            face(save)
                .frame(width: 112, height: 112)
                .clipShape(.rect(cornerRadius: 8, style: .continuous))
                .padding(5)
                .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
                .shadow(color: .black.opacity(0.10), radius: 6, y: 3)
                .rotationEffect(.degrees(tilt))
            VStack(alignment: .leading, spacing: 1) {
                Text(model.saveBoard(item.id)).font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink2).lineLimit(1)
                Text(Words.ago(item.createdAt, now: model.now)).font(.caption).foregroundStyle(Theme.ink3).lineLimit(1)
            }
            .padding(.horizontal, 4)
        }
        .frame(width: 122)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label(save))
    }

    @ViewBuilder private func face(_ save: MoodboardSave?) -> some View {
        switch save?.kind {
        case .image?:
            if let image = model.previews.image(item.id) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                ZStack {
                    Theme.pineSoft
                    Image(systemName: "photo").font(.title2).foregroundStyle(Theme.pine)
                }
            }
        case .link?:
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: "link").font(.subheadline.weight(.bold)).foregroundStyle(Theme.pine)
                Spacer(minLength: 0)
                Text(save?.title ?? host(save?.url) ?? "A link")
                    .font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(3)
                if let h = host(save?.url) { Text(h).font(.caption2).foregroundStyle(Theme.ink3).lineLimit(1) }
            }
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Theme.pineSoft.opacity(0.6))
        default:
            Text(save?.text ?? save?.note ?? "")
                .font(Theme.serif(.body))
                .foregroundStyle(Theme.amberInk)
                .lineLimit(5)
                .minimumScaleFactor(0.8)
                .padding(10)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(Theme.amberSoft)
        }
    }

    private func host(_ url: String?) -> String? {
        url.flatMap(URL.init(string:))?.host()?.replacingOccurrences(of: "www.", with: "")
    }

    private func label(_ save: MoodboardSave?) -> String {
        let what = switch save?.kind {
        case .image?: "A picture"
        case .link?: "A link, \(save?.title ?? host(save?.url) ?? "")"
        default: "A note, \(save?.text ?? "")"
        }
        return "\(what). \(model.saveBoard(item.id)), \(Words.ago(item.createdAt, now: model.now))."
    }
}
