import InLoopKit
import SwiftUI

/// The app's words for what the Mac reports, in one place, in the Mac app's voice.
enum Words {
    static func status(_ loop: LoopSummary) -> String {
        switch loop.state {
        case .inMeeting: "In a meeting now"
        case .building:
            if let p = loop.progress, p.total > 0 { "Building · \(Int(p.done)) of \(Int(p.total))" } else { "Claude is building" }
        case .planning: "Planning your next meeting"
        case .ready: loop.changes == 1 ? "1 change ready" : "\(loop.changes) changes ready"
        case .waiting: loop.openTasks == 1 ? "1 task waiting" : "\(loop.openTasks) tasks waiting"
        case .new: "No meeting yet"
        default: "Up to date"
        }
    }

    static func statusColor(_ loop: LoopSummary) -> Color {
        switch loop.state {
        case .ready: Theme.amber
        case .building, .planning, .inMeeting: Theme.pine
        default: Theme.ink3.opacity(0.45)
        }
    }

    /// The second line of a loop row: what's next for it.
    static func detail(_ loop: LoopSummary, now: Date) -> String? {
        if loop.state == .building, let current = loop.progress?.current, !current.isEmpty {
            return current
        }
        return loop.next.map { when($0, now: now) }
    }

    /// "Today 16:00", "Tomorrow 9:00", "Mon 7:30", "Thu 5 Nov 9:00": the time always shows.
    static func when(_ date: Date, now: Date) -> String {
        let cal = Calendar.current
        let time = date.formatted(.dateTime.hour().minute())
        if cal.isDate(date, inSameDayAs: now) { return "Today \(time)" }
        if let tomorrow = cal.date(byAdding: .day, value: 1, to: now), cal.isDate(date, inSameDayAs: tomorrow) { return "Tomorrow \(time)" }
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: date)).day ?? 99
        if days > 0, days < 7 { return "\(date.formatted(.dateTime.weekday(.abbreviated))) \(time)" }
        return date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated)) + " \(time)"
    }

    /// "just now", "4 min ago", "2 h ago", "yesterday", "3 days ago".
    static func ago(_ date: Date, now: Date) -> String {
        let s = max(0, now.timeIntervalSince(date))
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60)) min ago" }
        if s < 86_400 { return "\(Int(s / 3600)) h ago" }
        let days = Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: date), to: Calendar.current.startOfDay(for: now)).day ?? 0
        return days <= 1 ? "yesterday" : "\(days) days ago"
    }

    /// "9:40", "yesterday 21:10", "Tue 9:40", "27 Oct": when something last happened.
    static func since(_ date: Date, now: Date) -> String {
        let cal = Calendar.current
        let time = date.formatted(.dateTime.hour().minute())
        if cal.isDate(date, inSameDayAs: now) { return time }
        if let y = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(date, inSameDayAs: y) { return "yesterday \(time)" }
        if now.timeIntervalSince(date) < 6 * 86_400 { return "\(date.formatted(.dateTime.weekday(.abbreviated))) \(time)" }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    /// "Tue 27 Oct".
    static func day(_ date: Date) -> String {
        date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
    }

    static func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        n == 1 ? "1 \(one)" : "\(n) \(many ?? one + "s")"
    }

    /// What an outbox item is doing, honestly: "Sent" only once the Mac answered.
    /// `reach`: why the Mac isn't answering (ADR-074), so a queued note says which case it is.
    static func outbox(_ item: OutboxItem, online: Bool, reach: ReachAdvice? = nil) -> (text: String, symbol: String, color: Color) {
        switch item.state {
        case .queued:
            online ? ("Sending…", "arrow.up.circle", Theme.ink3)
                : (reach.map { "Waiting on this iPhone · \($0.headline)" } ?? "Queued until your Mac is back", "clock", Theme.ink2)
        case .waiting where item.relayed == true: ("Waiting for your Mac · it gets it when it wakes", "tray.and.arrow.down", Theme.ink2)
        case .waiting: ("Waiting for your Mac", "ellipsis.circle", Theme.ink3)
        case .sent: ("Sent · Claude has it", "checkmark.circle.fill", Theme.pine)
        case .rejected: ("Your Mac said no: \(item.message ?? "it couldn't take that")", "exclamationmark.circle", Theme.red)
        }
    }

    /// Before anything is said in a meeting (`callOpening`): Claude at work on its opening, as the
    /// Mac's "Claude is getting the meeting ready".
    static let opening = "Claude is opening the meeting"

    static func presence(_ p: Presence, caption: String, opening: Bool = false) -> String {
        if opening { return Self.opening + "\u{2026}" }
        return switch p {
        case .speaking: "Claude is speaking"
        case .thinking: "Claude is thinking"
        case .listening: "Claude is listening"
        case .idle: caption.isEmpty ? "Claude is getting ready" : ""
        }
    }

    /// "the new header, preorders and your logo": the Mac's section titles, read as a sentence.
    static func list(_ items: [String]) -> String {
        let words = items.map(\.lowercasedFirst)
        guard words.count > 1 else { return words.first ?? "" }
        return words.dropLast().joined(separator: ", ") + " and " + words.last!
    }

    /// The week strip's day letter.
    static func weekday(_ date: Date) -> String {
        date.formatted(.dateTime.weekday(.abbreviated))
    }
}
