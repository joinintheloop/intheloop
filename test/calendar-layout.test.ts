import { describe, expect, it } from 'vitest';
import {
  fitToWidth,
  isCombined,
  layoutOverlaps,
  openingMinute,
  placeCard,
  startOfWeek,
  visibleHours,
} from '../src/app/renderer/src/calendar-layout.js';

const MIN = 60_000;
/** An event from `a` to `b` minutes past some midnight. */
const ev = (id: string, a: number, b: number) => ({ id, start: a * MIN, end: b * MIN });
const place = (r: ReturnType<typeof layoutOverlaps<ReturnType<typeof ev>>>) =>
  Object.fromEntries(r.map((p) => [p.id, [p.col, p.cols, p.span]]));

describe('layoutOverlaps', () => {
  it('gives an event on its own the full width', () => {
    expect(place(layoutOverlaps([ev('a', 600, 625)]))).toEqual({ a: [0, 1, 1] });
  });

  it('puts two meetings at the same time side by side', () => {
    // The owner's Wednesday: test-site and test-event both at 9 PM.
    const r = layoutOverlaps([ev('site', 1260, 1285), ev('event', 1260, 1285)]);
    expect(place(r)).toEqual({ site: [0, 2, 1], event: [1, 2, 1] });
  });

  it('treats short meetings close together as overlapping, because their cards are', () => {
    // 9:04 and 9:17, 5 minutes each: apart in time, but a card is drawn ~47 minutes tall.
    const items = [ev('a', 1264, 1269), ev('b', 1277, 1282)];
    expect(place(layoutOverlaps(items))).toEqual({ a: [0, 1, 1], b: [0, 1, 1] });
    expect(place(layoutOverlaps(items, 47 * MIN))).toEqual({ a: [0, 2, 1], b: [1, 2, 1] });
  });

  it('reuses a column once it is free, and keeps separate clusters separate', () => {
    const r = layoutOverlaps([
      ev('long', 540, 720), // 9:00–12:00
      ev('early', 540, 600), // 9:00–10:00
      ev('late', 630, 690), // 10:30–11:30, fits under "early"
      ev('lunch', 780, 840), // 13:00, alone
    ]);
    expect(place(r)).toEqual({
      long: [0, 2, 1],
      early: [1, 2, 1],
      late: [1, 2, 1],
      lunch: [0, 1, 1],
    });
  });

  it('widens an event into columns that stay free for its whole length', () => {
    // d, a and b all start at 0, so the cluster needs three columns; c follows b in its column.
    const r = layoutOverlaps([
      ev('a', 0, 60),
      ev('b', 0, 30),
      ev('c', 30, 60),
      ev('d', 0, 120),
      ev('e', 60, 120),
    ]);
    const p = place(r);
    // d is longest from 0, so it takes column 0; a column 1; b column 2; c reuses column 2.
    expect(p.d).toEqual([0, 3, 1]);
    expect(p.a).toEqual([1, 3, 1]);
    expect(p.b).toEqual([2, 3, 1]);
    expect(p.c).toEqual([2, 3, 1]);
    // e starts when a, b and c have ended, so it widens across columns 1 and 2.
    expect(p.e).toEqual([1, 3, 2]);
  });

  it('returns events in the order they came in', () => {
    const r = layoutOverlaps([ev('z', 700, 760), ev('y', 600, 660)]);
    expect(r.map((x) => x.id)).toEqual(['z', 'y']);
  });
});

describe('fitToWidth', () => {
  // The owner's Wednesday: two at 9:04 and one at 9:17, cards drawn ~47 minutes tall.
  const busy = () =>
    layoutOverlaps(
      [
        ev('site', 1264, 1269),
        ev('event', 1264, 1269),
        ev('late', 1277, 1282),
        ev('alone', 600, 625),
      ],
      47 * MIN,
    );

  it('keeps meetings side by side while every card is at least 70px wide', () => {
    // 3 columns in a 240px day: 80px each, less the gaps, is 74px.
    const r = fitToWidth(busy(), 240);
    expect(r.some(isCombined)).toBe(false);
    expect(r).toHaveLength(4);
  });

  it('combines a cluster that would make a card narrower than 70px into one card', () => {
    // A 103px day (the 1180-wide window): three across would be 28px each.
    const r = fitToWidth(busy(), 103);
    const combined = r.filter(isCombined);
    expect(combined).toHaveLength(1);
    expect(combined[0]!.members.map((m) => m.id)).toEqual(['site', 'event', 'late']);
    expect(combined[0]!.start).toBe(1264 * MIN);
    expect(combined[0]!.end).toBe(1282 * MIN);
    // The meeting on its own is untouched.
    expect(r.filter((x) => !isCombined(x)).map((x) => (x as { id: string }).id)).toEqual(['alone']);
  });

  it('keeps two side by side when they fit, and combines them when they do not', () => {
    const two = layoutOverlaps([ev('a', 600, 625), ev('b', 600, 625)]);
    // 160px day: 80px each less the gaps is 74px, so they stay. 140px: 64px, so they combine.
    expect(fitToWidth(two, 160).some(isCombined)).toBe(false);
    expect(fitToWidth(two, 140).filter(isCombined)).toHaveLength(1);
  });

  it('leaves an unmeasured day alone', () => {
    expect(fitToWidth(busy(), 0).some(isCombined)).toBe(false);
  });
});

