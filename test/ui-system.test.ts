import { describe, expect, it } from 'vitest';
import { friendlyError, stripWrapper, UNKNOWN_LINE } from '../src/app/shared/errors.js';
import { type MenuState, menuKey, placeMenu, typeahead } from '../src/app/shared/menu.js';
import {
  dayOffset,
  formatDay,
  formatRange,
  formatTime,
  formatWhen,
} from '../src/app/shared/when.js';

const NBSP = ' ';
// ICU puts narrow and thin spaces before "AM" and around a range's dash.
const plain = (s: string) => s.replace(/[   ]/g, ' ');

describe('formatWhen (C2)', () => {
  // Thursday 29 October 2026, mid-afternoon.
  const now = new Date(2026, 9, 29, 15, 0);
  const at = (d: number, h = 10, m = 0, month = 9, y = 2026) => new Date(y, month, d, h, m);
  const opts = { now, locale: 'en-US' };

  it('says today, tomorrow and yesterday', () => {
    expect(plain(formatWhen(at(29), opts))).toBe('Today at 10:00 AM');
    expect(plain(formatWhen(at(30), opts))).toBe('Tomorrow at 10:00 AM');
    expect(plain(formatWhen(at(28, 14, 30), opts))).toBe('Yesterday at 2:30 PM');
  });

  it('lower-cases the relative words inside a sentence, never a weekday', () => {
    expect(plain(formatWhen(at(30), { ...opts, midSentence: true }))).toBe('tomorrow at 10:00 AM');
    expect(plain(formatWhen(at(31), { ...opts, midSentence: true }))).toBe('Saturday at 10:00 AM');
  });

  it('names the weekday later this week, then a short date', () => {
    expect(plain(formatWhen(at(31), opts))).toBe('Saturday at 10:00 AM');
    expect(plain(formatWhen(at(4, 10, 0, 10), opts))).toBe('Wednesday at 10:00 AM');
    expect(plain(formatWhen(at(5, 10, 0, 10), opts))).toBe('Thu, Nov 5 at 10:00 AM');
    // Past dates beyond yesterday read as dates, not "last Monday".
    expect(plain(formatWhen(at(26), opts))).toBe('Mon, Oct 26 at 10:00 AM');
  });

  it('adds the year only when it differs', () => {
    expect(plain(formatWhen(new Date(2027, 0, 12, 9, 5), opts))).toBe(
      'Tue, Jan 12, 2027 at 9:05 AM',
    );
    expect(plain(formatDay(at(5, 10, 0, 10), opts))).toBe('Thu, Nov 5');
  });

  it('keeps a date together with non-breaking spaces', () => {
    const s = formatWhen(at(5, 10, 0, 10), opts);
    expect(s).toContain(`Nov${NBSP}5`);
    // The only ordinary spaces are around "at", where a heading may wrap.
    expect(s.split(' ').length).toBe(3);
  });

  it('follows the locale', () => {
    expect(plain(formatWhen(at(5, 14, 0, 10), { now, locale: 'en-GB' }))).toBe(
      'Thu 5 Nov at 14:00',
    );
    expect(plain(formatTime(at(29, 9, 5), 'en-US'))).toBe('9:05 AM');
  });

  it('counts calendar days, not 24-hour spans', () => {
    expect(dayOffset(new Date(2026, 9, 30, 0, 5), new Date(2026, 9, 29, 23, 55))).toBe(1);
    expect(dayOffset(new Date(2026, 9, 29, 0, 5), new Date(2026, 9, 29, 23, 55))).toBe(0);
  });

  it('is empty for a date it cannot read', () => {
    expect(formatWhen('not a date', opts)).toBe('');
  });

  it('writes a week as a range', () => {
    expect(plain(formatRange(at(26), at(1, 0, 0, 10), 'en-US'))).toBe('Oct 26 – Nov 1');
    expect(plain(formatRange(new Date(2026, 11, 28), new Date(2027, 0, 3), 'en-US'))).toBe(
      'Dec 28, 2026 – Jan 3, 2027',
    );
  });
});

describe('friendlyError (C1)', () => {
  it('drops the Electron wrapper', () => {
    expect(stripWrapper("Error invoking remote method 'x:y': Error: That memory is gone.")).toBe(
      'That memory is gone.',
    );
  });

  it('keeps a message already written for a person', () => {
    const e = new Error("Error invoking remote method 'brain:change': Error: That memory is gone.");
    expect(friendlyError(e)).toEqual({ kind: 'said', line: 'That memory is gone.', details: '' });
    expect(friendlyError('About me is limited to 20,000 characters.').line).toBe(
      'About me is limited to 20,000 characters.',
    );
  });

  it('turns each kind of failure into one plain line, keeping the raw text for Details', () => {
    const cases: [string, string][] = [
      ['connect ECONNREFUSED 127.0.0.1:443', 'offline'],
      ['fetch failed', 'offline'],
      ['401 {"type":"error","error":{"type":"authentication_error"}}', 'sign-in'],
      ['invalid x-api-key', 'sign-in'],
      ['429 rate_limit_error: Number of request tokens has exceeded your limit', 'limit'],
      ['Claude Code didn’t answer in time.', 'timeout'],
      ['spawn claude ETIMEDOUT', 'timeout'],
      ["EACCES: permission denied, open '/Users/x/InTheLoop/brain/about-me.md'", 'permission'],
      ["ENOENT: no such file or directory, open '/x/y'", 'missing'],
    ];
    for (const [raw, kind] of cases) {
      const f = friendlyError(new Error(raw));
      expect(f.kind, raw).toBe(kind);
      expect(f.line).not.toContain('Error');
      expect(f.line).toMatch(/^[A-Z].*\.$/);
      expect(f.details).toBe(raw);
    }
  });

  it('never passes code through as the line', () => {
    for (const raw of [
      "Cannot read properties of undefined (reading 'name')",
      'unknown method projects:frob',
      'TypeError: x is not a function\n    at foo (file.js:1:2)',
      'Speech recognition is not set up. Run `inloop doctor --install`.',
    ]) {
      const f = friendlyError(new Error(raw));
      expect(f.line, raw).toBe(UNKNOWN_LINE);
      expect(f.details).not.toBe('');
    }
    expect(friendlyError(new Error('lowercase thing'), 'Couldn’t save.').line).toBe(
      'Couldn’t save.',
    );
  });

  it('reads strings, errors and error-like objects, and survives anything else', () => {
    expect(friendlyError({ message: 'fetch failed' }).kind).toBe('offline');
    expect(friendlyError(undefined)).toEqual({ kind: 'unknown', line: UNKNOWN_LINE, details: '' });
    expect(friendlyError(42).line).toBe(UNKNOWN_LINE);
  });
});

