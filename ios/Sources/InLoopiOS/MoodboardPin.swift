import InLoopKit
import SwiftUI

/// A pin on the board: paper on cork, the way the Mac draws each kind.
struct PinCard: View {
    let pin: PhonePin
    /// Where its picture lives: the board it's pinned on (an inherited pin's own).
    let boardKey: String?
    @Environment(AppModel.self) private var model
    @Environment(MoodPictures.self) private var pictures

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            face
            words
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(background, in: .rect(cornerRadius: 5, style: .continuous))
        .clipShape(.rect(cornerRadius: 5, style: .continuous))
        .overlay(alignment: .topLeading) {
            if let from = pin.inheritedFrom {
                Text("from \(from.title)")
                    .font(.caption2.weight(.semibold)).lineLimit(1)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .foregroundStyle(Cork.pine)
                    .background(Color.rgb(0xe6f0ec).opacity(0.95), in: .capsule)
                    .padding(7)
            }
        }
        .shadow(color: Cork.shadow, radius: 6, y: 4)
        .opacity(pin.inheritedFrom != nil ? 0.94 : 1)
        // Again when a link gains its preview picture (ADR-068) after the board was shown.
        .task(id: "\(pin.id)|\(pin.hasPicture)|\(model.reachable)") {
            if pin.hasPicture, pictures.thumb(pin) == nil { await pictures.load(pin, board: boardKey, full: false, model: model) }
        }
    }

    private var background: Color {
        switch pin.kind {
        case "note", "quote": Cork.notePaper
        default: Cork.paper
        }
    }

    @ViewBuilder private var face: some View {
        if pin.hasPicture, pin.kind != "link" {
            if let img = pictures.thumb(pin) {
                Image(uiImage: img).resizable().scaledToFit().frame(maxWidth: .infinity)
            } else {
                Rectangle().fill(Cork.surface.opacity(0.6)).aspectRatio(1.2, contentMode: .fit)
                    .overlay { ProgressView().controlSize(.small) }
            }
        }
        switch pin.kind {
        case "color":
            let light = Color.isLight(pin.color)
            ZStack(alignment: .bottomLeading) {
                Rectangle().fill(Color(hex: pin.color) ?? Cork.surface).aspectRatio(1.45, contentMode: .fit)
                Text(pin.color ?? "").font(.caption.monospaced().weight(.medium))
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background((light ? Color.black : Color.white).opacity(0.1), in: .rect(cornerRadius: 4))
                    .foregroundStyle(light ? Cork.paperInk : .white)
                    .padding(9)
            }
        case "link":
            LinkFace(pin: pin, image: pin.hasPicture ? pictures.thumb(pin) : nil)
        case "note":
            Text(pin.text ?? "").font(.callout).foregroundStyle(Cork.paperInk)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12).padding(.top, 12).padding(.bottom, pin.why == nil ? 12 : 0)
        case "quote":
            HStack(alignment: .top, spacing: 10) {
                Capsule().fill(Theme.amber).frame(width: 3)
                Text(pin.text ?? "").font(Theme.serif(.body)).foregroundStyle(Cork.paperInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12).padding(.top, 12).padding(.bottom, pin.why == nil ? 12 : 0)
        case "file" where !pin.hasPicture:
            HStack(spacing: 10) {
                Image(systemName: "doc.richtext").font(.title3).foregroundStyle(Cork.pine)
                Text(pin.name ?? "File").font(.subheadline.weight(.medium)).foregroundStyle(Cork.paperInk).lineLimit(2)
            }
            .padding(12)
        default:
            EmptyView()
        }
    }

    @ViewBuilder private var words: some View {
        let caption = pin.kind != "link" ? pin.title : nil
        let filed = pin.filed?.by == "claude" ? pin.filed?.reason : nil
        if caption != nil || pin.why != nil || filed != nil {
            VStack(alignment: .leading, spacing: 3) {
                if let caption, !caption.isEmpty {
                    Text(caption).font(.footnote.weight(.semibold)).foregroundStyle(Cork.paperInk)
                }
                if let why = pin.why, !why.isEmpty {
                    Text(why).font(.footnote).foregroundStyle(Cork.paperInk2)
                }
                if let filed {
                    Text("Moved here by Claude because \(filed).").font(.caption).foregroundStyle(Cork.paperInk3)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 11).padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A link, the way Messages shows one shared (ADR-068), as the Mac draws it: its page's picture
/// big on top, then its title (two lines at most) and where it's from, small. Without a picture,
/// a tinted tile with the site's initial; with only an icon, the icon on that tile.
struct LinkFace: View {
    let pin: PhonePin
    let image: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            top
            VStack(alignment: .leading, spacing: 3) {
                Text(pin.title ?? pin.host ?? "A link")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Cork.paperInk)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 4) {
                    if let w = pin.linkWord {
                        Text(w).font(.caption2.weight(.semibold)).foregroundStyle(Cork.pine)
                        Text("\u{00b7}").font(.caption2).foregroundStyle(Cork.paperInk3)
                    }
                    Text(pin.host ?? "").font(.caption2).foregroundStyle(Cork.paperInk3).lineLimit(1)
                }
            }
            .padding(.horizontal, 11).padding(.top, 9).padding(.bottom, pin.why == nil ? 11 : 0)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) { Rectangle().fill(Color.rgb(0x382812).opacity(0.08)).frame(height: 0.5) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var top: some View {
        switch pin.linkShape {
        case .wide, .own:
            Color.clear
                .aspectRatio(pin.linkRatio, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else {
                        Rectangle().fill(Cork.surface.opacity(0.6)).overlay { ProgressView().controlSize(.small) }
                    }
                }
                .clipped()
                .overlay { if pin.linkKind == "video", image != nil { PlayBadge() } }
                .accessibilityHidden(true)
        case .icon:
            LinkTile(host: pin.host ?? "", icon: image)
        case .none:
            LinkTile(host: pin.host ?? "", icon: nil)
        }
    }
}

/// A site's tile: one of four quiet tints (sage, oat, mist, moss), with its initial in Figtree,
/// or its icon when that's all its page had.
struct LinkTile: View {
    let host: String
    let icon: UIImage?
    var ratio: CGFloat = 2.3
    var corner: CGFloat = 0

    private static let tints: [(Color, Color)] = [
        (.rgb(0xe3ece6), .rgb(0x2f6f62)), (.rgb(0xf0e9dc), .rgb(0x7a5634)),
        (.rgb(0xe4eaee), .rgb(0x3f5d6c)), (.rgb(0xe6e9db), .rgb(0x56663a)),
    ]

    var body: some View {
        let (tile, ink) = Self.tints[PhonePin.tileTint(host)]
        ZStack {
            tile
            RadialGradient(colors: [.white.opacity(0.6), .clear], center: UnitPoint(x: 0.18, y: 0), startRadius: 0, endRadius: 160)
            if let icon {
                Image(uiImage: icon).resizable().scaledToFill()
                    .frame(width: 48, height: 48)
                    .background(.white)
                    .clipShape(.rect(cornerRadius: 11, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 6, y: 3)
            } else {
                Text(PhonePin.tileLetter(host)).font(Theme.headingName.map { .custom($0, size: 40) } ?? .system(size: 40, weight: .semibold)).foregroundStyle(ink.opacity(0.9))
            }
        }
        .aspectRatio(ratio, contentMode: .fit)
        .clipShape(.rect(cornerRadius: corner, style: .continuous))
        .accessibilityHidden(true)
    }
}

/// A video's picture says it plays, as a chat's does.
struct PlayBadge: View {
    var body: some View {
        Image(systemName: "play.fill").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
            .offset(x: 1.5)
            .frame(width: 40, height: 40)
            .background(.black.opacity(0.45), in: .circle)
            .background(.ultraThinMaterial, in: .circle)
            .overlay(Circle().strokeBorder(.white.opacity(0.3), lineWidth: 1))
    }
}

/// Claude's notes for the board (from meetings, or About me): lined paper, under All only.
struct WordsCard: View {
    let words: BoardSnapshot.Words
    let isAccount: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(words.label).font(.footnote.weight(.semibold)).foregroundStyle(Cork.paperInk2)
                .padding(.bottom, 6)
            ForEach(words.lines, id: \.self) { l in
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Circle().strokeBorder(Cork.paperInk3, lineWidth: 1).frame(width: 5, height: 5)
                    Text(l).font(.footnote).foregroundStyle(Cork.paperInk).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.vertical, 6)
                .overlay(alignment: .bottom) { Rectangle().fill(Color.rgb(0xc9d6e3).opacity(0.7)).frame(height: 1) }
            }
            Text(isAccount ? "From About me." : "From your meetings. Claude keeps these.")
                .font(.caption2).foregroundStyle(Cork.paperInk3).padding(.top, 7)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Cork.paper, in: .rect(cornerRadius: 4))
        .overlay(alignment: .top) { Rectangle().fill(Cork.pine.opacity(0.35)).frame(height: 3) }
        .shadow(color: Cork.shadow, radius: 6, y: 4)
        .rotationEffect(.degrees(-0.7))
        .accessibilityElement(children: .combine)
    }
}

