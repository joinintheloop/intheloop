import SwiftUI

/// "Saved", with a line under it: the share sheet's last moment, and the app's toast.
struct SavedMark: View {
    var title = "Saved"
    var subtitle: String
    var symbol = "checkmark.circle.fill"
    var color = Theme.pine

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 44, weight: .semibold)).foregroundStyle(color)
                .symbolEffect(.bounce, value: title)
            Text(title).font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
            Text(subtitle).font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
        }
        .padding(28)
        .accessibilityElement(children: .combine)
    }
}
