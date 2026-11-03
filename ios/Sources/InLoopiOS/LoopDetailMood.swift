import InLoopKit
import SwiftUI

/// The loop's moodboard on its page: the newest pins on a strip of cork, an Add card at the
/// front that saves straight to this loop's board, See all for the whole board, and one line on
/// what the pins are for (the look of the work, with the charter's Look and feel). Empty, the
/// strip shows three ghost cards of what to pin first, from the loop's type or goal. It sits
/// above Work · Plan · Minutes · Charter, so it shows whichever segment is open.
struct LoopMoodStrip: View {
    @Environment(AppModel.self) private var model
    @Environment(MoodPictures.self) private var pictures
    let loop: LoopSummary
    /// The charter's Look and feel, in the person's words, when it's written.
    let look: String?
    /// Opens the charter, where Look and feel is.
    var onLook: () -> Void = {}
    @State private var open: PhonePin?
    @State private var seeAll = false

    static let tileWidth: CGFloat = 104
    static let tileHeight: CGFloat = 128
    /// How many pins the strip shows before See all.
    static let shown = 8

    private var key: String { loop.name }
    private var board: BoardSnapshot? { model.state.board(key) }
    /// A sub-loop's board saves through its loop, as the Moodboard tab's does.
    private var target: MoodboardSave.Target { loop.parent.map { .loop($0, sub: key) } ?? .loop(key) }
    private var canAdd: Bool { model.macTakesSaves != false }

    /// Nothing at all from a Mac that doesn't serve moodboards, or before a board ever came.
    static func shows(board: BoardSnapshot?, serves: Bool?, online: Bool) -> Bool {
        if serves == false { return board != nil }
        return board != nil || online
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            band
            footer
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("loop-mood")
        .sheet(item: $open) { pin in
            PinSheet(pin: pin, boardKey: pin.inheritedFrom?.key ?? key) { _ in }
        }
        .navigationDestination(isPresented: $seeAll) { BoardView(key: key) }
    }

    // MARK: Parts

    private var all: [PhonePin] { (board?.pins ?? []) + (board?.fromAbove ?? []) }
    private var count: Int { all.count + (board?.more ?? 0) }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text("Moodboard").font(Theme.heading(.title3)).foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
            if count > 0 {
                Text("\(count)").font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.ink3)
                    .accessibilityLabel("\(count) pins")
            }
            Spacer(minLength: 0)
            if board != nil {
                Button { seeAll = true } label: {
                    HStack(spacing: 3) {
                        Text("See all")
                        Image(systemName: "chevron.right").font(.caption.weight(.bold))
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.pine)
                    .frame(minHeight: 32)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("loop-mood-see-all")
                .accessibilityHint("Opens this loop\u{2019}s whole moodboard")
            }
        }
        .padding(.horizontal, 20)
    }

    private var band: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 14) {
                if let board {
                    if canAdd { SaveMenu(target: target) { AddTile(first: all.isEmpty) } .accessibilityIdentifier("loop-mood-add") }
                    if all.isEmpty {
                        ForEach(ideas) { idea in
                            if canAdd {
                                SaveMenu(target: target) { IdeaTile(idea: idea) }
                            } else {
                                IdeaTile(idea: idea)
                            }
                        }
                    } else {
                        ForEach(all.prefix(Self.shown)) { pin in
                            Button { open = pin } label: {
                                StripTile(pin: pin, boardKey: pin.inheritedFrom?.key ?? board.key)
                            }
                            .buttonStyle(PinPressStyle(tilt: Cork.tilt(pin.id)))
                            .accessibilityLabel(pin.label)
                            .accessibilityHint("Opens it")
                            .accessibilityIdentifier("loop-mood-pin")
                        }
                        if count > Self.shown {
                            Button { seeAll = true } label: { MoreTile(more: count - Self.shown) }
                                .buttonStyle(.plain)
                        }
                    }
                } else {
                    ForEach(0 ..< 3, id: \.self) { _ in
                        RoundedRectangle(cornerRadius: 5).fill(Cork.paper.opacity(0.55))
                            .frame(width: Self.tileWidth, height: Self.tileHeight)
                    }
                    .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 18)
            .padding(.bottom, 16)
        }
        .scrollIndicators(.hidden)
        .background(CorkBackground())
        .clipShape(.rect(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 12)
    }

    @ViewBuilder private var footer: some View {
        if let board {
            HStack(alignment: .top, spacing: 10) {
                OpenOMark(size: 18).padding(.top, 1).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    if all.isEmpty {
                        Text("Pin a few things you like and Claude goes by them for the look of the work. Share to In the Loop from Safari or Photos, too.")
                            .font(.footnote).foregroundStyle(Theme.ink2)
                            .accessibilityIdentifier("loop-mood-empty")
                    } else {
                        if let line = board.summary?.oneLine, !line.isEmpty {
                            Text("\u{201c}\(line)\u{201d}").font(Theme.serif(.callout)).foregroundStyle(Theme.ink)
                        }
                        Button(action: onLook) { lookLine }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("loop-mood-look")
                            .accessibilityHint("Opens the charter")
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20)
        }
    }

    /// "Claude uses these for the look, with your charter's Look and feel: …"
    private var lookLine: Text {
        let lead = Text("Claude uses these for the look, with the charter\u{2019}s ").foregroundStyle(Theme.ink2)
        let link = Text("Look and feel").foregroundStyle(Theme.pine).fontWeight(.semibold)
        guard let look = look?.trimmingCharacters(in: .whitespacesAndNewlines), !look.isEmpty else {
            return (lead + link + Text(".").foregroundStyle(Theme.ink2)).font(.footnote)
        }
        let short = look.count > 90 ? String(look.prefix(89)) + "\u{2026}" : look
        return (lead + link + Text(": \(short)").foregroundStyle(Theme.ink2)).font(.footnote)
    }

    private var ideas: [MoodIdea] { MoodIdeas.forLoop(type: loop.loop, goal: loop.goal, title: loop.title) }
}

