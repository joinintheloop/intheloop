import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appLink,
  type Box,
  countTip,
  dayOf,
  dismissTip,
  guideDone,
  guideStart,
  markShown,
  muteFamily,
  noMoreTips,
  type PhoneFacts,
  pickTip,
  placeTip,
  readGuide,
  readTips,
  setTipsOn,
  showMeTip,
  TIPS,
  type TipId,
  type TipStore,
  tipsOn,
  writeTips,
} from '../src/app/shared/tips.js';
import { notePhoneFirst, readPhoneFirsts } from '../src/core/phone-firsts.js';

const facts = (f: Partial<PhoneFacts> = {}): PhoneFacts => ({
  available: true,
  paired: false,
  shared: false,
  phoneMet: false,
  ...f,
});
const empty = (): TipStore => ({ seen: {} });
const day1 = new Date(2026, 9, 31, 10);
const day2 = new Date(2026, 10, 1, 10);
const day3 = new Date(2026, 10, 2, 10);

/** A Storage-like map, for the read and write helpers. */
function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

describe('tips: which one a screen shows', () => {
  it('asks you to pair on Home until you have, then suggests the share sheet', () => {
    expect(pickTip('home', facts(), {}, empty(), day1)?.id).toBe('home-iphone');
    expect(pickTip('home', facts({ paired: true }), {}, empty(), day1)?.id).toBe(
      'home-share-sheet',
    );
    // Never something you've done: paired and already sharing, Home has nothing to say.
    expect(pickTip('home', facts({ paired: true, shared: true }), {}, empty(), day1)).toBeNull();
  });

  it('shows nothing in an app without a phone, or with tips off', () => {
    expect(pickTip('home', facts({ available: false }), {}, empty(), day1)).toBeNull();
    expect(pickTip('home', facts(), {}, { seen: {}, off: true }, day1)).toBeNull();
  });

  it('offers the phone at pre-join only when paired, unused for meetings, and meetable', () => {
    const ctx = { meetable: true };
    expect(pickTip('prejoin', facts(), ctx, empty(), day1)).toBeNull();
    expect(pickTip('prejoin', facts({ paired: true }), {}, empty(), day1)).toBeNull();
    expect(pickTip('prejoin', facts({ paired: true }), ctx, empty(), day1)?.id).toBe(
      'prejoin-on-phone',
    );
    expect(pickTip('prejoin', facts({ paired: true, phoneMet: true }), ctx, empty(), day1)).toBe(
      null,
    );
  });

  it('suggests saving from the phone only on a board filled from the Mac, until a share', () => {
    expect(pickTip('moodboard', facts(), {}, empty(), day1)).toBeNull();
    const macOnly = { boardFromMacOnly: true };
    expect(pickTip('moodboard', facts(), macOnly, empty(), day1)?.id).toBe('mood-save-from-phone');
    expect(pickTip('moodboard', facts({ shared: true }), macOnly, empty(), day1)).toBeNull();
  });

  it('suggests the phone after a meeting until one was taken there', () => {
    expect(pickTip('after', facts(), {}, empty(), day1)?.id).toBe('after-on-phone');
    expect(pickTip('after', facts({ phoneMet: true }), {}, empty(), day1)).toBeNull();
  });
});

