import InLoopKit
import SwiftUI

/// Seven days at a glance, with the time of day visible (Fantastical's DayTicker): each day is a
/// column from morning to night; meetings are solid marks, Claude's build stretches are pale
/// ones. Tap a day to read it below.
struct WeekStrip: View {
    let entries: [CalendarEntry]
    let now: Date
    @State private var selected: Int?

    /// Morning to night, widened when something this week starts earlier or ends later, so a
    /// 5 am build isn't drawn as if it were at 6.
    private var firstHour: Double {
        let starts = weekEntries.compactMap(\.startDate).map(hourOfDay)
        return min(6, floor(starts.min() ?? 6))
    }

    private var lastHour: Double {
        let ends = weekEntries.compactMap(\.endDate).map(hourOfDay).filter { $0 > 0.01 }
        return max(23, ceil(ends.max() ?? 23))
    }

    private var weekEntries: [CalendarEntry] { days.flatMap(onDay) }

    private func hourOfDay(_ d: Date) -> Double {
        d.timeIntervalSince(Calendar.current.startOfDay(for: d)) / 3600
    }
    private let trackHeight: CGFloat = 76

    private var days: [Date] {
        let start = Calendar.current.startOfDay(for: now)
        return (0..<7).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: start) }
    }

    var body: some View {
        let pick = selected ?? defaultDay
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .bottom, spacing: 0) {
                hours
                ForEach(Array(days.enumerated()), id: \.offset) { i, day in
                    Button { withAnimation(.easeOut(duration: 0.15)) { selected = i } } label: {
                        column(day, index: i, selected: i == pick)
                    }
                    .buttonStyle(.plain)
                    .frame(maxWidth: .infinity)
                    .accessibilityLabel(label(day))
                    .accessibilityAddTraits(i == pick ? .isSelected : [])
                }
            }
            .padding(.vertical, 12)
            .padding(.horizontal, 6)
            .background(Theme.card, in: .rect(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line))

            dayList(days[pick])
        }
    }

    /// Faint times down the side, so a mark's height reads as a time of day.
    private var hours: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .topTrailing) {
                ForEach([9.0, 12.0, 18.0], id: \.self) { h in
                    Text(h == 12 ? "noon" : h < 12 ? "\(Int(h))am" : "\(Int(h) - 12)pm")
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(Theme.ink3.opacity(0.8))
                        .offset(y: CGFloat((h - firstHour) / (lastHour - firstHour)) * trackHeight - 6)
                }
            }
            .frame(width: 30, height: trackHeight, alignment: .topTrailing)
        }
        .accessibilityHidden(true)
    }

    private var defaultDay: Int {
        days.firstIndex { day in onDay(day).contains { !$0.isBuild && ($0.endDate ?? .distantPast) > now } } ?? 0
    }

    private func onDay(_ day: Date) -> [CalendarEntry] {
        entries.filter { e in e.startDate.map { Calendar.current.isDate($0, inSameDayAs: day) } ?? false }
            .sorted { ($0.startDate ?? .distantPast) < ($1.startDate ?? .distantPast) }
    }

    private func column(_ day: Date, index: Int, selected: Bool) -> some View {
        let isToday = index == 0
        return VStack(spacing: 6) {
            Text(day.formatted(.dateTime.weekday(.abbreviated)))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(isToday ? Theme.pine : Theme.ink3)
            Text(day.formatted(.dateTime.day()))
                .font(.subheadline.weight(selected ? .bold : .regular).monospacedDigit())
                .foregroundStyle(selected ? Theme.onPine : Theme.ink)
                .frame(width: 30, height: 30)
                .background(selected ? Theme.pine : .clear, in: .circle)
            track(day, isToday: isToday)
        }
        .contentShape(.rect)
    }

    private func track(_ day: Date, isToday: Bool) -> some View {
        let items = onDay(day)
        return ZStack(alignment: .top) {
            Capsule().fill(Theme.line.opacity(0.7)).frame(width: 2)
            ForEach(Array(items.enumerated()), id: \.offset) { _, e in
                if let s = e.startDate, let end = e.endDate {
                    let y0 = position(s, on: day), y1 = max(position(end, on: day), y0 + 8)
                    RoundedRectangle(cornerRadius: e.isBuild ? 2 : 3, style: .continuous)
                        .fill(e.isBuild ? Theme.pineSoft : (e.kind == "held" ? Theme.ink3.opacity(0.5) : Theme.pine))
                        .frame(width: e.isBuild ? 8 : 16, height: y1 - y0)
                        .offset(y: y0)
                }
            }
            if isToday {
                let y = position(now, on: day)
                Circle().fill(Theme.amber).frame(width: 6, height: 6).offset(y: y - 3)
            }
        }
        .frame(width: 20, height: trackHeight, alignment: .top)
    }

    private func position(_ date: Date, on day: Date) -> CGFloat {
        let hours = date.timeIntervalSince(Calendar.current.startOfDay(for: day)) / 3600
        let f = (min(max(hours, firstHour), lastHour) - firstHour) / (lastHour - firstHour)
        return CGFloat(f) * trackHeight
    }

    private func label(_ day: Date) -> String {
        let items = onDay(day)
        let name = day.formatted(.dateTime.weekday(.wide).day().month(.wide))
        if items.isEmpty { return "\(name), nothing booked" }
        return "\(name), " + items.map { describe($0) }.joined(separator: "; ")
    }

    private func describe(_ e: CalendarEntry) -> String {
        let t = e.startDate?.formatted(.dateTime.hour().minute()) ?? ""
        return e.isBuild ? "Claude builds \(e.title) at \(t)" : "\(e.title) meeting at \(t)"
    }

    @ViewBuilder private func dayList(_ day: Date) -> some View {
        let items = onDay(day)
        VStack(alignment: .leading, spacing: 8) {
            if items.isEmpty {
                Text("Nothing on \(day.formatted(.dateTime.weekday(.wide))).").font(.footnote).foregroundStyle(Theme.ink3)
            }
            ForEach(Array(items.enumerated()), id: \.offset) { _, e in
                HStack(spacing: 10) {
                    RoundedRectangle(cornerRadius: 2).fill(e.isBuild ? Theme.pineSoft : Theme.pine).frame(width: e.isBuild ? 6 : 10, height: 10)
                        .frame(width: 10)
                    Text(e.startDate?.formatted(.dateTime.hour().minute()) ?? "")
                        .font(.footnote.monospacedDigit()).foregroundStyle(Theme.ink2)
                        .frame(minWidth: 64, alignment: .leading)
                    Text(e.isBuild ? "Claude builds · \(e.title)" : e.title)
                        .font(.footnote.weight(e.isBuild ? .regular : .semibold))
                        .foregroundStyle(e.isBuild ? Theme.ink3 : Theme.ink)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.horizontal, 4)
    }
}
