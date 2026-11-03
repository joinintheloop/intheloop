/**
 * The one way the window writes dates and times (C2). Relative within a week ("Today at 10:00
 * AM", "Tomorrow at 10:00 AM", "Saturday at 10:00 AM"), a short date after that ("Sat, Oct 31 at
 * 10:00 AM"), and the year only when it isn't this year. The locale decides the order and the
 * clock; spaces inside a date are non-breaking, so a heading wraps at "at", never mid-date.
 */

const DAY = 86_400_000;
const NBSP = ' ';

export interface WhenOptions {
  /** "Now", for tests; defaults to the current time. */
  now?: Date;
  /** A BCP 47 locale, for tests; defaults to the system's. */
  locale?: string;
  /** Inside a sentence ("Booked for tomorrow at…"): relative words in lower case. */
  midSentence?: boolean;
}

const toDate = (d: Date | string | number) => (d instanceof Date ? d : new Date(d));

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** Whole calendar days from `now` to `d` (negative in the past), safe across daylight saving. */
export function dayOffset(d: Date, now: Date): number {
  return Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / DAY);
}

const keepTogether = (s: string) => s.replace(/ /g, NBSP);

/** "10:00 AM" (or "10:00" where the locale uses a 24-hour clock). */
export function formatTime(d: Date | string | number, locale?: string): string {
  return toDate(d).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** "Sat, Oct 31", with the year when it isn't this year's. */
export function formatDay(d: Date | string | number, opts: WhenOptions = {}): string {
  const date = toDate(d);
  const now = opts.now ?? new Date();
  return keepTogether(
    date.toLocaleDateString(opts.locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
    }),
  );
}

/** A meeting's time, said the way a person would. */
export function formatWhen(d: Date | string | number, opts: WhenOptions = {}): string {
  const date = toDate(d);
  if (Number.isNaN(date.getTime())) return '';
  const now = opts.now ?? new Date();
  const days = dayOffset(date, now);
  const time = keepTogether(formatTime(date, opts.locale));
  const word = (w: string) => (opts.midSentence ? w.toLowerCase() : w);
  if (days === 0) return `${word('Today')} at ${time}`;
  if (days === 1) return `${word('Tomorrow')} at ${time}`;
  if (days === -1) return `${word('Yesterday')} at ${time}`;
  // Later this week: the weekday alone is clear. Weekday names stay capitalised mid-sentence.
  if (days > 1 && days < 7)
    return `${date.toLocaleDateString(opts.locale, { weekday: 'long' })} at ${time}`;
  return `${formatDay(date, opts)} at ${time}`;
}

/** A span of days, "Oct 26 – Nov 1", for a week's heading. */
export function formatRange(
  from: Date | string | number,
  to: Date | string | number,
  locale?: string,
): string {
  const a = toDate(from);
  const b = toDate(to);
  const f = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(a.getFullYear() !== b.getFullYear() && { year: 'numeric' }),
  });
  return f.formatRange(a, b);
}

/**
 * A meeting's whole span, for a screen reader (Codex 37): "Saturday, October 31, 10:00 – 10:25 AM".
 * The calendar's columns say the day to the eye; this says it to VoiceOver.
 */
export function formatSpan(
  from: Date | string | number,
  to: Date | string | number,
  locale?: string,
): string {
  const a = toDate(from);
  const b = toDate(to);
  if (Number.isNaN(a.getTime())) return '';
  const f = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return Number.isNaN(b.getTime()) || b <= a ? f.format(a) : f.formatRange(a, b);
}