describe('tips: caps and dismissal', () => {
  it('counts a show once a day, and stops after its cap', () => {
    const f = facts({ paired: true });
    let s = markShown(empty(), 'home-share-sheet', day1);
    s = markShown(s, 'home-share-sheet', day1);
    expect(s.seen['home-share-sheet']?.n).toBe(1);
    // Still there for the rest of the day it was shown…
    expect(pickTip('home', f, {}, s, day1)?.id).toBe('home-share-sheet');
    // …and gone the next (its cap is one day).
    expect(pickTip('home', f, {}, s, day2)).toBeNull();
  });

  it('lets a two-show tip come back once more', () => {
    let s = markShown(empty(), 'after-on-phone', day1);
    expect(pickTip('after', facts(), {}, s, day2)?.id).toBe('after-on-phone');
    s = markShown(s, 'after-on-phone', day2);
    expect(s.seen['after-on-phone']?.n).toBe(2);
    expect(pickTip('after', facts(), {}, s, day3)).toBeNull();
  });

  it('keeps the standing Home row until you pair or dismiss it', () => {
    let s = empty();
    for (const d of [day1, day2, day3]) {
      expect(pickTip('home', facts(), {}, s, d)?.id).toBe('home-iphone');
      s = markShown(s, 'home-iphone', d);
    }
    expect(pickTip('home', facts(), {}, dismissTip(s, 'home-iphone'), day3)).toBeNull();
  });

  it('shows at most one new tip a day across the app', () => {
    const f = facts({ paired: true });
    const s = markShown(empty(), 'home-share-sheet', day1);
    expect(s.firstShownDay).toBe(dayOf(day1));
    // The After tip is new, and Home's was new today: it waits until tomorrow.
    expect(pickTip('after', f, {}, s, day1)).toBeNull();
    expect(pickTip('after', f, {}, s, day2)?.id).toBe('after-on-phone');
  });

  it("doesn't let the standing row use up the day's new tip", () => {
    const s = markShown(empty(), 'home-iphone', day1);
    expect(s.firstShownDay).toBeUndefined();
    expect(pickTip('after', facts(), {}, s, day1)?.id).toBe('after-on-phone');
  });

  it('ends one tip with Got it, and every phone tip with "Don\'t show tips like this"', () => {
    const got = dismissTip(empty(), 'after-on-phone');
    expect(pickTip('after', facts(), {}, got, day1)).toBeNull();
    expect(pickTip('home', facts(), {}, got, day1)?.id).toBe('home-iphone');
    const muted = muteFamily(empty(), 'phone');
    expect(pickTip('home', facts(), {}, muted, day1)).toBeNull();
    expect(pickTip('after', facts(), {}, muted, day1)).toBeNull();
  });

  it('has one switch in Settings, which brings muted families back but not dismissed tips', () => {
    let s = muteFamily(dismissTip(empty(), 'after-on-phone'), 'phone');
    expect(tipsOn(s)).toBe(false);
    s = setTipsOn(s, true);
    expect(tipsOn(s)).toBe(true);
    expect(pickTip('home', facts(), {}, s, day1)?.id).toBe('home-iphone');
    expect(pickTip('after', facts(), {}, s, day1)).toBeNull();
    s = setTipsOn(s, false);
    expect(pickTip('home', facts(), {}, s, day1)).toBeNull();
  });

  it('reads back what it wrote, and survives a broken store', () => {
    const store = memory();
    const s = muteFamily(markShown(empty(), 'after-on-phone', day1), 'phone');
    writeTips(store, s);
    expect(readTips(store)).toEqual(s);
    store.setItem('inloop.tips', '{not json');
    expect(readTips(store)).toEqual({ seen: {} });
    store.setItem('inloop.tips', JSON.stringify({ off: 'yes', familiesOff: ['bogus', 'phone'] }));
    expect(readTips(store)).toEqual({ seen: {}, familiesOff: ['phone'] });
  });
});

describe('the "Get the app" link', () => {
  it('is missing until set, so nothing offers a dead link', () => {
    expect(appLink()).toBeNull();
    expect(appLink('')).toBeNull();
  });

  it('only takes https App Store or TestFlight links', () => {
    expect(appLink('https://apps.apple.com/app/in-the-loop/id123')).toEqual({
      href: 'https://apps.apple.com/app/in-the-loop/id123',
      where: 'App Store',
    });
    expect(appLink('https://testflight.apple.com/join/AbCdEf')?.where).toBe('TestFlight');
    expect(appLink('http://apps.apple.com/app/x/id1')).toBeNull();
    expect(appLink('https://example.com/app')).toBeNull();
    expect(appLink('https://apps.apple.com/')).toBeNull();
    expect(appLink('TODO')).toBeNull();
  });
});

describe('the iPhone guide', () => {
  it('ticks steps from what the app sees, and the two it can’t see by hand', () => {
    expect(guideDone(facts(), { ticked: [] })).toEqual({
      app: false,
      pair: false,
      sheet: false,
      try: false,
      meet: false,
    });
    expect(guideDone(facts({ paired: true }), { ticked: ['sheet'] })).toEqual({
      app: true,
      pair: true,
      sheet: true,
      try: false,
      meet: false,
    });
    // A share-sheet save means the app is there and in the share sheet.
    const shared = guideDone(facts({ paired: true, shared: true }), { ticked: [] });
    expect(shared.sheet && shared.try && shared.app).toBe(true);
    // Pairing can't be ticked by hand.
    expect(guideDone(facts(), { ticked: ['pair'] }).pair).toBe(false);
  });

  it('opens where asked, else where you left off, else on the first step to do', () => {
    expect(guideStart(facts(), { ticked: [] })).toBe('app');
    expect(guideStart(facts({ paired: true }), { ticked: [] })).toBe('sheet');
    expect(guideStart(facts({ paired: true }), { ticked: [], at: 'meet' })).toBe('meet');
    // Where you left off is done now: on to the next step to do.
    expect(guideStart(facts({ paired: true }), { ticked: [], at: 'pair' })).toBe('sheet');
    expect(guideStart(facts(), { ticked: [] }, 'try')).toBe('try');
  });

  it('reads its store defensively', () => {
    const store = memory();
    store.setItem('inloop.phoneGuide', JSON.stringify({ at: 'nope', ticked: ['app', 7] }));
    expect(readGuide(store)).toEqual({ ticked: ['app'] });
  });
});

