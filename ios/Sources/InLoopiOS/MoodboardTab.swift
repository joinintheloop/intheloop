import InLoopKit
import SwiftUI

/// The Moodboard tab (ADR-067): the save inbox on top, then every board, "Everything you like"
/// first, each loop's after it with its sub-loops. What you like, pinned up for Claude.
struct MoodboardTab: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let snap = model.state.moodboards
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                header
                if let line = model.moodAwayLine(since: snap?.receivedAt), snap != nil {
                    MoodAwayNote(text: line)
                }
                if let home = snap?.value {
                    if !home.inbox.waiting.isEmpty || !home.inbox.filed.isEmpty {
                        NavigationLink(value: MoodRoute.inbox) { MoodInboxRow(inbox: home.inbox) }
                            .buttonStyle(MoodPressStyle())
                            .accessibilityIdentifier("mood-inbox")
                    }
                    boards(home)
                } else if model.macServesMoodboards == false {
                    MoodMessage(title: "Your Mac needs an update", line: "Moodboards show here once In the Loop on your Mac is up to date.")
                } else if !model.online {
                    MoodMessage(title: "Your Mac is asleep", line: "Your moodboards show here once it\u{2019}s awake, and stay here after.")
                } else {
                    BoardsSkeleton()
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .scrollIndicators(.hidden)
        .overlay(alignment: .top) {
            Color.clear.frame(height: 0).background(Theme.paper.ignoresSafeArea(edges: .top))
        }
        .background(Theme.paper.ignoresSafeArea())
        .refreshable { await model.refresh(.moodboards) }
        // Again once the Mac answers: the first try can come before the connection does.
        .task(id: model.reachable) {
            await model.refresh(.moodboards)
            // Through Connect nothing pushes a board's changes (the relay streams Today and
            // meetings): read the list again every half minute while it's on screen.
            while !Task.isCancelled, model.state.connection.route == .cloud {
                try? await Task.sleep(for: .seconds(30))
                if !Task.isCancelled { await model.refresh(.moodboards) }
            }
        }
        .navigationTitle("Moodboard")
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(for: MoodRoute.self) { route in
            switch route {
            case let .board(key): BoardView(key: key)
            case .inbox: InboxView()
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text("Moodboard").font(Theme.heading(.largeTitle)).foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                // Sort it for me: Claude picks the board on the Mac and says why (ADR-057).
                if model.macTakesSaves != false {
                    SaveMenu {
                        Label("Save", systemImage: "plus")
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 12).frame(minHeight: 34)
                            .background(Theme.pineSoft, in: .capsule)
                            .foregroundStyle(Theme.pine)
                    }
                    .accessibilityIdentifier("mood-save")
                    .accessibilityHint("Save a photo, link or note. Claude puts it on the right moodboard.")
                }
            }
            Text("What you like, pinned up for Claude. It looks at these before it makes anything.")
                .font(.subheadline).foregroundStyle(Theme.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func boards(_ home: MoodboardsSnapshot) -> some View {
        let account = home.boards.first { $0.key == nil }
        let loops = ordered(home.boards.filter { $0.key != nil })
        if let account {
            NavigationLink(value: MoodRoute.board(nil)) { AccountCard(board: account, now: model.now) }
                .buttonStyle(MoodPressStyle())
                .accessibilityIdentifier("board-account")
        }
        if !loops.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionLabel(text: "Your loops")
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 14, alignment: .top), GridItem(.flexible(), spacing: 14, alignment: .top)], spacing: 18) {
                    ForEach(loops) { b in
                        NavigationLink(value: MoodRoute.board(b.key)) {
                            BoardTile(board: b, parent: b.parent.flatMap { p in home.boards.first { $0.key == p }?.title }, now: model.now)
                        }
                        .buttonStyle(MoodPressStyle())
                        .accessibilityIdentifier("board-\(b.key ?? "")")
                    }
                }
            }
        }
        if home.boards.allSatisfy({ $0.count == 0 }), home.inbox.waiting.isEmpty, home.inbox.filed.isEmpty {
            MoodShareHint()
        }
    }

    /// Loops in the Mac's order, each followed by its sub-loops.
    private func ordered(_ boards: [MoodboardsSnapshot.Board]) -> [MoodboardsSnapshot.Board] {
        let tops = boards.filter { t in t.level != "sub" || t.parent == nil || !boards.contains(where: { $0.key == t.parent }) }
        return tops.flatMap { t in [t] + boards.filter { $0.level == "sub" && $0.parent == t.key && $0.parent != nil } }
    }
}

