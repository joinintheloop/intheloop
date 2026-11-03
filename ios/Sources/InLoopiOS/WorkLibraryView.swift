import InLoopKit
import SwiftUI

/// The work library on the phone (ADR-084): everything Claude made in every loop, searched by
/// title, kind, loop and (on the Mac) the words inside. Pushed from the Loops tab's search row,
/// so no new tab. A piece opens in the viewer (a deck swipes slide by slide). With the Mac away
/// it searches what the phone kept of each loop's shelf, and says so.
struct WorkLibraryView: View {
    @Environment(AppModel.self) private var model
    var start = ""
    @State private var query = ""
    @State private var kind: String?
    /// The Mac's answer, and the words it was for.
    @State private var fromMac: (q: String, result: WorkLibraryResult)?
    @State private var asking = false
    @State private var opened: WorkHit?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if !kinds.isEmpty { kindBar }
                if let note { Text(note).font(.footnote).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true) }
                content
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 32)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.paper.ignoresSafeArea())
        .navigationTitle("Your work")
        .navigationBarTitleDisplayMode(.large)
        .toolbar(.visible, for: .navigationBar)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Decks, pages, logos, words inside")
        .task { if query.isEmpty, !start.isEmpty { query = start } }
        .task(id: "\(query)|\(macSearches)") { await ask() }
        .fullScreenCover(item: $opened) { hit in
            WorkViewer(project: hit.project, piece: shelfPiece(hit))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("work-library")
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        let hits = shown
        if hits.isEmpty {
            if (asking && fromMac == nil) || model.state.home == nil {
                LoadingNote()
            } else if trimmed.isEmpty && kind == nil {
                EmptyNote(symbol: "square.stack.3d.up", title: "Nothing made yet",
                          line: "Claude makes things between meetings. The decks, pages, logos and documents from every loop show up here.")
            } else {
                EmptyNote(symbol: "magnifyingglass", title: "Nothing matches",
                          line: trimmed.isEmpty ? "No \(kindTitle(kind ?? "").lowercased()) yet." : "Nothing called \u{201C}\(trimmed)\u{201D}, or with those words inside.")
            }
        } else if trimmed.isEmpty {
            let fresh = hits.filter(\.isNew)
            let rest = hits.filter { !$0.isNew }
            if !fresh.isEmpty { group("New since your last meeting", fresh) }
            if !rest.isEmpty { group(fresh.isEmpty ? "Everything" : "Earlier", rest) }
        } else {
            group(Words.plural(total, "piece") + " found", hits)
        }
    }

    private func group(_ title: String, _ hits: [WorkHit]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel(text: title)
            VStack(spacing: 0) {
                ForEach(Array(hits.enumerated()), id: \.element.id) { i, hit in
                    if i > 0 { Divider().overlay(Theme.line).padding(.leading, 70) }
                    Button { opened = hit } label: { WorkHitRow(hit: hit, now: model.now) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("work-hit-\(hit.project)-\(hit.path)")
                        .accessibilityHint(hit.kind == "slides" ? "Opens it; swipe through the slides" : "Opens it at phone size")
                }
            }
            .card(padding: 0)
        }
    }

    private var kindBar: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                chip(nil, "All")
                ForEach(kinds, id: \.self) { k in chip(k, kindTitle(k)) }
            }
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("work-kinds")
    }

    private func chip(_ k: String?, _ label: String) -> some View {
        let on = kind == k
        return Button { withAnimation(.easeOut(duration: 0.15)) { kind = k } } label: {
            Text(label).font(.subheadline.weight(on ? .semibold : .medium))
                .foregroundStyle(on ? Theme.onPine : Theme.ink2)
                .padding(.horizontal, 14).frame(minHeight: 34)
                .background(on ? Theme.pine : Theme.card, in: .capsule)
                .overlay(Capsule().strokeBorder(on ? .clear : Theme.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
        .accessibilityIdentifier("work-kind-\(k ?? "all")")
    }

    // MARK: Data

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The Mac searches (and finds words inside) when it's here and says it can.
    private var macSearches: Bool {
        guard model.online else { return false }
        return model.state.home?.value.mac.capabilities?.contains("work-search") ?? false
    }

    /// What the phone kept of each loop's shelf.
    private var kept: WorkLibraryResult {
        let loops = model.state.home?.value.loops ?? []
        let pairs: [(LoopSummary, [WorkPiece])] = loops.compactMap { l in
            model.state.loops[l.name].map { (l, $0.value.work) }
        }
        return WorkSearch.local(pairs, query: trimmed)
    }

    private var result: WorkLibraryResult {
        if let m = fromMac, m.q == trimmed { return m.result }
        return kept
    }

    private var shown: [WorkHit] { result.items.filter { kind == nil || $0.kind == kind } }
    private var total: Int { kind == nil ? max(result.total, shown.count) : shown.count }

    private var kinds: [String] {
        let have = Set(result.items.map(\.kind))
        return ["slides", "page", "doc", "sheet", "image", "pdf"].filter { have.contains($0) || $0 == kind }
    }

    private var note: String? {
        if macSearches { return nil }
        if !model.online { return "Showing what your phone kept. \(model.macName) searches the words inside once it\u{2019}s back." }
        return "This Mac searches names only. Update In the Loop on it to search the words inside."
    }

    private func kindTitle(_ k: String) -> String {
        switch k {
        case "slides": "Decks"
        case "page": "Pages"
        case "doc": "Documents"
        case "sheet": "Sheets"
        case "image": "Pictures"
        case "pdf": "PDFs"
        default: k.capitalized
        }
    }

    /// The piece as the loop's shelf has it (with its cover), else as the library found it.
    private func shelfPiece(_ hit: WorkHit) -> WorkPiece {
        model.state.loops[hit.project]?.value.work.first { $0.path == hit.path } ?? hit.piece
    }

    private func ask() async {
        guard macSearches else { return }
        let q = trimmed
        if !q.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
        guard !Task.isCancelled else { return }
        asking = true
        defer { asking = false }
        let args: [JSONValue] = [q.isEmpty ? [:] : ["query": .string(q)]]
        if case let .success(r) = await model.ask(PhoneMethod.workLibrary, args, as: WorkLibraryResult.self), !Task.isCancelled {
            fromMac = (q, r)
        }
    }
}

/// One piece in the library: its kind, title and New, the loop and when, and the words found.
struct WorkHitRow: View {
    let hit: WorkHit
    let now: Date

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            let (field, ink) = WorkKindWords.field(hit.kind)
            Image(systemName: WorkKindWords.symbol(hit.kind))
                .font(.system(size: 18, weight: .medium)).foregroundStyle(ink)
                .frame(width: 42, height: 42)
                .background(field, in: .rect(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(hit.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                        .lineLimit(2).multilineTextAlignment(.leading)
                    if hit.isNew { NewBadge() }
                }
                Text("\(hit.projectTitle) · \(WorkKindWords.caption(hit.piece, now: now))")
                    .font(.caption).foregroundStyle(Theme.ink3).lineLimit(1)
                if let s = hit.snippet {
                    Text(s).font(.footnote.italic()).foregroundStyle(Theme.ink2).lineLimit(2)
                        .padding(.top, 2)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                .padding(.top, 14)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// "New": made or changed since the loop's last meeting.
struct NewBadge: View {
    var body: some View {
        Text("New").font(.caption2.weight(.bold)).foregroundStyle(Theme.amberInk)
            .padding(.horizontal, 6).padding(.vertical, 1.5)
            .background(Theme.amberSoft, in: .capsule)
            .accessibilityLabel("new since your last meeting")
    }
}

/// The work library, as a place in the Loops tab's stack.
struct WorkLibraryLink: Hashable, Identifiable {
    var query = ""
    var id: String { "library:" + query }
}

/// The Loops tab's way into the library: a search field that isn't one yet, like Mail's.
struct WorkSearchRow: View {
    var body: some View {
        NavigationLink(value: WorkLibraryLink()) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink3)
                Text("Search all your work").font(.subheadline).foregroundStyle(Theme.ink3)
                Spacer(minLength: 0)
                Image(systemName: "square.stack.3d.up").font(.subheadline).foregroundStyle(Theme.pine)
            }
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(Theme.card, in: .rect(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
            .contentShape(.rect)
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("Search all your work")
        .accessibilityHint("Decks, pages, logos and documents from every loop")
        .accessibilityIdentifier("work-search-all")
        .claudeTip(.loopsSearch)
    }
}