// MARK: - The cards on the strip

/// One pin, small: paper on cork with a pushpin, the way the board draws each kind.
private struct StripTile: View {
    let pin: PhonePin
    let boardKey: String?
    @Environment(AppModel.self) private var model
    @Environment(MoodPictures.self) private var pictures

    var body: some View {
        face
            .frame(width: LoopMoodStrip.tileWidth, height: LoopMoodStrip.tileHeight, alignment: .top)
            .background(background)
            .clipShape(.rect(cornerRadius: 5, style: .continuous))
            .shadow(color: Cork.shadow, radius: 5, y: 3)
            .overlay(alignment: .top) { Pushpin(size: 10).offset(y: -4) }
            .task(id: "\(pin.id)|\(pin.hasPicture)|\(model.reachable)") {
                if pin.hasPicture, pictures.thumb(pin) == nil { await pictures.load(pin, board: boardKey, full: false, model: model) }
            }
    }

    private var background: Color {
        pin.kind == "note" || pin.kind == "quote" ? Cork.notePaper : Cork.paper
    }

    @ViewBuilder private var face: some View {
        switch pin.kind {
        case "color":
            let light = Color.isLight(pin.color)
            ZStack(alignment: .bottomLeading) {
                Rectangle().fill(Color(hex: pin.color) ?? Cork.surface)
                Text(pin.color ?? "").font(.caption2.monospaced().weight(.medium))
                    .foregroundStyle(light ? Cork.paperInk : .white)
                    .padding(8)
            }
        case "link":
            VStack(alignment: .leading, spacing: 0) {
                Group {
                    if pin.linkShape == .wide || pin.linkShape == .own {
                        picture
                    } else {
                        LinkTile(host: pin.host ?? "", icon: pin.linkShape == .icon ? pictures.thumb(pin) : nil, ratio: 1.4)
                    }
                }
                .frame(width: LoopMoodStrip.tileWidth, height: 68)
                .clipped()
                .overlay { if pin.linkKind == "video", pictures.thumb(pin) != nil { PlayBadge().scaleEffect(0.75) } }
                VStack(alignment: .leading, spacing: 2) {
                    Text(pin.title ?? pin.host ?? "A link")
                        .font(.caption.weight(.semibold)).foregroundStyle(Cork.paperInk).lineLimit(2)
                    Text([pin.linkWord, pin.host].compactMap { $0 }.joined(separator: " \u{00b7} "))
                        .font(.caption2).foregroundStyle(Cork.paperInk3).lineLimit(1)
                }
                .padding(.horizontal, 8).padding(.vertical, 7)
            }
        case "note", "quote":
            HStack(alignment: .top, spacing: 7) {
                if pin.kind == "quote" { Capsule().fill(Theme.amber).frame(width: 3) }
                Text(pin.text ?? pin.title ?? "")
                    .font(pin.kind == "quote" ? Theme.serif(.footnote) : .footnote)
                    .foregroundStyle(Cork.paperInk).lineLimit(7)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
        case "file" where !pin.hasPicture:
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: "doc.richtext").font(.title2).foregroundStyle(Cork.pine)
                Text(pin.name ?? "File").font(.caption.weight(.medium)).foregroundStyle(Cork.paperInk).lineLimit(3)
            }
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        default:
            picture
        }
    }

    @ViewBuilder private var picture: some View {
        if let img = pictures.thumb(pin) {
            Image(uiImage: img).resizable().scaledToFill()
                .frame(width: LoopMoodStrip.tileWidth, height: pin.kind == "link" ? 68 : LoopMoodStrip.tileHeight)
                .clipped()
        } else {
            Rectangle().fill(Cork.surface.opacity(0.6)).overlay { ProgressView().controlSize(.small) }
        }
    }
}

