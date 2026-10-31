/**
 * The week calendar's arithmetic, kept free of React and the DOM so it can be tested: local
 * days and weeks, side-by-side columns for meetings that overlap, and where the week opens.
 */

export const DAY_MS = 86_400_000;

export function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** `d` moved by whole calendar days, keeping local midnight across daylight saving changes. */
export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function startOfWeek(d: Date): Date {
  const x = startOfDay(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x;
}

export interface Span {
  /** Milliseconds. */
  start: number;
  end: number;
}

export interface Placed {
  /** The column this event starts in, from 0. */
  col: number;
  /** How many columns its cluster is split into. */
  cols: number;
  /** How many columns it covers: more than one when the columns to its right are free. */
  span: number;
  /** Which cluster of overlapping events it belongs to, numbered in time order. */
  cluster: number;
}

/**
 * Lays out events that overlap side by side, the way Google Calendar and Fantastical do. Events
 * that overlap, directly or through each other, form a cluster; the cluster is split into as many
 * columns as it needs at its busiest moment, each event takes the first column that's free when it
 * starts, and then widens to the right across columns that stay free for its whole length.
 *
 * `minMs` is the shortest an event is drawn. Two meetings ten minutes apart don't overlap in time,
 * but each card is drawn taller than ten minutes, so on screen they would.
 *
 * Returns the events in their original order, each with its placement.
 */
export function layoutOverlaps<T extends Span>(items: T[], minMs = 0): (T & Placed)[] {
  type Slot = { i: number; s: number; e: number; col: number };
  const order = items
    .map((it, i) => ({ i, s: it.start, e: Math.max(it.end, it.start + minMs) }))
    .sort((a, b) => a.s - b.s || b.e - a.e || a.i - b.i);
  const out: (T & Placed)[] = new Array(items.length);
  let cluster: Slot[] = [];
  let colEnds: number[] = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;
  let clusterNo = 0;
  const flush = () => {
    const cols = colEnds.length;
    for (const c of cluster) {
      let span = 1;
      while (
        c.col + span < cols &&
        !cluster.some((o) => o.col === c.col + span && o.s < c.e && c.s < o.e)
      ) {
        span++;
      }
      out[c.i] = { ...items[c.i]!, col: c.col, cols, span, cluster: clusterNo };
    }
    clusterNo++;
    cluster = [];
    colEnds = [];
    clusterEnd = Number.NEGATIVE_INFINITY;
  };
  for (const o of order) {
    if (cluster.length && o.s >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= o.s);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(o.e);
    } else {
      colEnds[col] = o.e;
    }
    cluster.push({ ...o, col });
    clusterEnd = Math.max(clusterEnd, o.e);
  }
  flush();
  return out;
}

const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

/**
 * The minute of the day the week opens at, so the useful part is in view instead of empty early
 * hours. In the current week: the next meeting and now together when both fit in the
 * `visibleMinutes` on screen; otherwise an hour before now, unless nothing happens around that
 * time of day, and then the next meeting. In another week: half an hour before
 * its earliest meeting. With nothing to show: 8 AM.
 */
export function openingMinute(
  weekStart: Date,
  events: { start: string; kind: string }[],
  now: number,
  visibleMinutes = 10 * 60,
): number {
  const from = weekStart.getTime();
  const to = addDays(weekStart, 7).getTime();
  const meetings = events
    .filter((e) => e.kind !== 'build')
    .map((e) => new Date(e.start))
    .filter((d) => d.getTime() >= from && d.getTime() < to)
    .sort((x, y) => x.getTime() - y.getTime());
  if (now >= from && now < to) {
    const byNow = Math.max(0, minuteOfDay(new Date(now)) - 60);
    const next = meetings.find((d) => d.getTime() >= now);
    if (!next) return byNow;
    const before = Math.max(0, minuteOfDay(next) - 30);
    const lo = Math.min(byNow, before);
    const hi = Math.max(byNow + 120, before + 90);
    if (hi - lo <= visibleMinutes) return lo;
    // They don't both fit: stay on now if anything this week happens around this time of day,
    // otherwise go to the next meeting rather than open on empty rows.
    const nearNow = events.some((e) => {
      const d = new Date(e.start);
      const m = minuteOfDay(d);
      return d.getTime() >= from && d.getTime() < to && m >= byNow && m < byNow + visibleMinutes;
    });
    return nearNow ? byNow : before;
  }
  if (!meetings.length) return 8 * 60;
  return Math.max(0, Math.min(...meetings.map(minuteOfDay)) - 30);
}

/**
 * Where a card goes in a column `total` pixels tall: never shorter than `minH`, and moved up
 * rather than cut off when it starts too close to midnight to fit.
 */
export function placeCard(y: number, h: number, minH: number, total: number) {
  const height = Math.min(Math.max(h, minH), total);
  return { top: Math.max(0, Math.min(y, total - height)), height };
}

/** The narrowest a meeting card may be drawn and still be read. */
export const CARD_MIN_WIDTH = 70;
/** The gaps between and beside side-by-side cards, in pixels. */
const CARD_GAPS = 6;

/** Several overlapping meetings drawn as one card, because side by side they'd be slivers. */
export interface Combined<T> {
  combined: true;
  /** Earliest first. */
  members: T[];
  start: number;
  end: number;
}

/**
 * The cards to draw in a day `dayWidth` pixels wide: each cluster stays side by side if its
 * narrowest card would still be `minWidth` wide, and otherwise becomes one combined card
 * ("3 meetings · 9:04 PM"). An unmeasured day (width 0) keeps everything side by side.
 */
export function fitToWidth<T extends Span & Placed>(
  placed: T[],
  dayWidth: number,
  minWidth = CARD_MIN_WIDTH,
): (T | Combined<T>)[] {
  const byCluster = new Map<number, T[]>();
  for (const p of placed) byCluster.set(p.cluster, [...(byCluster.get(p.cluster) ?? []), p]);
  const out: (T | Combined<T>)[] = [];
  for (const members of byCluster.values()) {
    const cols = members[0]!.cols;
    if (members.length < 2 || !dayWidth || dayWidth / cols - CARD_GAPS >= minWidth) {
      out.push(...members);
      continue;
    }
    const sorted = [...members].sort((a, b) => a.start - b.start || a.end - b.end);
    out.push({
      combined: true,
      members: sorted,
      start: sorted[0]!.start,
      end: Math.max(...sorted.map((m) => m.end)),
    });
  }
  return out;
}

export const isCombined = <T>(x: T | Combined<T>): x is Combined<T> =>
  (x as Combined<T>).combined === true;
