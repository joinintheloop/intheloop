import SwiftUI
import UIKit

/// You › About In the Loop: the version, what stays private, and the licences of the two fonts
/// the app carries (Figtree for titles, Fraunces for Claude's words; everything else is the
/// system's own).
struct AboutAppView: View {
    var body: some View {
        List {
            Section {
                VStack(spacing: 16) {
                    OpenOMark(size: 76)
                    Image("Wordmark")
                        .resizable().scaledToFit()
                        .frame(width: 168)
                        .accessibilityLabel("In the Loop")
                    Text(version)
                        .font(.footnote.monospacedDigit()).foregroundStyle(Theme.ink3)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
                .listRowBackground(Color.clear)
            }

            Section {
                HStack(alignment: .top, spacing: 14) {
                    GlyphTile(.privacy)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(AppVersion.privacy).font(.body.weight(.semibold)).foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Text("Claude works on your Mac, on your own plan. This iPhone shows what your Mac shares with it and asks it to do things. Away from home, the relay passes along sealed messages it can\u{2019}t read.")
                            .font(.subheadline).foregroundStyle(Theme.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, 4)
                .youRow()
            } header: { YouSectionHeader("Privacy") }

            Section {
                NavigationLink { LicenceView(font: "Figtree") } label: {
                    SettingsRow(glyph: .fonts, title: "Figtree", subtitle: "Erik Kennedy \u{B7} SIL Open Font License 1.1")
                }
                .youRow()
                NavigationLink { LicenceView(font: "Fraunces") } label: {
                    SettingsRow(glyph: .fonts, title: "Fraunces", subtitle: "Undercase Type \u{B7} SIL Open Font License 1.1")
                }
                .youRow()
            } header: { YouSectionHeader("Fonts") } footer: {
                Text("Titles are set in Figtree, Claude\u{2019}s words in Fraunces. Everything else is San Francisco, the iPhone\u{2019}s own.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
            }
        }
        .youList()
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var version: String {
        var v = "Version \(AppVersion.short) (\(AppVersion.build))"
        if let c = AppVersion.commit { v += " \u{B7} \(c)" }
        return v
    }
}

/// A bundled font's licence, in full, as the OFL asks.
struct LicenceView: View {
    let font: String

    private var text: String {
        NSDataAsset(name: "OFL-\(font)").flatMap { String(data: $0.data, encoding: .utf8) }
            ?? "\(font) is licensed under the SIL Open Font License, Version 1.1 (openfontlicense.org)."
    }

    var body: some View {
        ScrollView {
            Text(text)
                .font(.footnote.monospaced())
                .foregroundStyle(Theme.ink2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .card(padding: 16)
                .padding(20)
        }
        .background(YouBackground())
        .navigationTitle(font)
        .navigationBarTitleDisplayMode(.inline)
    }
}
