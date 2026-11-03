import InLoopKit
import SwiftUI

/// The top of the You tab: your name, which Mac this iPhone works with, and this iPhone's
/// nickname, renamed in place. A deep pine field like the Mac's Home hero, with the Open O large
/// in its corner; the one place the title sets the tone here.
struct YouHeader: View {
    @Environment(AppModel.self) private var model
    @State private var renaming = false
    @State private var draft = ""
    @FocusState private var focused: Bool

    private var name: String { model.youSettings?.me.name ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .center, spacing: 16) {
                Monogram(name: name)
                VStack(alignment: .leading, spacing: 4) {
                    Text(name.isEmpty ? "You" : name)
                        .font(Theme.heading(.largeTitle))
                        .foregroundStyle(Theme.callInk)
                        .lineLimit(2).minimumScaleFactor(0.7)
                        .accessibilityAddTraits(.isHeader)
                    Text("\(model.macName) \u{B7} \(model.online ? "connected" : "away")")
                        .font(.subheadline).foregroundStyle(Theme.callInk2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Rectangle().fill(.white.opacity(0.14)).frame(height: 1)
            if renaming { renameField } else { nicknameRow }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(YouHeroField())
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        // A rim, so the field holds its edge on the dark paper too.
        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(.white.opacity(0.12)))
        .animation(.spring(duration: 0.3), value: renaming)
    }

    private var nicknameRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                GlyphView(glyph: .phone, size: 22, tint: Theme.callPine)
                VStack(alignment: .leading, spacing: 1) {
                    Text("This iPhone").font(.caption.weight(.semibold)).foregroundStyle(Theme.callInk2)
                    Text(model.deviceName).font(.body.weight(.semibold)).foregroundStyle(Theme.callInk)
                }
                Spacer(minLength: 8)
                Button {
                    draft = model.deviceName == DeviceNickname.fallback ? "" : model.deviceName
                    renaming = true
                    focused = true
                } label: {
                    Text("Rename")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.callInk)
                        .padding(.horizontal, 14).padding(.vertical, 7)
                        .background(.white.opacity(0.14), in: .capsule)
                        .overlay(Capsule().strokeBorder(.white.opacity(0.22)))
                }
                .accessibilityLabel("Rename this iPhone, now \(model.deviceName)")
            }
            .accessibilityElement(children: .contain)
            if let w = model.state.welcome, w.renamedOnMac, w.name != model.deviceName {
                Text("On your Mac it\u{2019}s called \u{201C}\(w.name)\u{201D}.")
                    .font(.footnote).foregroundStyle(Theme.callInk2)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("The name your Mac shows for this iPhone.")
                    .font(.footnote).foregroundStyle(Theme.callInk2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var renameField: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Call this iPhone").font(.caption.weight(.semibold)).foregroundStyle(Theme.callInk2)
            TextField("", text: $draft, prompt: Text(DeviceNickname.fallback).foregroundStyle(Theme.callInk2.opacity(0.7)))
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.callInk)
                .tint(Theme.amber)
                .focused($focused)
                .submitLabel(.done)
                .textInputAutocapitalization(.words)
                .onSubmit(save)
                .onChange(of: draft) { _, v in if v.count > DeviceNickname.maxLength { draft = String(v.prefix(DeviceNickname.maxLength)) } }
                .padding(.horizontal, 14).frame(minHeight: 46)
                .background(.white.opacity(0.1), in: .rect(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.white.opacity(0.22)))
                .accessibilityLabel("This iPhone's name")
            HStack(spacing: 10) {
                Text("Leave it empty for \u{201C}\(DeviceNickname.fallback)\u{201D}.")
                    .font(.footnote).foregroundStyle(Theme.callInk2)
                Spacer(minLength: 8)
                Button("Cancel") { renaming = false; focused = false }
                    .font(.subheadline.weight(.medium)).foregroundStyle(Theme.callInk)
                Button(action: save) {
                    Text("Save").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.call)
                        .padding(.horizontal, 16).padding(.vertical, 7)
                        .background(Theme.callInk, in: .capsule)
                }
            }
        }
    }

    private func save() {
        let raw = draft
        renaming = false
        focused = false
        guard (DeviceNickname.clean(raw) ?? DeviceNickname.fallback) != model.deviceName else { return }
        Task { await model.setNickname(raw) }
    }
}

/// Your initial, in Figtree on the pine, with the amber dot that means you at half past one.
private struct Monogram: View {
    let name: String
    @ScaledMetric(relativeTo: .largeTitle) private var side: CGFloat = 60

    var body: some View {
        ZStack {
            Circle().fill(.white.opacity(0.12))
            Circle().strokeBorder(.white.opacity(0.26), lineWidth: 1)
            Text(String(name.first ?? "Y").uppercased())
                .font(Theme.heading(.title))
                .foregroundStyle(Theme.callInk)
            Circle().fill(Theme.amber)
                .frame(width: side * 0.22, height: side * 0.22)
                .overlay(Circle().strokeBorder(Color.rgb(0x1f4a41), lineWidth: side * 0.04))
                .offset(x: side * 0.5 * sin(.pi / 4), y: -side * 0.5 * cos(.pi / 4))
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }
}

/// The header's colour field: deep pine, lighter at the top, with the Open O drawn large and
/// faint off its corner, its amber dot in the break. The same in light and dark.
struct YouHeroField: View {
    var body: some View {
        GeometryReader { geo in
            let d = max(geo.size.height * 0.9, 190)
            let centre = CGPoint(x: geo.size.width - d * 0.42, y: d * 0.62)
            ZStack {
                LinearGradient(colors: [.rgb(0x2c6a5d), .rgb(0x1d4a41), .rgb(0x163a33)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                // The loop alone: the amber dot is the monogram's, the one "you" on this card.
                OpenOArc(half: OpenO.half(clear: OpenO.clear))
                    .stroke(.white.opacity(0.1), style: StrokeStyle(lineWidth: OpenO.stroke * d, lineCap: .round))
                    .frame(width: d, height: d)
                    .position(centre)
            }
        }
        .accessibilityHidden(true)
    }
}