/// The first card on the strip: add to this loop's moodboard (the Save menu: a photo, the
/// camera, a link or a note).
private struct AddTile: View {
    /// Nothing pinned yet: it says so a little louder.
    let first: Bool

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: "plus").font(.title3.weight(.semibold))
                .frame(width: 40, height: 40)
                .foregroundStyle(.white)
                .background(Cork.pine, in: .circle)
            Text(first ? "Add the first pin" : "Add").font(.caption.weight(.semibold)).foregroundStyle(Cork.paperInk)
                .multilineTextAlignment(.center)
        }
        .padding(8)
        .frame(width: LoopMoodStrip.tileWidth * 0.82, height: LoopMoodStrip.tileHeight)
        .background(Cork.paper.opacity(0.75), in: .rect(cornerRadius: 5, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 5, style: .continuous)
                .strokeBorder(Cork.pine.opacity(0.45), style: StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
        }
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Add to the moodboard")
        .accessibilityHint("A photo, link or note for this loop\u{2019}s moodboard")
    }
}

/// An empty strip's ghost card: what to pin first.
private struct IdeaTile: View {
    let idea: MoodIdea

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: symbol).font(.title3).foregroundStyle(Cork.pine.opacity(0.85))
            // A Menu's label centres its text unless told.
            Text(idea.text).font(.caption.weight(.medium)).foregroundStyle(Cork.paperInk2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(11)
        .frame(width: LoopMoodStrip.tileWidth, height: LoopMoodStrip.tileHeight, alignment: .topLeading)
        .background(Cork.paper.opacity(0.82), in: .rect(cornerRadius: 5, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 5, style: .continuous)
                .strokeBorder(Cork.paperInk3.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        }
        .rotationEffect(.degrees(Cork.tilt(idea.text)))
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Idea: \(idea.text)")
        .accessibilityHint("Adds it to the moodboard")
        .accessibilityIdentifier("loop-mood-idea")
    }

    private var symbol: String {
        switch idea.kind {
        case .photo: "photo"
        case .link: "link"
        case .color: "paintpalette"
        case .note: "text.quote"
        }
    }
}

/// The last card when there's more than the strip shows: the rest are on the board.
private struct MoreTile: View {
    let more: Int

    var body: some View {
        VStack(spacing: 6) {
            Text("+\(more)").font(Theme.heading(.title2)).foregroundStyle(Cork.paperInk)
            Text("See all").font(.caption.weight(.semibold)).foregroundStyle(Cork.pine)
        }
        .frame(width: LoopMoodStrip.tileWidth * 0.82, height: LoopMoodStrip.tileHeight)
        .background(Cork.paper.opacity(0.75), in: .rect(cornerRadius: 5, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(more) more. See all")
    }
}
