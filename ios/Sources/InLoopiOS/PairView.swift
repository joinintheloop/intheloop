import InLoopKit
import SwiftUI

/// First run: pair with the Mac. The Mac shows a QR code; the Camera opens its `inloop://pair`
/// link here. Pasting the link works too. The local-network prompt is explained before iOS shows
/// it, so a "Don't Allow" isn't an accident.
struct PairView: View {
    @Environment(AppModel.self) private var model
    @State private var text = ""
    @State private var problem: String?
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                // What the Mac heard of an Unpair done here.
                if let notice = model.notice {
                    HStack(alignment: .top, spacing: 8) {
                        Text(notice).font(.footnote).foregroundStyle(Theme.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button { model.notice = nil } label: {
                            Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.ink3)
                        }
                        .accessibilityLabel("Dismiss")
                    }
                    .card(padding: 12)
                }
                VStack(alignment: .leading, spacing: 12) {
                    // The app names itself here, first run: the wordmark, the Open O in "loop".
                    Image("Wordmark")
                        .resizable().scaledToFit()
                        .frame(width: 168)
                        .padding(.bottom, 6)
                        .accessibilityLabel("In the Loop")
                    Text("Your loops, from your iPhone")
                        .font(Theme.heading(.title))
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text("In the Loop runs on your Mac, with your Claude plan. This iPhone is its remote.")
                        .font(.body).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                VStack(alignment: .leading, spacing: 14) {
                    SectionLabel(text: "Pair in two steps")
                    Step(n: 1, text: "On your Mac, open In the Loop's settings and choose **Pair a phone**.")
                    Step(n: 2, text: "Tap **Scan the code** and point this iPhone at it. If your Mac asks, choose **Approve**.")
                }
                .card(padding: 18)
                // The link, only once there is one: pasted, or a code that didn't work.
                if !text.isEmpty || problem != nil {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionLabel(text: "Pairing link")
                        TextField("", text: $text, prompt: Text("inloop://pair?…").foregroundStyle(Theme.ink3), axis: .vertical)
                            .font(.system(.footnote, design: .monospaced))
                            .lineLimit(1...4)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focused)
                            .padding(14)
                            .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
                            .accessibilityLabel("Pairing link")
                        if let problem {
                            Label(problem, systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(Theme.red)
                        }
                    }
                }
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: "wifi").foregroundStyle(Theme.pine).font(.body.weight(.semibold)).frame(width: 22)
                    Text("iOS will ask to find devices on your local network. Choose **Allow**: that's how this iPhone finds your Mac. Nothing leaves your Wi-Fi.")
                        .font(.footnote).foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                // What it's for, in three lines a person can scan (Apple's welcome screens). After the
                // steps: on a small phone the steps are what has to show above the Scan button.
                VStack(alignment: .leading, spacing: 14) {
                    SectionLabel(text: "Then, from this iPhone")
                    Feature(symbol: "sparkles", text: "See what Claude made between meetings")
                    Feature(symbol: "text.bubble", text: "Answer its questions and leave notes")
                    Feature(symbol: "video", text: "Take a meeting, like a call")
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 20)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.paper.ignoresSafeArea())
        .fullScreenCover(isPresented: Bindable(model).scannerOpen) { ScannerSheet() }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 8) {
                if text.isEmpty {
                    Button { model.scannerOpen = true } label: {
                        Label("Scan the code", systemImage: "qrcode.viewfinder").labelStyle(.titleAndIcon)
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityHint("Opens the camera to read the code your Mac shows")
                } else {
                Button {
                    focused = false
                    busy = true
                    Task {
                        problem = await model.pair(with: text)
                        busy = false
                    }
                } label: {
                    HStack(spacing: 8) {
                        if busy { ProgressView().tint(.white) }
                        Text(busy ? "Pairing…" : "Pair with my Mac")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                }
                if text.isEmpty {
                    // The system's paste button: no "allow paste" prompt.
                    // A pasted link pairs at once: no second button to find.
                    PasteButton(payloadType: String.self) { strings in
                        guard let s = strings.first else { return }
                        text = s
                        busy = true
                        Task {
                            problem = await model.pair(with: s)
                            busy = false
                        }
                    }
                    .labelStyle(.titleAndIcon)
                    .buttonBorderShape(.capsule)
                    .tint(Theme.pine)
                    // App Review, or anyone without the Mac app yet (ADR-052). Pinned here, not at
                    // the end of the page: there it sat below the fold, under these buttons.
                    TryDemoButton()
                }
            }
            .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 8)
            .background(Theme.paper.opacity(0.97).ignoresSafeArea())
        }
    }
}

private struct Feature: View {
    let symbol: String
    let text: String
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold)).foregroundStyle(Theme.pine)
                .frame(width: 36, height: 36)
                .background(Theme.pineSoft.opacity(0.7), in: .rect(cornerRadius: 10, style: .continuous))
                .accessibilityHidden(true)
            Text(text).font(.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct Step: View {
    let n: Int
    let text: LocalizedStringKey
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(n)").font(.footnote.weight(.bold)).foregroundStyle(.white)
                .frame(width: 24, height: 24).background(Theme.pine, in: .circle)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
            Text(text).font(.body).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
