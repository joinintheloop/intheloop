import InLoopKit
import SwiftUI

/// A starting point, checked (ADR-065): what it is and where it's from, what you'd start with,
/// what was taken out before anything was copied, and anything to weigh. "Start my loop from
/// this" goes on to how Claude works with you; Cancel lets the Mac throw its copy away.
struct StartingPointSheet: View {
    @Environment(AppModel.self) private var model
    @Bindable var flow: NewLoopFlow
    let onUse: () -> Void
    let onCancel: () -> Void

    var body: some View {
        Group {
            if flow.reviewing {
                Checking(mac: model.macName)
            } else if let r = flow.review {
                ReviewCard(review: r, onUse: onUse, onCancel: onCancel)
            } else {
                Problem(text: flow.reviewError ?? "Your Mac couldn’t check that starting point.", onBack: onCancel)
            }
        }
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(28)
    }
}

/// While the Mac fetches and reads it (it can take a minute).
private struct Checking: View {
    let mac: String

    var body: some View {
        ZStack {
            PineField().ignoresSafeArea()
            VStack(spacing: 16) {
                OpenOMark(size: 56, look: .working, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
                Text("Checking it").font(Theme.heading(.title)).foregroundStyle(.white)
                Text("\(mac) reads it, takes out anything that could run, and drafts a charter from it. This can take a minute.")
                    .font(.subheadline).foregroundStyle(.white.opacity(0.82))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(32)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("starting-checking")
    }
}

private struct Problem: View {
    let text: String
    let onBack: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Image(systemName: "exclamationmark.triangle").font(.title).foregroundStyle(Theme.red)
            Text("That didn’t work").font(Theme.heading(.title2)).foregroundStyle(Theme.ink)
            Text(text).font(.body).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Back", action: onBack).buttonStyle(QuietButtonStyle())
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.paper.ignoresSafeArea())
    }
}

private struct ReviewCard: View {
    let review: PhoneStartingReview
    let onUse: () -> Void
    let onCancel: () -> Void

