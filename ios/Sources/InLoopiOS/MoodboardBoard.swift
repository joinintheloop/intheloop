import InLoopKit
import PhotosUI
import SwiftUI

/// One moodboard, open: a cork board with Claude's reading pinned on top, the Mac's filter
/// chips, and the pins in two columns like Pinterest, each a little crooked.
struct BoardView: View {
    let key: String?
    @Environment(AppModel.self) private var model
    @Environment(MoodPictures.self) private var pictures
    @State private var filter: MoodFilter
    @State private var open: PhonePin?
    @State private var adding: AddPinKind?
    @State private var editing: PhonePin?
    @State private var removing: PhonePin?
    @State private var said: String?
    @State private var problem: String?
    @State private var reading = false
    @State private var picking = false
    @State private var picked: PhotosPickerItem?
    @State private var camera = false

    init(key: String?) {
        self.key = key
        _filter = State(initialValue: MoodFilter.remembered(key))
    }

    var body: some View {
        let stamped = model.state.boards[key ?? ""]
        let board = stamped?.value
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header(board)
                if let line = model.moodAwayLine(since: stamped?.receivedAt), board != nil {
                    MoodAwayNote(text: model.state.boardIsStale(key) ? line + " It\u{2019}s changed there since, and updates here once your Mac is back." : line)
                }
                if let said { MoodBanner(text: said, symbol: "checkmark.circle.fill", tint: Theme.pine) }
                if let problem { MoodBanner(text: problem, symbol: "exclamationmark.circle.fill", tint: Theme.red) }
                if let board {
                    content(board)
                } else if !model.online {
                    MoodMessage(title: "Your Mac is asleep", line: "This moodboard shows here once it\u{2019}s awake.")
                } else {
                    BoardSkeleton()
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 40)
        }
        .scrollIndicators(.hidden)
        .background(CorkBackground(fullScreen: true))
        .refreshable { await model.refresh(.board(key)) }
        .task(id: "\(key ?? "")|\(model.reachable)") {
            await model.refresh(.board(key))
            // Screenshots (MoodRoute.launch): a pin open, or the Add sheet.
            let l = MoodRoute.launch
            if l.count == 3, l[1] == (key ?? "account") {
                if l[0] == "pin" { open = (board?.pins ?? []).first { $0.id == l[2] } ?? model.state.board(key)?.pins.first { $0.id == l[2] } }
                if l[0] == "add" { adding = AddPinKind(rawValue: l[2]) }
            }
        }
        // Through Connect nothing pushes a board's changes: read it again while it's open.
        .task(id: model.state.connection.route) {
            while !Task.isCancelled, model.state.connection.route == .cloud {
                try? await Task.sleep(for: .seconds(30))
                if !Task.isCancelled { await model.refresh(.board(key)) }
            }
        }
        // The list says this board changed since: read it again.
        .onChange(of: model.state.boardIsStale(key)) { _, stale in
            if stale { Task { await model.refresh(.board(key)) } }
        }
        .onChange(of: board?.reading) { _, now in if now != true, reading { reading = false } }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { addMenu }
        }
        .sheet(item: $open) { pin in
            PinSheet(pin: pin, boardKey: key) { words in withAnimation { said = words } }
        }
        .sheet(item: $adding) { kind in
            AddPinSheet(kind: kind, boardTitle: board?.title ?? model.boardTitle(key)) { add in
                let failed = await model.moodAdd(key, add)
                if failed == nil { withAnimation { said = "Pinned. Claude reads it next time it looks." } }
                return failed
            }
        }
        .sheet(item: $editing) { pin in
            EditPinSheet(pin: pin) { change in
                let failed = await model.moodChange(pin.inheritedFrom?.key ?? key, change)
                if failed == nil { withAnimation { said = "Saved." } }
                return failed
            }
        }
        .confirmationDialog("Take this off the moodboard?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { pin in
            Button("Remove", role: .destructive) { Task { await remove(pin) } }
        } message: { pin in
            Text("Claude stops using \u{201c}\(pin.label)\u{201d}\(pin.inheritedFrom.map { " on \($0.title) and every board under it" } ?? "").")
        }
        .photosPicker(isPresented: $picking, selection: $picked, matching: .images, preferredItemEncoding: .compatible)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task { if let data = try? await item.loadTransferable(type: Data.self) { savePhoto(data) } }
        }
        .fullScreenCover(isPresented: $camera) {
            CameraPicker { data in
                camera = false
                if let data { savePhoto(data) }
            }
            .ignoresSafeArea()
        }
        .task(id: said) {
            guard said != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            withAnimation { said = nil }
        }
    }

    // MARK: Parts

    private func header(_ board: BoardSnapshot?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(board?.title ?? model.boardTitle(key))
                .font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
            if let board {
                let above = board.inherits.filter { $0.count > 0 }
                if key == nil {
                    Text("Every loop\u{2019}s Claude sees these.").font(.subheadline).foregroundStyle(Theme.ink2)
                } else if !above.isEmpty {
                    // One line when it fits; else "Claude also sees" over one link a line.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 4) {
                            Text("Claude also sees").foregroundStyle(Theme.ink2)
                            ForEach(Array(above.enumerated()), id: \.offset) { i, a in
                                aboveLink(a)
                                if i < above.count - 1 { Text("and").foregroundStyle(Theme.ink2) }
                            }
                        }
                        .fixedSize()
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Claude also sees").foregroundStyle(Theme.ink2)
                            ForEach(Array(above.enumerated()), id: \.offset) { _, a in aboveLink(a) }
                        }
                    }
                    .font(.subheadline)
                }
            }
        }
        .foregroundStyle(Theme.ink)
    }

    private func aboveLink(_ a: BoardSnapshot.Inherit) -> some View {
        NavigationLink(value: MoodRoute.board(a.key)) {
            Text(a.title).underline().foregroundStyle(Theme.pine).multilineTextAlignment(.leading)
        }
    }

    @ViewBuilder private func content(_ board: BoardSnapshot) -> some View {
        let all = board.pins + (board.fromAbove ?? [])
        let empty = all.isEmpty && board.words.isEmpty
        if empty {
            MoodEmptyBoard(isAccount: key == nil)
        } else {
            SummaryCard(board: board, reading: reading || board.reading == true, onRead: { Task { await readAgain() } })
            let chips = MoodFilter.chips(all)
            let active = chips.contains(where: { $0.filter == filter }) ? filter : .all
            if !chips.isEmpty {
                FilterChips(chips: chips, active: active) { f in
                    withAnimation(.snappy(duration: 0.25)) { filter = f }
                    MoodFilter.remember(f, for: key)
                }
            }
            let shown = all.filter { active == .all || MoodFilter.of($0) == active }
            Masonry(items: masonryItems(board, shown: shown, showWords: active == .all), spacing: 12) { item in
                switch item {
                case let .words(w):
                    WordsCard(words: w, isAccount: key == nil)
                case let .pin(p):
                    Button { open = p } label: { PinCard(pin: p, boardKey: p.inheritedFrom?.key ?? key) }
                        .buttonStyle(PinPressStyle(tilt: Cork.tilt(p.id)))
                        .contextMenu { pinMenu(p) }
                        .accessibilityLabel("\(p.label)\(p.inheritedFrom.map { ", from \($0.title)" } ?? "")")
                        .accessibilityHint("Opens it")
                }
            }
            if let more = board.more, more > 0 {
                Text("\(more) older pins are on your Mac.").font(.footnote).foregroundStyle(Theme.ink2)
                    .frame(maxWidth: .infinity).padding(.top, 4)
            }
        }
    }

    @ViewBuilder private func pinMenu(_ p: PhonePin) -> some View {
        Button { editing = p } label: { Label("Edit", systemImage: "pencil") }
        Menu {
            ForEach(moveTargets(p)) { b in
                Button(b.title) { Task { await move(p, to: b.key) } }
            }
        } label: { Label("Move to", systemImage: "arrow.right.square") }
        Button(role: .destructive) { removing = p } label: { Label("Remove", systemImage: "trash") }
    }

    private var addMenu: some View {
        Menu {
            Section {
                Button { picking = true } label: { Label("Choose a photo", systemImage: "photo.on.rectangle") }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { camera = true } label: { Label("Take a photo", systemImage: "camera") }
                }
            }
            Section {
                Button { adding = .link } label: { Label("Link", systemImage: "link") }
                Button { adding = .note } label: { Label("Note", systemImage: "note.text") }
                Button { adding = .quote } label: { Label("Quote", systemImage: "text.quote") }
                Button { adding = .color } label: { Label("Color", systemImage: "paintpalette") }
            }
        } label: {
            Label("Add", systemImage: "plus")
                .labelStyle(.titleAndIcon)
                .font(.subheadline.weight(.semibold))
        }
        .accessibilityIdentifier("board-add")
        .accessibilityHint("Pin a photo, link, note, quote or color here")
    }

    // MARK: Actions

    private func savePhoto(_ data: Data) {
        // Pictures go through the Save sheet's `moodboard:save`, aimed at this board.
        model.saving = SaveRequest(draft: .image(data), target: model.saveTarget(for: key))
    }

    private func readAgain() async {
        reading = true
        problem = nil
        if let failed = await model.moodRead(key) {
            reading = false
            withAnimation { problem = failed }
            return
        }
        // The reading lands in the board's summary, which nothing announces: look again every
        // few seconds until it's there (or the Mac stops reading), for up to two minutes.
        let before = model.state.board(key)?.summary?.at
        for _ in 0..<24 {
            try? await Task.sleep(for: .seconds(5))
            if Task.isCancelled { break }
            await model.refresh(.board(key))
            let b = model.state.board(key)
            if b?.summary?.at != before || b?.reading == false { break }
        }
        reading = false
    }

    private func remove(_ p: PhonePin) async {
        problem = nil
        if let failed = await model.moodChange(p.inheritedFrom?.key ?? key, ["op": "remove", "id": .string(p.id)]) {
            withAnimation { problem = failed }
        } else {
            withAnimation { said = "Removed." }
        }
    }

    private func move(_ p: PhonePin, to: String?) async {
        problem = nil
        let target: JSONValue = to.map(JSONValue.string) ?? .null
        if let failed = await model.moodChange(p.inheritedFrom?.key ?? key, ["op": "move", "id": .string(p.id), "to": target]) {
            withAnimation { problem = failed }
        } else {
            withAnimation { said = "Moved to \(model.boardTitle(to))." }
        }
    }

    private func moveTargets(_ p: PhonePin) -> [MoodboardsSnapshot.Board] {
        let from = p.inheritedFrom?.key ?? key
        return (model.state.moodboards?.value.boards ?? []).filter { $0.key != from }
    }

    private func masonryItems(_ b: BoardSnapshot, shown: [PhonePin], showWords: Bool) -> [MasonryItem] {
        (showWords ? b.words.map { MasonryItem.words($0) } : []) + shown.map { .pin($0) }
    }
}

