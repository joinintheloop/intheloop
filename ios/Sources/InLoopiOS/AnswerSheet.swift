import InLoopKit
import SwiftUI

/// Answer one of Claude's questions before the meeting. The answer is recorded on the Mac as
/// yours, and the meeting plan drops the question. Written offline, it waits in the outbox.
struct AnswerSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let question: InboxItem
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 10) {
                Orb(size: 26)
                Text(model.state.loop(question.project)?.title ?? question.project)
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink2)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.subheadline.weight(.bold)).foregroundStyle(Theme.ink3)
                        .frame(width: 32, height: 32).background(Theme.line.opacity(0.6), in: .circle)
                }
                .accessibilityLabel("Close")
            }
            Text(question.text)
                .font(Theme.serif(.title2))
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            TextField("", text: $text, prompt: Text("Your answer, in your words").foregroundStyle(Theme.ink3), axis: .vertical)
                .lineLimit(2...6)
                .focused($focused)
                .padding(14)
                .background(Theme.card, in: .rect(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.line))
            Spacer(minLength: 0)
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    let t = text
                    dismiss()
                    Task { await model.answer(question, with: t) }
                } label: { Text(model.online ? "Send answer" : "Queue answer") }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Text(model.online
                     ? "Claude records it as your answer and drops it from the meeting."
                     : "Your Mac is away. The answer goes when it's back.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
        .padding(20)
        .background(Theme.paper.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .onAppear { focused = true }
    }
}