describe('menuKey (N1)', () => {
  const labels = ['MacBook Pro Microphone', 'AirPods Pro', 'Studio Display', 'Mac mini Mic'];
  const closed: MenuState = { open: false, active: -1 };
  const open = (active: number): MenuState => ({ open: true, active });
  const key = (s: MenuState, k: string, selected = 1, typed = '') =>
    menuKey(s, k, { labels, selected, typed });

  it('opens on the chosen item with the arrows, Enter or Space', () => {
    for (const k of ['ArrowDown', 'ArrowUp', 'Enter', ' ']) {
      const r = key(closed, k);
      expect(r.state).toEqual(open(1));
      expect(r.handled).toBe(true);
    }
  });

  it('opens at the top (or the bottom with ↑) when nothing is chosen', () => {
    expect(key(closed, 'ArrowDown', -1).state).toEqual(open(0));
    expect(key(closed, 'ArrowUp', -1).state).toEqual(open(3));
  });

  it('leaves other keys alone while closed, and never opens empty', () => {
    expect(key(closed, 'a').handled).toBe(false);
    expect(key(closed, 'Tab').handled).toBe(false);
    expect(menuKey(closed, 'Enter', { labels: [], selected: -1 }).state.open).toBe(false);
  });

  it('moves without wrapping, and jumps with Home and End', () => {
    expect(key(open(1), 'ArrowDown').state.active).toBe(2);
    expect(key(open(3), 'ArrowDown').state.active).toBe(3);
    expect(key(open(0), 'ArrowUp').state.active).toBe(0);
    expect(key(open(2), 'Home').state.active).toBe(0);
    expect(key(open(0), 'End').state.active).toBe(3);
  });

  it('chooses with Enter or Space, and closes with Esc', () => {
    expect(key(open(2), 'Enter')).toMatchObject({
      state: { open: false, active: 2 },
      effect: 'choose',
    });
    expect(key(open(2), ' ').effect).toBe('choose');
    expect(key(open(2), 'Escape')).toMatchObject({ state: closed, effect: 'close', handled: true });
  });

  it('closes on Tab but lets focus move on', () => {
    expect(key(open(2), 'Tab')).toMatchObject({ state: closed, effect: 'blur', handled: false });
  });

  it('finds an item by typing its name', () => {
    expect(key(open(0), 's').state.active).toBe(2);
    const r = key(open(0), 'a');
    expect(r.state.active).toBe(1);
    expect(r.typed).toBe('a');
    // "Mac m": a space mid-name is part of the name, not a choice.
    const m = key(open(1), 'm');
    expect(m.state.active).toBe(3);
    const ma = key(m.state, 'a', 1, m.typed);
    expect(ma.state.active).toBe(3);
    const space = key(ma.state, ' ', 1, ma.typed);
    expect(space.effect).toBe('none');
    expect(key(space.state, 'm', 1, space.typed).state.active).toBe(3);
  });

  it('cycles through items with the same first letter when it is typed again', () => {
    const first = key(open(3), 'm');
    expect(first.state.active).toBe(0);
    expect(key(first.state, 'm', 1, first.typed).state.active).toBe(3);
  });

  it('stays put when nothing matches', () => {
    expect(key(open(2), 'z').state.active).toBe(2);
    expect(typeahead(labels, 0, '')).toBe(-1);
  });
});

describe('placeMenu (N1)', () => {
  const win = { top: 0, bottom: 900 };

  it('opens below when it fits', () => {
    expect(placeMenu({ top: 100, bottom: 134 }, 220, win)).toEqual({ up: false, maxHeight: 754 });
  });

  it('flips above inside a clipping sheet body when there is more room there', () => {
    // A sheet body from 190 to 560; the button sits near its bottom.
    const body = { top: 190, bottom: 560 };
    expect(placeMenu({ top: 437, bottom: 471 }, 220, body)).toEqual({ up: true, maxHeight: 235 });
  });

  it('stays below and scrolls when below still has more room than above', () => {
    expect(placeMenu({ top: 220, bottom: 254 }, 400, { top: 190, bottom: 560 })).toEqual({
      up: false,
      maxHeight: 294,
    });
  });
});