// MARK: - A pin, open

/// A pin, full size: its picture (asked for at full size), its words, where it came from, and
/// what you can do with it.
struct PinSheet: View {
    let pin: PhonePin
    let boardKey: String?
    /// After a change here: what to say on the board.
    var onDone: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(MoodPictures.self) private var pictures
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var problem: String?
    @State private var moving = false
    @State private var editing = false
    @State private var removing = false

    private var home: String? { pin.inheritedFrom?.key ?? boardKey }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    picture
                    VStack(alignment: .leading, spacing: 8) {
                        if pin.kind == "link" {
                            let words = [pin.linkWord, pin.preview?.site ?? pin.host].compactMap { $0 }
                            if !words.isEmpty {
                                Text(words.joined(separator: " \u{00b7} ").uppercased()).font(.caption.weight(.bold)).tracking(0.6).foregroundStyle(Theme.pine)
                            }
                        }
                        if let t = pin.title, !t.isEmpty {
                            Text(t).font(Theme.heading(.title2)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                        }
                        // What the page says about itself (ADR-068), under its title, as a chat shows it.
                        if pin.kind == "link", let d = pin.preview?.description, !d.isEmpty {
                            Text(d).font(.callout).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                        }
                        if let text = pin.text, !text.isEmpty, pin.kind == "note" || pin.kind == "quote" {
                            Text(text).font(pin.kind == "quote" ? Theme.serif(.title3) : .body).foregroundStyle(Theme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let why = pin.why, !why.isEmpty {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "heart").font(.footnote).foregroundStyle(Theme.amberInk)
                                Text(why).font(.body).foregroundStyle(Theme.ink2)
                            }
                        }
                        if pin.kind == "link", let s = pin.url, let url = URL(string: s) {
                            Button { openURL(url) } label: {
                                Label("Open \(pin.host ?? "the link")", systemImage: "arrow.up.right.square")
                            }
                            .buttonStyle(QuietButtonStyle())
                            .padding(.top, 6)
                        }
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(pin.byline(now: model.now)).font(.footnote).foregroundStyle(Theme.ink3)
                        if let f = pin.filed, f.by == "claude", let r = f.reason {
                            Text("Claude put it here because \(r).").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                        if let from = pin.inheritedFrom {
                            Text("Pinned on \(from.title). Changes to it happen there, and every board under it sees them.")
                                .font(.footnote).foregroundStyle(Theme.ink3)
                        }
                    }
                    if let problem { MoodBanner(text: problem, symbol: "exclamationmark.circle.fill", tint: Theme.red) }
                }
                .padding(20)
            }
            .background(Theme.paper.ignoresSafeArea())
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button { editing = true } label: { Label("Edit", systemImage: "pencil") }
                        Menu {
                            ForEach((model.state.moodboards?.value.boards ?? []).filter { $0.key != home }) { b in
                                Button(b.title) { Task { await move(to: b.key) } }
                            }
                        } label: { Label("Move to", systemImage: "arrow.right.square") }
                        Divider()
                        Button(role: .destructive) { removing = true } label: { Label("Remove", systemImage: "trash") }
                    } label: {
                        if moving { ProgressView() } else { Label("More", systemImage: "ellipsis") }
                    }
                    .disabled(moving)
                    .accessibilityIdentifier("pin-more")
                }
            }
            .sheet(isPresented: $editing) {
                EditPinSheet(pin: pin) { change in
                    let failed = await model.moodChange(home, change)
                    if failed == nil { onDone("Saved."); dismiss() }
                    return failed
                }
            }
            .confirmationDialog("Take this off the moodboard?", isPresented: $removing, titleVisibility: .visible) {
                Button("Remove", role: .destructive) { Task { await remove() } }
            } message: {
                Text("Claude stops using \u{201c}\(pin.label)\u{201d}\(pin.inheritedFrom.map { " on \($0.title) and every board under it" } ?? "").")
            }
        }
        .presentationDragIndicator(.visible)
        .task { await pictures.load(pin, board: home, full: true, model: model) }
    }

    @ViewBuilder private var picture: some View {
        if pin.hasPicture, !(pin.kind == "link" && pin.linkShape == .icon) {
            let img = pictures.full(pin) ?? pictures.thumb(pin)
            ZStack {
                if let img {
                    Image(uiImage: img).resizable().scaledToFit()
                } else {
                    Rectangle().fill(Theme.line).aspectRatio(1.2, contentMode: .fit)
                }
                if pictures.full(pin) == nil, model.online {
                    ProgressView().padding(10).background(.ultraThinMaterial, in: .circle)
                }
            }
            .frame(maxWidth: .infinity)
            .clipShape(.rect(cornerRadius: 14, style: .continuous))
            .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
            .accessibilityLabel(pin.title ?? "The picture")
        } else if pin.kind == "link" {
            LinkTile(host: pin.host ?? "", icon: pin.hasPicture ? pictures.full(pin) ?? pictures.thumb(pin) : nil, corner: 14)
                .shadow(color: .black.opacity(0.08), radius: 8, y: 3)
        } else if pin.kind == "color", let c = Color(hex: pin.color) {
            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(c).frame(height: 200)
                .overlay(alignment: .bottomLeading) {
                    Text(pin.color ?? "").font(.headline.monospaced())
                        .foregroundStyle(Color.isLight(pin.color) ? Cork.paperInk : .white).padding(14)
                }
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.black.opacity(0.08)))
                .accessibilityLabel("The color \(pin.color ?? "")")
        }
    }

    private func move(to key: String?) async {
        moving = true
        let to: JSONValue = key.map(JSONValue.string) ?? .null
        let failed = await model.moodChange(home, ["op": "move", "id": .string(pin.id), "to": to])
        moving = false
        if let failed { problem = failed } else { onDone("Moved to \(model.boardTitle(key))."); dismiss() }
    }

    private func remove() async {
        moving = true
        let failed = await model.moodChange(home, ["op": "remove", "id": .string(pin.id)])
        moving = false
        if let failed { problem = failed } else { onDone("Removed."); dismiss() }
    }
}
