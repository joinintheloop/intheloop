import InLoopKit
import SwiftUI

/// A piece of work at phone size, full screen like Photos: a deck as slide cards you swipe
/// through, a page, document or sheet as one long scroll, as the Mac pictured them (`work:view`).
/// Point at a spot and tell Claude what to change there: it becomes a note on the work (feedback,
/// through the outbox, so it waits for a sleeping Mac). The ⋯ menu makes or opens a Google copy.
struct WorkViewer: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let project: String
    let piece: WorkPiece
    var export: PhoneExport?

    @State private var viewer: WorkViewerModel
    @State private var page = 1
    @State private var pointing = false
    @State private var pointed: WorkViewerModel.Pointed?
    @State private var asking = false
    @State private var note = ""
    @State private var toast: String?
    @State private var exporting = false
    @State private var made: PhoneExport?
    @FocusState private var noteFocused: Bool

    init(project: String, piece: WorkPiece, export: PhoneExport? = nil) {
        self.project = project
        self.piece = piece
        self.export = export
        _viewer = State(initialValue: WorkViewerModel(project: project, piece: piece))
    }

    static let ground = Color.rgb(0x101614)

    var body: some View {
        ZStack {
            Self.ground.ignoresSafeArea()
            content
        }
        .safeAreaInset(edge: .top, spacing: 0) { topBar }
        .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        .overlay(alignment: .top) {
            if let toast {
                Text(toast).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.call)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(Theme.callPine, in: .capsule)
                    .padding(.top, 70)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .preferredColorScheme(.dark)
        .sensoryFeedback(.selection, trigger: pointed?.page)
        .task {
            await viewer.start(model)
            if let n = LoopShot.value("INLOOP_WORK_PAGE").flatMap(Int.init) { page = n; await viewer.load(n, model) }
            if let xy = LoopShot.value("INLOOP_WORK_POINT")?.split(separator: ",").compactMap({ Double($0) }), xy.count == 2 {
                try? await Task.sleep(for: .milliseconds(400))
                pointing = true
                tapped(page: page, x: xy[0], y: xy[1])
                note = "Say 7am in big type"
            }
        }
        .onChange(of: page) { _, p in
            Task { await viewer.load(p, model); if p < (viewer.pages ?? 0) { await viewer.load(p + 1, model) } }
        }
        .statusBarHidden(false)
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        if let pages = viewer.pages {
            if viewer.isDeck {
                TabView(selection: $page) {
                    ForEach(1...pages, id: \.self) { n in
                        PageCanvas(viewer: viewer, number: n, pointing: pointing, pointed: pointed?.page == n ? pointed : nil, deck: true,
                                   onTap: { x, y in tapped(page: n, x: x, y: y) },
                                   onRetry: { Task { await viewer.load(n, model) } })
                            .padding(.horizontal, 18).padding(.vertical, 8)
                            .tag(n)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .task { await viewer.load(2, model) }
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(1...pages, id: \.self) { n in
                            PageCanvas(viewer: viewer, number: n, pointing: pointing, pointed: pointed?.page == n ? pointed : nil, deck: false,
                                       onTap: { x, y in tapped(page: n, x: x, y: y) },
                                       onRetry: { Task { await viewer.load(n, model) } })
                                .onAppear { page = n; Task { await viewer.load(n, model) } }
                        }
                        if viewer.firstOnly || viewer.cut {
                            Text(viewer.firstOnly ? "The first page of the PDF. The rest is on your Mac." : "It goes on from here. The rest is on your Mac.")
                                .font(.footnote).foregroundStyle(Theme.callInk2).padding(16)
                        }
                    }
                }
                .scrollIndicators(.visible)
            }
        } else if let problem = viewer.problem {
            VStack(spacing: 14) {
                OpenOMark(size: 44, arc: Theme.callInk2.opacity(0.6), dot: Theme.amber)
                Text(problem).font(.body).foregroundStyle(Theme.callInk).multilineTextAlignment(.center)
            }
            .padding(36)
            .accessibilityElement(children: .combine)
        } else {
            VStack(spacing: 14) {
                OpenOMark(size: 44, look: .working, arc: Theme.callPine, dot: Theme.amber)
                Text("Picturing it on \(model.macName)…").font(.subheadline).foregroundStyle(Theme.callInk2)
            }
        }
    }

    // MARK: Bars

    private var topBar: some View {
        HStack(spacing: 12) {
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(Theme.callInk)
                    .frame(width: 40, height: 40).background(.white.opacity(0.1), in: .circle)
            }
            .accessibilityLabel("Close")
            .accessibilityIdentifier("viewer-close")
            VStack(spacing: 1) {
                Text(piece.title).font(.headline).foregroundStyle(Theme.callInk).lineLimit(1)
                HStack(spacing: 4) {
                    if viewer.cachedAt != nil { Image(systemName: "moon.zzz.fill") }
                    Text(subtitle).lineLimit(1)
                }
                .font(.caption).foregroundStyle(Theme.callInk2)
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            Menu {
                if let e = made ?? export, let url = URL(string: e.url) {
                    Button { openURL(url) } label: { Label("Open in \(e.app)", systemImage: "arrow.up.forward.square") }
                }
                Button { Task { await makeCopy() } } label: {
                    Label((made ?? export) == nil ? "Make a Google copy" : "Make a new Google copy", systemImage: "doc.on.doc")
                }
                .disabled(!model.online || exporting)
            } label: {
                Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(Theme.callInk)
                    .frame(width: 40, height: 40).background(.white.opacity(0.1), in: .circle)
            }
            .accessibilityLabel("More")
            .accessibilityIdentifier("viewer-more")
        }
        .padding(.horizontal, 14).padding(.top, 6).padding(.bottom, 8)
        .background(Self.ground.opacity(0.92))
    }

    private var subtitle: String {
        if exporting { return "Claude is making a Google copy…" }
        if let at = viewer.cachedAt { return "As you last saw it, \(Words.ago(at, now: model.now)) · \(model.macName) is away" }
        guard let pages = viewer.pages else { return WorkKindWords.name(piece.kind) }
        if viewer.isDeck { return "Slide \(page) of \(pages)" }
        return pages > 1 ? "\(WorkKindWords.name(piece.kind)) · \(page) of \(pages)" : WorkKindWords.name(piece.kind)
    }

    @ViewBuilder private var bottomBar: some View {
        VStack(spacing: 10) {
            if let pointed {
                composer(pointed)
            } else if viewer.pages != nil {
                HStack(spacing: 12) {
                    if viewer.isDeck, let pages = viewer.pages { deckDots(pages) }
                    Spacer(minLength: 0)
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { pointing.toggle() }
                    } label: {
                        Label(pointing ? "Tap the spot" : "Point at something", systemImage: pointing ? "hand.tap.fill" : "mappin.and.ellipse")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(pointing ? Theme.call : Theme.callInk)
                            .padding(.horizontal, 16).frame(height: 44)
                            .background(pointing ? Theme.amber : .white.opacity(0.12), in: .capsule)
                    }
                    .accessibilityIdentifier("viewer-point")
                    .accessibilityHint("Then tap the part you want changed, and tell Claude")
                }
            }
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 8)
        .background(Self.ground.opacity(0.92))
        .animation(.easeOut(duration: 0.2), value: pointed)
    }

    private func deckDots(_ pages: Int) -> some View {
        HStack(spacing: 5) {
            ForEach(1...min(pages, 12), id: \.self) { n in
                Capsule().fill(n == page ? Theme.callInk : Theme.callInk2.opacity(0.35))
                    .frame(width: n == page ? 18 : 6, height: 6)
            }
        }
        .animation(.spring(response: 0.3), value: page)
        .accessibilityElement()
        .accessibilityLabel("Slide \(page) of \(pages)")
    }

    private func composer(_ p: WorkViewerModel.Pointed) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(Theme.amber).frame(width: 10, height: 10)
                    .overlay(Circle().strokeBorder(.white, lineWidth: 2).padding(-3))
                Text(about(p)).font(.footnote.weight(.semibold)).foregroundStyle(Theme.callInk).lineLimit(2)
                Spacer(minLength: 0)
                Button { withAnimation { pointed = nil; note = "" } } label: {
                    Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.callInk2)
                        .frame(width: 30, height: 30)
                }
                .accessibilityLabel("Don't point here")
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("", text: $note, prompt: Text("What should change here?").foregroundStyle(Theme.callInk2), axis: .vertical)
                    .lineLimit(1...4)
                    .focused($noteFocused)
                    .foregroundStyle(Theme.callInk)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(.white.opacity(0.1), in: .rect(cornerRadius: 20, style: .continuous))
                    .accessibilityIdentifier("viewer-note")
                Button { send(p) } label: {
                    Image(systemName: model.online ? "arrow.up" : "clock.arrow.circlepath").font(.body.weight(.bold))
                        .foregroundStyle(note.trimmingCharacters(in: .whitespaces).isEmpty ? Theme.callInk2 : Theme.call)
                        .frame(width: 40, height: 40)
                        .background(note.trimmingCharacters(in: .whitespaces).isEmpty ? .white.opacity(0.12) : Theme.callPine, in: .circle)
                }
                .disabled(note.trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityLabel(model.online ? "Send to Claude" : "Queue for Claude")
            }
            if !model.online {
                Text("\(model.macName) is away: this waits, and goes with where you pointed.")
                    .font(.caption).foregroundStyle(Theme.callInk2)
            }
        }
        .padding(14)
        .background(Theme.callSurface, in: .rect(cornerRadius: 22, style: .continuous))
    }

    private func about(_ p: WorkViewerModel.Pointed) -> String {
        if asking { return "Finding what's there…" }
        if let t = p.text { return "\u{201C}\(t)\u{201D}" }
        return viewer.isDeck ? "Slide \(p.page), here" : "This spot"
    }

    // MARK: Actions

    private func tapped(page n: Int, x: Double, y: Double) {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.7)) {
            pointed = WorkViewerModel.Pointed(page: n, x: x, y: y, box: nil, text: nil, anchor: "")
        }
        pointing = false
        asking = true
        noteFocused = true
        Task {
            let p = await viewer.point(page: n, x: x, y: y, model)
            if pointed?.page == n, pointed?.x == x, pointed?.y == y {
                withAnimation(.easeOut(duration: 0.2)) { pointed = p }
            }
            asking = false
        }
    }

    private func send(_ p: WorkViewerModel.Pointed) {
        let text = note
        let anchor = p.anchor.isEmpty
            ? WorkPoint.roughAnchor(path: piece.path, deck: viewer.isDeck, page: p.page, depth: 0)
            : p.anchor
        note = ""
        noteFocused = false
        withAnimation { pointed = nil }
        Task {
            await model.sendNote(text, to: project, anchor: anchor)
            show(model.online ? "Sent to Claude" : "Waiting for \(model.macName)")
        }
    }

    private func makeCopy() async {
        exporting = true
        defer { exporting = false }
        switch await model.ask(PhoneMethod.workExport, [.string(project), .string(piece.path)], as: PhoneExport.self) {
        case let .success(e):
            made = e
            show("Your \(e.app) copy is ready")
            if let url = URL(string: e.url) { openURL(url) }
            await model.refreshLoop(project)
        case let .failure(.refused(m)): show(m)
        case .failure: show("That didn't reach your Mac")
        }
    }

    private func show(_ text: String) {
        withAnimation(.spring(response: 0.35)) { toast = text }
        Task {
            try? await Task.sleep(for: .seconds(2.4))
            withAnimation(.easeOut(duration: 0.25)) { if toast == text { toast = nil } }
        }
    }
}