describe('phone firsts (the service side)', () => {
  const homes: string[] = [];
  const home = () => {
    const h = mkdtempSync(join(tmpdir(), 'inloop-firsts-'));
    homes.push(h);
    return h;
  };
  afterEach(() => {
    for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
  });

  it('notes each first once', () => {
    const h = home();
    expect(readPhoneFirsts(h)).toEqual({});
    expect(notePhoneFirst('share', h, day1)).toBe(true);
    expect(notePhoneFirst('share', h, day2)).toBe(false);
    expect(notePhoneFirst('meeting', h, day2)).toBe(true);
    expect(readPhoneFirsts(h)).toEqual({
      share: day1.toISOString(),
      meeting: day2.toISOString(),
    });
  });

  it('counts saves filed before it existed', () => {
    const h = home();
    mkdirSync(join(h, 'moodboard'), { recursive: true });
    writeFileSync(
      join(h, 'moodboard', 'filed.json'),
      JSON.stringify({
        v: 1,
        filed: [
          {
            id: 'a',
            board: null,
            boardTitle: 'x',
            by: 'claude',
            reason: 'r',
            at: '2026-10-02T10:00:00.000Z',
            kind: 'image',
            from: 'share',
          },
          {
            id: 'b',
            board: null,
            boardTitle: 'x',
            by: 'claude',
            reason: 'r',
            at: '2026-10-01T10:00:00.000Z',
            kind: 'link',
            from: 'mac',
          },
        ],
      }),
    );
    expect(readPhoneFirsts(h)).toEqual({ share: '2026-10-02T10:00:00.000Z' });
    // A share already seen isn't new, but the next note keeps it, since the log rotates (Codex).
    expect(notePhoneFirst('share', h, day1)).toBe(false);
    rmSync(join(h, 'moodboard', 'filed.json'));
    expect(readPhoneFirsts(h)).toEqual({ share: '2026-10-02T10:00:00.000Z' });
    expect(notePhoneFirst('share', h, day2)).toBe(false);
    expect(notePhoneFirst('meeting', h, day2)).toBe(true);
    expect(readPhoneFirsts(h)).toEqual({
      share: '2026-10-02T10:00:00.000Z',
      meeting: day2.toISOString(),
    });
  });
});