describe('placeCard', () => {
  const DAY = 24 * 48;
  it('keeps a short card readable', () => {
    expect(placeCard(480, 4, 38, DAY)).toEqual({ top: 480, height: 38 });
  });
  it('moves a card up rather than cut it off at midnight', () => {
    // 23:45, 15 minutes: drawn 38px tall, so it starts early enough to end at the bottom.
    expect(placeCard(23.75 * 48, 12, 38, DAY)).toEqual({ top: DAY - 38, height: 38 });
  });
  it('never draws taller than the day', () => {
    expect(placeCard(0, DAY * 2, 38, DAY)).toEqual({ top: 0, height: DAY });
  });
});

describe('openingMinute', () => {
  const monday = startOfWeek(new Date(2026, 9, 28)); // Mon 26 Oct 2026
  const at = (day: number, h: number, m = 0) => new Date(2026, 9, 26 + day, h, m).toISOString();

  it('opens an hour before now in the current week', () => {
    const now = new Date(2026, 9, 28, 21, 30).getTime();
    expect(openingMinute(monday, [], now)).toBe(20 * 60 + 30);
  });

  it('shows the next meeting and now together when both fit', () => {
    // 5 PM now, next meeting tomorrow at 10: open at 9:30, and 5 PM is still on screen.
    const now = new Date(2026, 9, 29, 17, 0).getTime();
    const events = [
      { start: at(1, 9, 0), kind: 'held' }, // earlier today: not the next one
      { start: at(4, 10, 0), kind: 'meeting' },
      { start: at(5, 14, 30), kind: 'meeting' },
    ];
    expect(openingMinute(monday, events, now, 10 * 60)).toBe(9 * 60 + 30);
    // On a short window they don't both fit. Nothing happens around 5 PM, so the next meeting wins.
    expect(openingMinute(monday, events, now, 5 * 60)).toBe(9 * 60 + 30);
    // With something on around now, now wins.
    const busy = [...events, { start: at(2, 18, 0), kind: 'build' }];
    expect(openingMinute(monday, busy, now, 5 * 60)).toBe(16 * 60);
  });

  it('keeps the now label whole when now lands at the bottom of the view (B16)', () => {
    // Home at 1440×900 shows about 8 hours. 5:40 PM, next meeting tomorrow at 10: the view
    // opens on the meeting (9:30 to 5:30), which put 5:40 just under the edge, its label cut.
    const events = [{ start: at(4, 10, 0), kind: 'meeting' }];
    const late = new Date(2026, 9, 29, 17, 40).getTime();
    const top = openingMinute(monday, events, late, 8 * 60);
    // Lower by as much as it can go with the meeting's start still on screen: 10:00 to 6 PM.
    expect(top).toBe(10 * 60);
    // With a little more room, now sits half an hour above the bottom edge.
    expect(openingMinute(monday, events, late, 8.5 * 60)).toBe(17 * 60 + 40 + 30 - 8.5 * 60);
    // Well inside the view, or far below it: unchanged.
    expect(openingMinute(monday, events, new Date(2026, 9, 29, 16, 0).getTime(), 8 * 60)).toBe(
      9 * 60 + 30,
    );
    expect(openingMinute(monday, events, new Date(2026, 9, 29, 21, 0).getTime(), 8 * 60)).toBe(
      9 * 60 + 30,
    );
  });

  it('opens just before the earliest meeting in another week, ignoring builds', () => {
    const now = new Date(2026, 10, 10, 9).getTime();
    const events = [
      { start: at(2, 19, 17), kind: 'meeting' },
      { start: at(4, 14, 0), kind: 'held' },
      { start: at(1, 3, 0), kind: 'build' },
    ];
    expect(openingMinute(monday, events, now)).toBe(13 * 60 + 30);
  });

  it('opens on 8 AM for an empty week', () => {
    expect(openingMinute(monday, [], new Date(2026, 11, 1).getTime())).toBe(8 * 60);
  });
});

describe('visibleHours', () => {
  const monday = startOfWeek(new Date(2026, 9, 28)); // Mon 26 Oct 2026
  const at = (day: number, h: number, m = 0) => new Date(2026, 9, 26 + day, h, m).toISOString();
  const later = new Date(2026, 11, 1).getTime(); // a now outside the week

  it('shows a working day for an empty week', () => {
    expect(visibleHours(monday, [], later)).toEqual({ from: 8, to: 18 });
  });

  it('covers the meetings and builds with an hour either side', () => {
    const events = [
      { start: at(1, 9, 30), end: at(1, 10, 0) },
      { start: at(3, 14, 0), end: at(3, 16, 20) },
    ];
    expect(visibleHours(monday, events, later)).toEqual({ from: 8, to: 18 });
  });

  it('grows a short span to the minimum, around its middle', () => {
    const events = [{ start: at(2, 12, 0), end: at(2, 12, 30) }];
    // 11 to 14 with the margins, grown to six hours.
    const r = visibleHours(monday, events, later);
    expect(r.to - r.from).toBe(6);
    expect(r.from).toBeLessThanOrEqual(11);
    expect(r.to).toBeGreaterThanOrEqual(14);
  });

  it('includes now in the current week', () => {
    const now = new Date(2026, 9, 28, 21, 30).getTime();
    const events = [{ start: at(1, 9, 0), end: at(1, 9, 30) }];
    expect(visibleHours(monday, events, now)).toEqual({ from: 8, to: 23 });
  });

  it('shows the whole day for a build that runs past midnight', () => {
    const events = [{ start: at(2, 23, 0), end: at(3, 1, 0) }];
    expect(visibleHours(monday, events, later)).toEqual({ from: 0, to: 24 });
  });

  it('ignores other weeks', () => {
    const events = [{ start: at(9, 3, 0), end: at(9, 4, 0) }];
    expect(visibleHours(monday, events, later)).toEqual({ from: 8, to: 18 });
  });
});