/// One page (or slide card) as the Mac pictured it: its parts stacked, a soft placeholder while
/// they come, and, when pointing, the spot and the element there.
struct PageCanvas: View {
    @Environment(AppModel.self) private var model
    let viewer: WorkViewerModel
    let number: Int
    let pointing: Bool
    let pointed: WorkViewerModel.Pointed?
    let deck: Bool
    var onTap: (Double, Double) -> Void
    var onRetry: () -> Void = {}

    var body: some View {
        let p = viewer.loaded[number]
        let height = Double(p?.height ?? (deck ? 844 : 1260))
        let canvas = GeometryReader { geo in
            let scale = geo.size.width / 390
            ZStack(alignment: .topLeading) {
                if let p, p.complete {
                    VStack(spacing: 0) {
                        ForEach(0..<p.parts, id: \.self) { i in
                            if let img = p.images[i] { Image(uiImage: img).resizable().aspectRatio(contentMode: .fit) }
                        }
                    }
                    .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
                    .clipped()
                } else if let failed = p?.failed {
                    Button(action: onRetry) {
                        VStack(spacing: 10) {
                            Image(systemName: "arrow.clockwise").font(.title3)
                            Text(failed).font(.footnote).multilineTextAlignment(.center)
                        }
                        .foregroundStyle(Theme.callInk2).padding(20)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(.white.opacity(0.05))
                    }
                    .buttonStyle(.plain)
                } else {
                    Rectangle().fill(.white.opacity(0.05))
                        .overlay { ProgressView().tint(Theme.callInk2) }
                }
                if let pointed {
                    if let box = pointed.box {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(Theme.amber, lineWidth: 2.5)
                            .background(Theme.amber.opacity(0.12), in: .rect(cornerRadius: 6, style: .continuous))
                            .frame(width: box.width * scale + 8, height: box.height * scale + 8)
                            .offset(x: box.minX * scale - 4, y: box.minY * scale - 4)
                            .transition(.opacity)
                    }
                    Circle().fill(Theme.amber).frame(width: 16, height: 16)
                        .overlay(Circle().strokeBorder(.white, lineWidth: 3))
                        .shadow(color: .black.opacity(0.35), radius: 4, y: 2)
                        .offset(x: pointed.x * scale - 8, y: pointed.y * scale - 8)
                }
            }
            .contentShape(.rect)
            .onTapGesture { loc in if pointing { onTap(loc.x / scale, loc.y / scale) } }
        }
        .aspectRatio(390 / height, contentMode: .fit)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(deck ? "Slide \(number) of \(viewer.pages ?? 1)" : "Page \(number) of \(viewer.pages ?? 1)")
        .accessibilityAddTraits(.isImage)
        .accessibilityHint(pointing ? "Double-tap to point at the middle of it" : "")

        if deck {
            canvas
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .shadow(color: .black.opacity(0.4), radius: 14, y: 6)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            canvas
        }
    }
}