// MARK: - The inbox row

/// What came in lately, at the top: waiting to be sorted, and where Claude filed things and why.
struct MoodInboxRow: View {
    let inbox: MoodboardsSnapshot.Inbox

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "tray.and.arrow.down.fill")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Theme.amberInk)
                    .frame(width: 44, height: 44)
                    .background(Theme.amberSoft, in: .rect(cornerRadius: 12, style: .continuous))
                if !inbox.waiting.isEmpty {
                    Circle().fill(Theme.amber).frame(width: 11, height: 11)
                        .overlay(Circle().strokeBorder(Theme.card, lineWidth: 2))
                        .offset(x: 3, y: -3)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Inbox").font(.headline).foregroundStyle(Theme.ink)
                    Spacer(minLength: 8)
                    Text(count).font(.footnote.weight(.medium)).foregroundStyle(Theme.ink3)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
                }
                if let w = inbox.waiting.first {
                    HStack(spacing: 6) {
                        if inbox.sorting { ProgressView().controlSize(.mini) }
                        Text("\(w.title ?? moodKindWord(w.kind)) \u{00b7} ")
                            .foregroundStyle(Theme.ink)
                        + Text(inbox.sorting ? "Claude is sorting it\u{2026}" : "waiting to be sorted")
                            .foregroundStyle(Theme.ink3)
                    }
                    .font(.subheadline).lineLimit(1)
                }
                if let f = inbox.filed.first {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(f.title ?? moodKindWord(f.kind)).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1)
                        Label(f.wasMoved ? "Moved by you" : (f.boardTitle ?? "A moodboard"), systemImage: "arrow.turn.down.right")
                            .font(.footnote.weight(.medium)).foregroundStyle(Theme.pine).lineLimit(2)
                        if f.by == "claude", let r = f.reason, !f.wasMoved {
                            Text("Claude put it there because \(r).").font(.footnote).foregroundStyle(Theme.ink2).lineLimit(2)
                        }
                    }
                }
            }
        }
        .card(padding: 14)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the inbox, where you can move anything Claude sorted")
    }

    private var count: String {
        if !inbox.waiting.isEmpty { return "\(inbox.waiting.count) to sort" }
        return "\(inbox.filed.count) sorted"
    }
}

func moodKindWord(_ kind: String) -> String {
    switch kind {
    case "image": "A picture"
    case "link": "A link"
    default: "A note"
    }
}

// MARK: - The boards

/// "Everything you like": the account's board, full width, shared by every loop.
struct AccountCard: View {
    let board: MoodboardsSnapshot.Board
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            BoardCover(data: board.coverData, height: 150, empty: board.count == 0)
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(board.title).font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
                    Text("Every loop sees these \u{00b7} \(meta(board, now: now))")
                        .font(.footnote).foregroundStyle(Theme.ink3)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
        }
        .background(Theme.card, in: .rect(cornerRadius: 20, style: .continuous))
        .clipShape(.rect(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.06), radius: 10, y: 4)
        .accessibilityElement(children: .combine)
    }
}