// MARK: - What this moodboard says

/// Claude's reading of the board, pinned on top in Claude's serif. Short at first: the line and
/// the palette; the rest a tap away.
struct SummaryCard: View {
    let board: BoardSnapshot
    let reading: Bool
    let onRead: () -> Void
    @State private var more = false
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let s = board.summary
        if board.pins.count >= 2 || s != nil {
            VStack(alignment: .leading, spacing: 12) {
                let head = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
                head {
                    Text("What this moodboard says").font(.footnote.weight(.semibold)).foregroundStyle(Cork.paperInk2)
                    if !type.isAccessibilitySize { Spacer(minLength: 8) }
                    if reading {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.mini)
                            Text("Claude is looking\u{2026}").font(.footnote).foregroundStyle(Cork.paperInk3)
                        }
                    } else {
                        Button(action: onRead) {
                            Label("Read again", systemImage: "arrow.clockwise").font(.footnote.weight(.medium))
                        }
                        .foregroundStyle(Cork.pine)
                        .accessibilityHint("Claude reads the board again now, on your Mac")
                        .accessibilityIdentifier("read-again")
                    }
                }
                if let s {
                    Text(s.oneLine).font(Theme.serif(.title3)).foregroundStyle(Cork.paperInk)
                        .fixedSize(horizontal: false, vertical: true)
                    if !s.palette.isEmpty {
                        HStack(spacing: 6) {
                            ForEach(s.palette, id: \.self) { c in
                                if let color = Color(hex: c) {
                                    Circle().fill(color).frame(width: 22, height: 22)
                                        .overlay(Circle().strokeBorder(.black.opacity(0.1), lineWidth: 1))
                                        .accessibilityLabel(c)
                                } else {
                                    Text(c).font(.caption).foregroundStyle(Cork.paperInk2)
                                }
                            }
                        }
                    }
                    if more {
                        VStack(alignment: .leading, spacing: 10) {
                            part("Style", s.style)
                            part("References", s.references)
                            part("Avoid", s.avoid)
                        }
                        .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                    HStack {
                        if !s.style.isEmpty || !s.references.isEmpty || !s.avoid.isEmpty {
                            Button { withAnimation(.snappy) { more.toggle() } } label: {
                                HStack(spacing: 4) {
                                    Text(more ? "Less" : "Style, references, what to avoid")
                                    Image(systemName: "chevron.down").rotationEffect(.degrees(more ? 180 : 0))
                                }
                                .font(.footnote.weight(.semibold))
                            }
                            .foregroundStyle(Cork.pine)
                        }
                        Spacer(minLength: 0)
                    }
                    if s.due, !reading {
                        Text("You\u{2019}ve added to it since. Claude reads it again soon.")
                            .font(.footnote).foregroundStyle(Cork.paperInk3)
                    }
                } else if !reading {
                    Text("Claude reads the board in a moment.").font(.subheadline).foregroundStyle(Cork.paperInk2)
                }
            }
            .padding(.horizontal, 18).padding(.top, 20).padding(.bottom, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Cork.paper, in: .rect(cornerRadius: 6, style: .continuous))
            .shadow(color: Cork.shadow, radius: 9, y: 6)
            .overlay(alignment: .top) { Pushpin().offset(y: -6) }
            .rotationEffect(.degrees(-0.5))
            .padding(.top, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("mood-says")
        }
    }

    @ViewBuilder private func part(_ label: String, _ text: String) -> some View {
        if !text.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(label.uppercased()).font(.caption2.weight(.semibold)).tracking(0.6).foregroundStyle(Cork.paperInk3)
                Text(text).font(Theme.serif(.body)).foregroundStyle(Cork.paperInk).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

// MARK: - Filters

/// The chips: All and each kind that's there, single-select, like the Mac's.
struct FilterChips: View {
    let chips: [(filter: MoodFilter, count: Int)]
    let active: MoodFilter
    let pick: (MoodFilter) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(chips, id: \.filter) { c in
                    let on = c.filter == active
                    Button { pick(c.filter) } label: {
                        HStack(spacing: 6) {
                            if on { Circle().fill(Theme.amber).frame(width: 6, height: 6) }
                            Text(c.filter.label).font(.subheadline.weight(.semibold))
                            Text("\(c.count)").font(.caption.weight(.semibold).monospacedDigit()).opacity(0.7)
                        }
                        .padding(.horizontal, 13).frame(minHeight: 36)
                        .foregroundStyle(on ? Theme.onPine : Cork.paperInk)
                        .background(on ? Theme.pine : Cork.paper, in: .capsule)
                        .shadow(color: Cork.shadow.opacity(on ? 0.6 : 0.35), radius: on ? 4 : 2, y: 1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(c.filter.label), \(c.count)")
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .padding(.vertical, 6).padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .padding(.horizontal, -16)
    }
}

// MARK: - The masonry

enum MasonryItem: Identifiable {
    case words(BoardSnapshot.Words)
    case pin(PhonePin)

    var id: String {
        switch self {
        case let .words(w): "words/\(w.label)"
        case let .pin(p): "\(p.inheritedFrom?.key ?? "")/\(p.id)"
        }
    }

    /// Roughly how tall it is for its width: enough to keep the two columns even.
    func height(width: CGFloat, thumb: UIImage?) -> CGFloat {
        switch self {
        case let .words(w): return 70 + CGFloat(w.lines.count) * 44
        case let .pin(p):
            let words = CGFloat(((p.title?.count ?? 0) + (p.why?.count ?? 0)) / 22 + 1) * 18
            switch p.kind {
            case "image":
                let ratio = thumb.map { $0.size.height / max($0.size.width, 1) } ?? 1.2
                return width * ratio + words + 16
            case "color": return width * 0.7 + 44
            case "note", "quote": return CGFloat((p.text?.count ?? 0) / 18 + 1) * 22 + words + 32
            case "link":
                // The picture or the tile, then up to two lines of title and the host (ADR-068).
                let top = p.linkShape == .wide || p.linkShape == .own ? width / p.linkRatio : width / 2.3
                let title = CGFloat(min(((p.title?.count ?? 0) / 20) + 1, 2)) * 19
                let why = CGFloat((p.why?.count ?? 0) / 22 + (p.why == nil ? 0 : 1)) * 18
                return top + title + why + 40
            default: return 80 + words
            }
        }
    }
}

/// Two columns, each item into the shorter one, like Pinterest.
struct Masonry<Cell: View>: View {
    let items: [MasonryItem]
    var spacing: CGFloat = 12
    @ViewBuilder let cell: (MasonryItem) -> Cell
    @Environment(MoodPictures.self) private var pictures
    @State private var width: CGFloat = 170

    var body: some View {
        let cols = columns()
        HStack(alignment: .top, spacing: spacing) {
            ForEach(0..<2, id: \.self) { c in
                LazyVStack(spacing: spacing + 4) {
                    ForEach(cols[c]) { item in cell(item) }
                }
                .frame(maxWidth: .infinity, alignment: .top)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = max(100, ($0 - spacing) / 2) }
    }

    private func columns() -> [[MasonryItem]] {
        var cols: [[MasonryItem]] = [[], []]
        var heights: [CGFloat] = [0, 0]
        for item in items {
            let thumb: UIImage? = if case let .pin(p) = item { pictures.thumb(p) } else { nil }
            let i = heights[0] <= heights[1] ? 0 : 1
            cols[i].append(item)
            heights[i] += item.height(width: width, thumb: thumb) + spacing
        }
        return cols
    }
}

/// A pin straightens and lifts a little when you reach for it, as on the Mac.
struct PinPressStyle: ButtonStyle {
    let tilt: Double
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .rotationEffect(.degrees(configuration.isPressed ? 0 : tilt))
            .scaleEffect(configuration.isPressed ? 1.02 : 1)
            .animation(.spring(duration: 0.25), value: configuration.isPressed)
    }
}

// MARK: - States

/// A board with nothing on it yet: how things get here.
struct MoodEmptyBoard: View {
    let isAccount: Bool
    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 6).fill(Cork.paper).frame(width: 92, height: 72)
                    .rotationEffect(.degrees(-6)).offset(x: -18, y: 6)
                    .shadow(color: Cork.shadow, radius: 5, y: 3)
                RoundedRectangle(cornerRadius: 6).fill(Cork.notePaper).frame(width: 84, height: 84)
                    .rotationEffect(.degrees(5)).offset(x: 24, y: -2)
                    .shadow(color: Cork.shadow, radius: 5, y: 3)
                Pushpin(size: 14).offset(x: 24, y: -42)
            }
            .frame(height: 110)
            .accessibilityHidden(true)
            Text("Pin what you like here.").font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
            Text(isAccount
                 ? "Share anything to In the Loop from Safari, Photos or any app. Every loop\u{2019}s Claude looks at what\u{2019}s here."
                 : "Share anything to In the Loop from Safari, Photos or any app and pick this loop, or tap Add.")
                .font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40).padding(.horizontal, 20)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("board-empty")
    }
}

struct BoardSkeleton: View {
    var body: some View {
        VStack(spacing: 16) {
            RoundedRectangle(cornerRadius: 6).fill(Cork.paper.opacity(0.6)).frame(height: 130)
            HStack(alignment: .top, spacing: 12) {
                VStack(spacing: 14) { block(180); block(120) }
                VStack(spacing: 14) { block(110); block(200) }
            }
        }
        .accessibilityLabel("Loading the moodboard")
    }

    private func block(_ h: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 6).fill(Cork.paper.opacity(0.6)).frame(height: h)
    }
}
