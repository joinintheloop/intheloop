import InLoopKit
import SwiftUI

/// A decision, Apple Pay-style: a half sheet, the words first, then two or three big buttons.
/// "Something else" says it in your own words instead. Confirm asks get Yes / Not yet.
struct DecisionSheet: View {
    @Environment(AppModel.self) private var model
    let ask: Ask
    @State private var other = false
    @State private var otherText = ""
    @State private var chosen: String?
    @FocusState private var typing: Bool

    private var sending: Bool { model.state.meeting?.answering == ask.id }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 10) {
                    Orb(size: 24, presence: .listening)
                    Text(kicker).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.callInk2)
                }
                .accessibilityElement(children: .combine)
                Text(ask.words)
                    .font(Theme.serif(.title2))
                    .foregroundStyle(Theme.callInk)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                switch ask {
                case let .choice(_, _, options):
                    VStack(spacing: 10) {
                        ForEach(Array(options.enumerated()), id: \.element.id) { i, o in optionButton(o, at: i) }
                    }
                case .confirm:
                    VStack(spacing: 10) {
                        Button { pick("yes", .confirm(id: ask.id, yes: true)) } label: { Text("Yes, go ahead") }
                            .buttonStyle(PrimaryButtonStyle(tint: Theme.callPine.opacity(0.9)))
                        Button { pick("no", .confirm(id: ask.id, yes: false)) } label: { Text("Not yet") }
                            .buttonStyle(CallQuietButtonStyle())
                    }
                case .rate:
                    EmptyView()
                }
                if other {
                    HStack(spacing: 10) {
                        TextField("", text: $otherText, prompt: Text("Say it your way").foregroundStyle(Theme.callInk2), axis: .vertical)
                            .lineLimit(1...4)
                            .focused($typing)
                            .foregroundStyle(Theme.callInk)
                            .padding(12)
                            .background(Theme.callRaised, in: .rect(cornerRadius: 14, style: .continuous))
                        Button {
                            let t = otherText
                            otherText = ""
                            Task { await model.say(t) }
                        } label: {
                            Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundStyle(Theme.call)
                                .frame(width: 40, height: 40).background(Theme.callPine, in: .circle)
                        }
                        .accessibilityLabel("Send")
                    }
                } else {
                    Button { other = true; typing = true } label: {
                        Text("Something else…").font(.body.weight(.medium)).foregroundStyle(Theme.callPine)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
            }
            .padding(.horizontal, 22).padding(.top, 26).padding(.bottom, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.callSurface)
        .presentationCornerRadius(28)
        .interactiveDismissDisabled(sending)
        .preferredColorScheme(.dark)
    }

    private var kicker: String {
        switch ask {
        case .choice: "One call for you"
        case .confirm: "Claude checks with you"
        case .rate: "One last thing"
        }
    }

    private func optionButton(_ o: AskOption, at i: Int) -> some View {
        let isChosen = chosen == o.id || model.pressed == "option-\(o.id)"
        // A lettered option shows its letter; a worded one (the kickoff's roles, "collaborator")
        // shows its number, as the Mac's card does.
        let key = o.id.count <= 2 ? o.id : String(i + 1)
        return Button { pick(o.id, .choice(id: ask.id, optionId: o.id)) } label: {
            HStack(alignment: .center, spacing: 14) {
                Text(key)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(Theme.call)
                    .frame(width: 40, height: 40)
                    .background(Theme.amber, in: .circle)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(o.label).font(.body.weight(.semibold)).foregroundStyle(Theme.callInk)
                            .multilineTextAlignment(.leading)
                        if o.recommended {
                            Text("Suggested").font(.caption2.weight(.bold)).foregroundStyle(Theme.call)
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Theme.amber, in: .capsule)
                        }
                    }
                    if let d = o.detail { Text(d).font(.footnote).foregroundStyle(Theme.callInk2).multilineTextAlignment(.leading) }
                }
                Spacer(minLength: 0)
                if isChosen && sending { ProgressView().tint(Theme.callInk) }
            }
            .padding(.horizontal, 14).padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
            .background(isChosen ? Theme.callLine : Theme.callRaised, in: .rect(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(isChosen ? Theme.amber : Theme.callLine, lineWidth: isChosen ? 2 : 1))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(sending)
        .accessibilityLabel("\(key): \(o.label)\(o.recommended ? ", suggested" : "")")
        .accessibilityHint(o.detail ?? "")
    }

    private func pick(_ id: String, _ answer: Answer) {
        chosen = id
        Task { await model.answer(ask, answer) }
    }
}

struct CallQuietButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(Theme.callInk)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Theme.callRaised.opacity(configuration.isPressed ? 0.7 : 1), in: .rect(cornerRadius: 14, style: .continuous))
    }
}
