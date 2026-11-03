import { describe, expect, it } from 'vitest';
import { toLook } from '../src/app/renderer/src/look.js';
import { nextLabel } from '../src/app/shared/nav.js';
import {
  CMD_CLICKS_TO_RETIRE,
  countCmdClick,
  escAction,
  HINT_CMD_KEY,
  hintsFor,
  isSitePage,
  markFirstPoint,
  pinLabel,
  readHints,
} from '../src/app/shared/pointer.js';
import { describeAnchor, parseAnchor } from '../src/core/meeting/anchor.js';
import { RING_BOX_JS } from '../src/core/preview/ring.js';

type Box = { x: number; y: number; w: number; h: number; r: number; dot: { x: number; y: number } };
// The geometry that ships in the page, evaluated as is.
const ringBox = new Function(`${RING_BOX_JS}; return ringBox;`)() as (
  rect: { x: number; y: number; w: number; h: number },
  radius: number,
  stroke: number,
  min: number,
) => Box;

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}

describe('the ring (shared with the orb presenter)', () => {
  it('straddles the element border: half the stroke outside, half inside', () => {
    const b = ringBox({ x: 100, y: 50, w: 200, h: 40 }, 8, 4, 24);
    expect(b).toMatchObject({ x: 98, y: 48, w: 204, h: 44, r: 10 });
  });
  it('follows the corner radius, capped at a pill', () => {
    expect(ringBox({ x: 0, y: 0, w: 200, h: 40 }, 999, 2, 24).r).toBe(21);
    expect(ringBox({ x: 0, y: 0, w: 200, h: 40 }, 0, 2, 24).r).toBe(1);
  });
  it('inflates tiny elements so a ring round an icon is still a ring', () => {
    const b = ringBox({ x: 10, y: 10, w: 8, h: 8 }, 0, 2, 24);
    expect(b.w).toBe(26);
    expect(b.h).toBe(26);
    // Centred on the element.
    expect(b.x + b.w / 2).toBe(14);
  });
  it('puts the dot on the loop at the upper right', () => {
    // Square corners: the corner itself.
    expect(ringBox({ x: 0, y: 0, w: 100, h: 50 }, 0, 3, 24).dot).toEqual({ x: 100, y: 0 });
    // A circle: on the circle at 45°.
    const d = ringBox({ x: 0, y: 0, w: 100, h: 100 }, 50, 3, 24).dot;
    expect(Math.hypot(d.x - 50, d.y - 50)).toBeCloseTo(50, 5);
    expect(d.x).toBeGreaterThan(50);
    expect(d.y).toBeLessThan(50);
  });
});

describe('the ⌘-click hint', () => {
  it('shows the first-point hint once, then only the ⌘ hint, until three ⌘-clicks', () => {
    const store = memory();
    const page = 'index.html';
    expect(hintsFor({ page, ...readHints(store) })).toEqual({ first: true, cmd: true });
    markFirstPoint(store);
    expect(hintsFor({ page, ...readHints(store) })).toEqual({ first: false, cmd: true });
    for (let i = 1; i < CMD_CLICKS_TO_RETIRE; i++) {
      expect(countCmdClick(store)).toBe(i);
      expect(hintsFor({ page, ...readHints(store) }).cmd).toBe(true);
    }
    expect(countCmdClick(store)).toBe(CMD_CLICKS_TO_RETIRE);
    expect(hintsFor({ page, ...readHints(store) })).toEqual({ first: false, cmd: false });
    // It stays retired (and the count doesn't run away).
    countCmdClick(store);
    expect(store.m.get(HINT_CMD_KEY)).toBe(String(CMD_CLICKS_TO_RETIRE));
  });
  it('never shows on decks, documents or sheets', () => {
    for (const page of ['party.slides.md#3', 'plan.md', 'budget.csv'])
      expect(hintsFor({ page, firstDone: false, cmdClicks: 0 })).toEqual({
        first: false,
        cmd: false,
      });
    expect(isSitePage('menu/index.html')).toBe(true);
    expect(isSitePage('')).toBe(true);
  });
  it('treats storage that throws as "no hints" rather than nagging forever', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(hintsFor({ page: 'index.html', ...readHints(broken) })).toEqual({
      first: false,
      cmd: false,
    });
    expect(() => countCmdClick(broken)).not.toThrow();
  });
  it('ignores a garbage count', () => {
    expect(readHints(memory({ [HINT_CMD_KEY]: 'lots' })).cmdClicks).toBe(0);
  });
});

describe('Esc, the pin chip and choices', () => {
  it('stops Claude first; with Claude idle it clears your ring', () => {
    expect(escAction('speaking', true)).toBe('stop');
    expect(escAction('thinking', false)).toBe('stop');
    expect(escAction('listening', true)).toBe('clear');
    expect(escAction('listening', false)).toBeNull();
  });
  it('labels the pin briefly', () => {
    expect(pinLabel('Order for pickup')).toBe('Pointing at “Order for pickup”');
    expect(pinLabel('  ')).toBe('Pointing at this part');
    expect(pinLabel('x'.repeat(80))).toHaveLength('Pointing at “”'.length + 48);
  });
  it('makes a choice on the page a chip that rides with your next turn', () => {
    expect(pinLabel('Keep the emblem', true)).toBe('You chose “Keep the emblem”');
    const a = parseAnchor(
      JSON.stringify({
        page: 'index.html',
        selector: 'button.opt',
        text: 'Keep it',
        pinned: true,
        chose: true,
      }),
    );
    expect(describeAnchor(a!)).toMatch(/^chose "Keep it"/);
  });
  it('says "Decide later" on next while a choice is up', () => {
    const seg = { kind: 'segment' as const, id: 'next', title: 'Next steps' };
    expect(nextLabel(seg, true)).toBe('Decide later');
    expect(nextLabel(seg)).toBe('Next: Next steps');
    expect(nextLabel({ kind: 'slide', go: 'next' }, true)).toBe('Next slide');
  });
});

describe('a point on a canvas carries the spot', () => {
  it('keeps a valid spot and drops a bad one', () => {
    expect(toLook({ page: 'index.html', selector: 'canvas', at: { x: 0.25, y: 0.5 } })?.at).toEqual(
      { x: 0.25, y: 0.5 },
    );
    expect(toLook({ page: 'index.html', selector: 'canvas', at: { x: 2, y: 0.5 } })?.at).toBe(
      undefined,
    );
  });
  it('tells the host where on the element', () => {
    const a = parseAnchor(
      JSON.stringify({
        page: 'index.html',
        selector: 'canvas',
        pinned: true,
        at: { x: 0.4, y: 0.62 },
      }),
    );
    expect(a?.at).toEqual({ x: 0.4, y: 0.62 });
    expect(describeAnchor(a!)).toContain('at 40% across, 62% down that element');
    expect(parseAnchor(JSON.stringify({ page: 'index.html', at: 'x' }))?.at).toBe(undefined);
  });
});