describe('tips as Claude telling you (ADR-092)', () => {
  it('words every tip as Claude, in one short line, with a place to point at', () => {
    const ids = new Set<string>();
    for (const t of TIPS) {
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
      for (const line of [t.line, t.paired].filter(Boolean) as string[]) {
        expect(line.length).toBeLessThanOrEqual(110);
        expect(line).toMatch(/\b(I|I’m|I’ll|me|my|we)\b/);
      }
      expect(t.anchor).toMatch(/^[a-z-]+$/);
    }
  });

  it('keeps meetings to tips about their controls, when you seem stuck', () => {
    for (const t of TIPS.filter((x) => x.screen === 'meeting')) expect(t.trigger).toBe('stuck');
    const stuck = { muted: true, fired: ['meeting-muted-talk'] as TipId[] };
    expect(pickTip('meeting', null, { muted: true }, empty(), day1)).toBeNull();
    expect(pickTip('meeting', null, stuck, empty(), day1)?.id).toBe('meeting-muted-talk');
    // Unmuted, there's nothing to say.
    expect(pickTip('meeting', null, { ...stuck, muted: false }, empty(), day1)).toBeNull();
  });

  it('waits for its moment: the long way round, or a pause', () => {
    expect(pickTip('work', null, { hasWork: true }, empty(), day1)).toBeNull();
    expect(pickTip('work', null, { hasWork: true, fired: ['work-find'] }, empty(), day1)?.id).toBe(
      'work-find',
    );
    expect(
      pickTip('work', null, { hasWork: true, fired: ['work-search'] }, empty(), day1)?.id,
    ).toBe('work-search');
  });

  it('answers what you just did even after the day’s new tip, without using it up', () => {
    const s = markShown(empty(), 'loop-picture', day1);
    expect(pickTip('loop', null, { loopBoard: true }, s, day1)).toBeNull();
    expect(pickTip('work', null, { fired: ['work-find'] }, s, day1)?.id).toBe('work-find');
    expect(markShown(empty(), 'work-find', day1).firstShownDay).toBeUndefined();
  });

  it('shows app tips without a phone, and phone tips only with one', () => {
    expect(pickTip('loop', null, { picture: true }, empty(), day1)?.id).toBe('loop-picture');
    expect(pickTip('after', null, {}, empty(), day1)).toBeNull();
  });

  it('ends a tip on Show me, unless being stuck can come back', () => {
    const shown = markShown(empty(), 'loop-picture', day1);
    expect(showMeTip(shown, 'loop-picture').seen['loop-picture']?.done).toBe(true);
    const stuck = { muted: true, fired: ['meeting-muted-talk'] as TipId[] };
    let s = showMeTip(markShown(empty(), 'meeting-muted-talk', day1), 'meeting-muted-talk');
    expect(s.seen['meeting-muted-talk']?.done).toBeUndefined();
    expect(pickTip('meeting', null, stuck, s, day2)?.id).toBe('meeting-muted-talk');
    s = markShown(markShown(s, 'meeting-muted-talk', day2), 'meeting-muted-talk', day3);
    expect(pickTip('meeting', null, stuck, s, new Date(2026, 10, 3, 10))).toBeNull();
    // Got it ends even that one.
    const got = dismissTip(empty(), 'meeting-muted-talk');
    expect(pickTip('meeting', null, stuck, got, day1)).toBeNull();
  });

  it('turns every tip off with No more tips, the same as Settings', () => {
    const s = noMoreTips(empty(), 'loop-picture');
    expect(tipsOn(s)).toBe(false);
    expect(pickTip('loop', null, { picture: true }, s, day1)).toBeNull();
    expect(s.stats?.['loop-picture']?.noMore).toBe(1);
    expect(tipsOn(setTipsOn(s, true))).toBe(true);
  });

  it('counts shown once a day, and each answer, and keeps the counts', () => {
    let s = markShown(empty(), 'loop-picture', day1);
    s = markShown(s, 'loop-picture', day1);
    s = markShown(s, 'loop-picture', day2);
    s = countTip(s, 'loop-picture', 'dismissed');
    s = showMeTip(s, 'work-find');
    expect(s.stats?.['loop-picture']).toEqual({ shown: 2, dismissed: 1, showMe: 0, noMore: 0 });
    expect(s.stats?.['work-find']?.showMe).toBe(1);
    const store = memory();
    writeTips(store, s);
    expect(readTips(store)).toEqual(s);
    store.setItem('inloop.tips', JSON.stringify({ seen: {}, stats: { x: { shown: -3 }, y: 5 } }));
    expect(readTips(store).stats).toEqual({ x: { shown: 0, dismissed: 0, showMe: 0, noMore: 0 } });
  });
});

describe('where Claude stands', () => {
  const view = { w: 1180, h: 760 };
  const bubble = { w: 300, h: 90 };
  const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it('never covers what it points at, and stays in the window', () => {
    const anchors: Box[] = [
      { x: 20, y: 680, w: 220, h: 34 }, // a sidebar row near the bottom
      { x: 560, y: 690, w: 44, h: 44 }, // the mic, at the foot
      { x: 1100, y: 20, w: 60, h: 28 }, // a button in the top corner
      { x: 500, y: 300, w: 160, h: 40 }, // the middle
    ];
    for (const a of anchors) {
      const p = placeTip(a, bubble, view);
      expect(overlaps({ x: p.x, y: p.y, ...bubble }, a)).toBe(false);
      expect(p.x).toBeGreaterThanOrEqual(16);
      expect(p.y).toBeGreaterThanOrEqual(16);
      expect(p.x + bubble.w).toBeLessThanOrEqual(view.w - 16);
      expect(p.y + bubble.h).toBeLessThanOrEqual(view.h - 16);
    }
  });

  it('takes the side asked for when it fits, and points its tail at the middle', () => {
    const row = { x: 20, y: 400, w: 220, h: 34 };
    const p = placeTip(row, bubble, view, ['right', 'above']);
    expect(p.side).toBe('right');
    expect(p.y + p.tail).toBeCloseTo(row.y + row.h / 2);
    const mic = { x: 560, y: 690, w: 44, h: 44 };
    const q = placeTip(mic, bubble, view, ['below', 'above']);
    expect(q.side).toBe('above');
    expect(q.x + q.tail).toBeCloseTo(mic.x + mic.w / 2);
  });
});