/// A loop's (or sub-loop's) board: its cover, pinned to a little cork square, and its count.
struct BoardTile: View {
    let board: MoodboardsSnapshot.Board
    var parent: String?
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            BoardCover(data: board.coverData, height: nil, empty: board.count == 0)
                .aspectRatio(1, contentMode: .fit)
                .clipShape(.rect(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line.opacity(0.7), lineWidth: 1))
                .overlay(alignment: .top) { Pushpin(size: 13).offset(y: -5) }
                .shadow(color: .black.opacity(0.07), radius: 8, y: 3)
            VStack(alignment: .leading, spacing: 2) {
                if let parent {
                    Text(parent.uppercased()).font(.caption2.weight(.semibold)).tracking(0.5).foregroundStyle(Theme.ink3).lineLimit(1)
                }
                Text(board.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    .lineLimit(2).multilineTextAlignment(.leading)
                Text(meta(board, now: now)).font(.caption).foregroundStyle(Theme.ink3).lineLimit(1)
            }
            .padding(.horizontal, 2)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(board.title)\(parent.map { ", in \($0)" } ?? ""), \(meta(board, now: now))")
    }
}

/// "12 pins · 4 min ago".
private func meta(_ b: MoodboardsSnapshot.Board, now: Date) -> String {
    let pins = b.count == 0 ? "Nothing pinned yet" : b.count == 1 ? "1 pin" : "\(b.count) pins"
    guard b.count > 0, let at = b.updatedAt.flatMap(ISODate.parse) else { return pins }
    return "\(pins) \u{00b7} \(Words.ago(at, now: now))"
}

/// A board's cover: its newest picture, else a bit of cork with the Open O pressed into it.
struct BoardCover: View {
    let data: Data?
    var height: CGFloat?
    var empty = false

    var body: some View {
        Group {
            if let data, let img = UIImage(data: data) {
                Color.clear.overlay(Image(uiImage: img).resizable().scaledToFill()).clipped()
            } else {
                ZStack {
                    CorkBackground()
                    OpenOMark(size: 34, arc: Theme.ink3.opacity(0.28), dot: Theme.amber.opacity(empty ? 0.5 : 0.9))
                }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

// MARK: - States

/// What the Mac last sent, said plainly, when it isn't there now.
struct MoodAwayNote: View {
    let text: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "moon.zzz.fill").font(.footnote).foregroundStyle(Theme.ink3)
            Text(text).font(.footnote).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(Theme.card.opacity(0.7), in: .rect(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("mood-away")
    }
}

/// A screen-sized message: an older Mac, or a Mac that's asleep before anything came.
struct MoodMessage: View {
    let title: String
    let line: String
    var body: some View {
        VStack(spacing: 14) {
            OpenOMark(size: 54)
            Text(title).font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
            Text(line).font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 56).padding(.horizontal, 24)
        .accessibilityElement(children: .combine)
    }
}

/// The empty account: how things get here. "Show me how" opens the share-sheet guide
/// (ShareGuide.swift), the same one Today's card opens.
struct MoodShareHint: View {
    @State private var guide: ShareGuide.Start?

    var body: some View {
        Button { guide = ShareGuide.Start(id: 0) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "square.and.arrow.up").font(.body.weight(.semibold)).foregroundStyle(Theme.pine)
                    .frame(width: 36, height: 36).background(Theme.pineSoft, in: .rect(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 6) {
                    Text("Share anything to In the Loop from Safari, Photos or any app, and Claude pins it on the right moodboard.")
                        .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                    Text("Show me how").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.pine)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .card(padding: 14)
        }
        .buttonStyle(MoodPressStyle())
        .accessibilityHint("Shows how to put In the Loop in your share sheet")
        .accessibilityIdentifier("mood-share-guide")
        .shareGuide($guide)
    }
}

/// Loading, the first time: the shapes of what's coming.
struct BoardsSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.line.opacity(0.6)).frame(height: 76)
            RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.line.opacity(0.6)).frame(height: 214)
            HStack(spacing: 14) {
                ForEach(0..<2, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.line.opacity(0.6)).aspectRatio(1, contentMode: .fit)
                }
            }
        }
        .accessibilityLabel("Loading your moodboards")
    }
}

/// A card that gives a little when pressed.
struct MoodPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.92 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
