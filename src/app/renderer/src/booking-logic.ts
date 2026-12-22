/**
 * Picking a new time for a meeting (ADR-145), without React, so it's tested on its own: the times
 * offered, and the day and time fields to and from a moment. Everything is on the person's clock.
 */

const pad = (n: number) => String(n).padStart(2, '0');

/** A moment as the two fields hold it: "2026-10-31" and "10:00". */
export function toFields(d: Date): { day: string; time: string } {
  return {
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** The moment the fields say, or nothing while one is empty or isn't a date. */
export function fromFields(day: string, time: string): Date | undefined {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = /^(\d{2}):(\d{2})/.exec(time);
  if (!d || !t) return undefined;
  const at = new Date(+d[1]!, +d[2]! - 1, +d[3]!, +t[1]!, +t[2]!);
  // Feb 30 rolls over to March: that isn't the day they picked.
  return toFields(at).day === day ? at : undefined;
}

/** What's wrong with a time, in words, or nothing. The service checks the same. */
export function timeProblem(at: Date | undefined, now = new Date()): string {
  if (!at) return 'Pick a day and a time.';
  if (at.getTime() <= now.getTime()) return 'That time has passed. Pick a later one.';
  if (at.getTime() - now.getTime() > 366 * 86_400_000) return 'Pick a time within a year from now.';
  return '';
}

/**
 * Times worth one click: later today when there's day left, then the meeting's own hour tomorrow,
 * the day after and a week out. The time it already has isn't offered again.
 */
export function suggestTimes(booked: Date, now = new Date()): Date[] {
  const at = (days: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(booked.getHours(), booked.getMinutes(), 0, 0);
    return d;
  };
  const later = new Date(now);
  // The next whole hour that leaves at least an hour to get ready.
  later.setHours(later.getHours() + 2, 0, 0, 0);
  const today = later.getDate() === now.getDate() && later.getHours() <= 20 ? [later] : [];
  return [...today, at(1), at(2), at(7)].filter((d) => d.getTime() !== booked.getTime());
}
