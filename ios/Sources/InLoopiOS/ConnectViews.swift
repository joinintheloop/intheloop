import InLoopKit
import SwiftUI

/// After scanning a code that carries Connect: the person says yes on the Mac. One calm sheet
/// that says where to look, waits, and then says it worked (or why not).
struct JoinSheet: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            Orb(size: 44, presence: model.joining == .approved ? .idle : .thinking)
            VStack(alignment: .leading, spacing: 10) {
                Text(title).font(Theme.heading(.title)).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text(LocalizedStringKey(detail)).font(.body).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if case let .waiting(until) = model.joining {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Waiting for \(model.macName)…").font(.subheadline).foregroundStyle(Theme.ink2)
                }
                Text("The code works until \(until.formatted(.dateTime.hour().minute())).")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            } else if model.joining == .claiming {
                HStack(spacing: 10) { ProgressView(); Text("Asking \(model.macName)…").font(.subheadline).foregroundStyle(Theme.ink2) }
            }
            Spacer(minLength: 0)
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "lock.fill").foregroundStyle(Theme.pine).font(.body.weight(.semibold)).frame(width: 22)
                Text("Away from home, your Mac and this iPhone talk through an encrypted relay that can't read your loops.")
                    .font(.footnote).foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            Button {
                if case .waiting = model.joining { model.cancelJoin() } else if model.joining == .claiming { model.cancelJoin() } else { model.joining = nil }
            } label: { Text(buttonTitle) }
                .buttonStyle(QuietButtonStyle())
        }
        .padding(.horizontal, 24)
        .padding(.top, 36)
        .padding(.bottom, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.paper.ignoresSafeArea())
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(isWaiting)
    }

    private var isWaiting: Bool {
        if case .waiting = model.joining { return true }
        return model.joining == .claiming
    }

    private var title: String {
        switch model.joining {
        case .approved: "Connect is on"
        case .failed: "Connect didn't start"
        default: "Approve on your Mac"
        }
    }

    private var detail: String {
        switch model.joining {
        case .approved: "This iPhone reaches \(model.macName) from anywhere now, not only on its Wi-Fi."
        case let .failed(why): "\(why) This iPhone still works on your Mac's Wi-Fi."
        default: "On \(model.macName), choose **Approve** for \u{201C}\(model.deviceName)\u{201D}. Then this iPhone reaches it away from home too."
        }
    }

    private var buttonTitle: String {
        switch model.joining {
        case .approved, .failed: "Done"
        default: "Skip · home Wi-Fi only"
        }
    }
}