    private var r: PhoneStartingReview { review }
    private var stops: [PhoneStartingReview.Warning] { r.warnings.filter { $0.level == "stop" } }
    private var warns: [PhoneStartingReview.Warning] { r.warnings.filter { $0.level == "warn" } }
    private var notes: [PhoneStartingReview.Warning] { r.warnings.filter { $0.level != "stop" && $0.level != "warn" } }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                header
                VStack(alignment: .leading, spacing: 22) {
                    if let refused = r.refused {
                        Label(refused, systemImage: "xmark.octagon")
                            .font(.subheadline.weight(.medium)).foregroundStyle(Theme.red)
                            .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.red.opacity(0.08), in: .rect(cornerRadius: 14, style: .continuous))
                    }
                    startWith
                    checked
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.paper)
            }
        }
        .background(alignment: .bottom) { Theme.paper.frame(height: 400).ignoresSafeArea() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 10) {
                if r.refused == nil {
                    Button(action: onUse) { Text(warns.isEmpty ? "Start my loop from this" : "Start my loop anyway") }
                        .buttonStyle(PrimaryButtonStyle(tint: warns.isEmpty ? Theme.pine : Theme.amberInk))
                        .accessibilityIdentifier("starting-use")
                }
                Button(r.refused == nil ? "Cancel" : "Back", action: onCancel).buttonStyle(QuietButtonStyle())
                    .accessibilityIdentifier("starting-cancel")
            }
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 8)
            .background(Theme.paper.opacity(0.97).ignoresSafeArea())
            .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                if r.tier == "featured" {
                    OpenOMark(size: 14, look: .closed, arc: .rgb(0xe6f2ed), dot: .rgb(0xe8b03a))
                    Text("Featured · reviewed by \(r.reviewed?.by ?? "In the Loop")\(r.reviewed.map { " · \(shortDate($0.date))" } ?? "")")
                } else {
                    Image(systemName: "link")
                    Text("From a link · not reviewed by In the Loop")
                }
            }
            .font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.8))
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(r.name).font(Theme.heading(.title)).foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(r.promise).font(.subheadline).foregroundStyle(.white.opacity(0.85))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                LoopGlyph(kind: .template, id: "starting-point", size: 52, ink: .onField)
            }
            FlowSource(review: r)
        }
        .padding(.horizontal, 20).padding(.top, 28).padding(.bottom, 22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PineField(ring: false))
    }

    private var startWith: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionLabel(text: "What you’ll start with")
            if r.refused != nil {
                Text("Nothing was kept on your Mac.").font(.subheadline).foregroundStyle(Theme.ink3)
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    if let after = r.after {
                        item("sparkles", Text("After your first meeting: ").bold() + Text(LoopWords.lower(after)))
                    }
                    if let role = r.role {
                        HStack(alignment: .top, spacing: 10) {
                            LoopGlyph(kind: .role, id: role.id, size: 26)
                            (Text(RoleCards.name(role.id, fallback: role.label)).bold()
                                + Text(", \(role.step.lowercased()) at a time. You can change it next."))
                                .font(.subheadline).foregroundStyle(Theme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    item("folder", Text(r.kept.work.isEmpty ? "No work yet" : "The work so far (\(r.kept.work.prefix(4).joined(separator: ", "))\(r.kept.work.count > 4 ? " and \(r.kept.work.count - 4) more" : ""))").bold()
                        + Text(", copied into your own loop with its own history."))
                    if !r.charter.isEmpty {
                        item("doc.text", Text("A charter draft").bold() + Text(" (\(Words.plural(r.charter.count, "part"))), marked to check in your first meeting."))
                    }
                    if let q = r.kickoff.first {
                        item("questionmark.bubble", Text(Words.plural(r.kickoff.count, "question")).bold() + Text(" for your first meeting, like “\(q)”"))
                    }
                    if r.kept.pictures > 0 {
                        item("photo.on.rectangle", Text(Words.plural(r.kept.pictures, "picture")).bold() + Text(" for your moodboard, copied in"))
                    }
                }
            }
        }
    }

    private var checked: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionLabel(text: "Checked for you")
            ForEach(stops + warns, id: \.title) { WarningRow(w: $0) }
            if let removed = r.removed, !removed.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    (Text("Taken out").bold() + Text(" before anything was copied:"))
                        .font(.subheadline).foregroundStyle(Theme.ink)
                    ForEach(removed, id: \.why) { g in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(g.paths.joined(separator: ", ") + (g.more > 0 ? " and \(g.more) more" : ""))
                                .font(.footnote.monospaced()).foregroundStyle(Theme.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(g.why + ".").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 2) }
                    }
                }
                .card(padding: 14)
                .accessibilityIdentifier("starting-removed")
            } else if r.refused == nil, r.removed != nil {
                HStack(alignment: .top, spacing: 10) {
                    OpenOMark(size: 16, look: .closed)
                    Text("Nothing needed taking out: no programs, hooks, tool settings or hidden files.")
                        .font(.subheadline).foregroundStyle(Theme.ink2).fixedSize(horizontal: false, vertical: true)
                }
                .card(padding: 14)
            }
            ForEach(notes, id: \.title) { WarningRow(w: $0) }
        }
    }

    private func item(_ symbol: String, _ text: Text) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol).font(.subheadline).foregroundStyle(Theme.pine).frame(width: 26)
            text.font(.subheadline).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func shortDate(_ iso: String) -> String {
        guard let d = ISODate.parse(iso) ?? (try? Date(iso, strategy: .iso8601.year().month().day())) else { return iso }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }
}

/// Where it's from: owner/repo, stars, last update, licence.
private struct FlowSource: View {
    let review: PhoneStartingReview

    var body: some View {
        let s = review.source
        var bits = ["\(s.owner)/\(s.repo)"]
        if let stars = s.stars { bits.append("★ \(stars)") }
        if let u = s.updatedAt.flatMap(ISODate.parse) { bits.append("Updated \(u.formatted(.dateTime.day().month(.abbreviated).year()))") }
        if review.license.kind != "none", review.refused == nil { bits.append(review.license.name) }
        return Text(bits.joined(separator: "  ·  "))
            .font(.footnote.weight(.medium).monospacedDigit())
            .foregroundStyle(.white.opacity(0.75))
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct WarningRow: View {
    let w: PhoneStartingReview.Warning

    var body: some View {
        let (symbol, ink, fill): (String, Color, Color) = switch w.level {
        case "stop": ("xmark.octagon.fill", Theme.red, Theme.red.opacity(0.08))
        case "warn": ("exclamationmark.triangle.fill", Theme.amberInk, Theme.amberSoft)
        default: ("info.circle", Theme.ink2, Theme.card)
        }
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(ink)
            (Text(w.title + ". ").bold() + Text(w.detail))
                .font(.subheadline).foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(fill, in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(w.level == "note" ? Theme.line : .clear, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }
}
