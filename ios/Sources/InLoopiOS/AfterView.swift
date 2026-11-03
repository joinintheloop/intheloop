import InLoopKit
import SwiftUI

/// The end card: what was decided, what Claude will build, when you meet next, and how it was
/// (five taps, not a dialog). Claude's building shows live until you close it.
struct AfterView: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting
    /// Set once the card is up, so the loop closes in front of you rather than already shut.
    @State private var closed = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(spacing: 10) {
                    // The loop: turning while Claude builds, closing round the dot once you've decided.
                    OpenOMark(size: 44, look: building ? .working : (closed && !meeting.decided.isEmpty ? .closed : .rest))
                        .task {
                            try? await Task.sleep(for: .milliseconds(450))
                            closed = true
                        }
                    Text("That's the meeting.")
                        .font(Theme.heading(.title))
                        .foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    Text(subtitle).font(.subheadline).foregroundStyle(Theme.ink3)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 8)

                section("Decided") {
                    if meeting.decided.isEmpty {
                        Text("Nothing to decide this time.").font(.subheadline).foregroundStyle(Theme.ink3)
                    }
                    ForEach(Array(meeting.decided.enumerated()), id: \.offset) { _, d in
                        Label { Text(d.answer).font(.body).foregroundStyle(Theme.ink) } icon: {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.pine)
                        }
                        .accessibilityLabel("Decided: \(d.answer)")
                    }
                }

                section("Claude will build") {
                    if meeting.builds.isEmpty {
                        Text(meeting.ended ? "Claude is planning the work." : "Claude starts once the meeting ends.")
                            .font(.subheadline).foregroundStyle(Theme.ink3)
                    }
                    ForEach(Array(meeting.builds.enumerated()), id: \.offset) { i, b in
                        HStack(spacing: 10) {
                            Image(systemName: i == meeting.builds.count - 1 && building ? "hammer.fill" : "circle.fill")
                                .font(.system(size: i == meeting.builds.count - 1 && building ? 13 : 6))
                                .foregroundStyle(Theme.pine)
                                .frame(width: 18)
                            Text(b).font(.body).foregroundStyle(Theme.ink)
                        }
                    }
                    if building {
                        Text("Building now, on \(model.macName).").font(.footnote).foregroundStyle(Theme.pine)
                    }
                }

                if let booked = meeting.booked, let date = booked.date {
                    section("Next meeting") {
                        HStack(alignment: .center) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(date.formatted(.dateTime.weekday(.wide).hour().minute()))
                                    .font(.headline).foregroundStyle(Theme.ink)
                                Text(date.formatted(.dateTime.month(.wide).day()))
                                    .font(.subheadline).foregroundStyle(Theme.ink3)
                            }
                            Spacer()
                            if let ics = CalendarFile.write(title: meeting.title ?? "In the Loop", start: date, meetingId: booked.meetingId) {
                                ShareLink(item: ics, preview: SharePreview("\(meeting.title ?? "Meeting") with Claude")) {
                                    Label("Add to Calendar", systemImage: "calendar.badge.plus").font(.subheadline.weight(.semibold))
                                }
                                .tint(Theme.pine)
                            }
                        }
                    }
                }

                Rating(meeting: meeting)
            }
            .padding(.horizontal, 22)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .background(Theme.paper.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) {
            Button { model.closeMeeting() } label: { Text("Done") }
                .buttonStyle(PrimaryButtonStyle())
                // ADR-092: after a meeting on this iPhone, how to show Claude another app.
                .claudeTip(.afterPiP, when: meeting.fromPhone && model.pip.supported, arrow: .bottom)
                .padding(.horizontal, 22).padding(.top, 10).padding(.bottom, 6)
                .background(Theme.paper.opacity(0.96).ignoresSafeArea())
        }
    }

    private var building: Bool { meeting.buildStatus == "started" || meeting.buildStatus == "progress" }

    private var subtitle: String {
        var parts = [meeting.title ?? "Your loop"]
        if let start = meeting.startedAt {
            let mins = max(1, Int(model.now.timeIntervalSince(start) / 60))
            parts.append("\(mins) min")
        }
        return parts.joined(separator: " · ")
    }

    private func section<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionLabel(text: title)
            VStack(alignment: .leading, spacing: 10) { content() }.card()
        }
    }
}

/// Five taps. A low score asks for one line, nothing more. Another tap changes it.
private struct Rating: View {
    @Environment(AppModel.self) private var model
    let meeting: LiveMeeting

    /// What the circles show: the tap on its way, else what the Mac took, else the tour's finger.
    private var shown: Int? { model.rating ?? meeting.rated }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionLabel(text: "How was it?")
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 0) {
                    ForEach(1...5, id: \.self) { n in
                        let filled = (shown ?? model.pressedScore ?? 0) >= n
                        Button { Task { await model.rate(n) } } label: {
                            Image(systemName: filled ? "circle.fill" : "circle")
                                .font(.system(size: 30, weight: .regular))
                                .foregroundStyle(filled ? Theme.amber : Theme.ink3.opacity(0.85))
                                .frame(maxWidth: .infinity, minHeight: 52)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(n == 1 ? "1 of 5, not useful" : n == 5 ? "5 of 5, great" : "\(n) of 5")
                        .accessibilityAddTraits(shown == n ? .isSelected : [])
                        .accessibilityIdentifier("rate-\(n)")
                    }
                }
                HStack {
                    Text("Not useful")
                    Spacer()
                    Text("Great")
                }
                .font(.caption).foregroundStyle(Theme.ink3)
                .padding(.horizontal, 8)
                .accessibilityHidden(true)
                Text(shown == nil ? "Tap to rate. Claude reads every one." : "Thanks. Claude will use it next time. Tap another to change it.")
                    .font(.footnote).foregroundStyle(Theme.ink3)
                    .accessibilityIdentifier("rate-note")
            }
            .card()
        }
    }
}

extension AppModel {
    /// The tour's finger on a rating circle.
    var pressedScore: Int? { pressed.flatMap { $0.hasPrefix("rate-") ? Int($0.dropFirst(5)) : nil } }
}

/// The next booking as an .ics file, to hand to Calendar (or anything else) with the share sheet.
enum CalendarFile {
    static func write(title: String, start: Date, meetingId: String) -> URL? {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        func stamp(_ d: Date) -> String {
            let c = utc.dateComponents([.year, .month, .day, .hour, .minute, .second], from: d)
            return String(format: "%04d%02d%02dT%02d%02d%02dZ", c.year ?? 0, c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0, c.second ?? 0)
        }
        let end = start.addingTimeInterval(25 * 60)
        let safeId = meetingId.filter { $0.isLetter || $0.isNumber || $0 == "_" }
        let ics = """
        BEGIN:VCALENDAR\r
        VERSION:2.0\r
        PRODID:-//In the Loop//iOS//EN\r
        BEGIN:VEVENT\r
        UID:\(safeId)@intheloop\r
        DTSTAMP:\(stamp(Date()))\r
        DTSTART:\(stamp(start))\r
        DTEND:\(stamp(end))\r
        SUMMARY:\(title.replacingOccurrences(of: "\n", with: " ")) with Claude\r
        END:VEVENT\r
        END:VCALENDAR\r

        """
        let url = FileManager.default.temporaryDirectory.appending(path: "\(safeId.isEmpty ? "meeting" : safeId).ics")
        do { try ics.write(to: url, atomically: true, encoding: .utf8) } catch { return nil }
        return url
    }
}
