import { describe, expect, it } from 'vitest';
import {
  CORNER_KEY,
  DEFAULT_LAYOUT,
  migrateLayout,
  readLayout,
  SELF_VIEW_KEY,
  saveLayout,
  sideOf,
  snapCorner,
  TILE_SIDE_KEY,
  VIEW_KEY,
} from '../src/app/shared/layout.js';

const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
};

describe('meeting layout memory', () => {
  it('starts with your tile shown, in the bottom right corner', () => {
    expect(readLayout(memory())).toEqual(DEFAULT_LAYOUT);
    expect(DEFAULT_LAYOUT).toEqual({ selfView: true, corner: 'bottom-right' });
  });

  it('remembers a choice across meetings', () => {
    const store = memory();
    saveLayout(store, { selfView: false, corner: 'top-left' });
    expect(store.m.get(SELF_VIEW_KEY)).toBe('hidden');
    expect(store.m.get(CORNER_KEY)).toBe('top-left');
    expect(readLayout(store)).toEqual({ selfView: false, corner: 'top-left' });
  });

  it('keeps the side chosen before corners, along the top', () => {
    expect(readLayout(memory({ [TILE_SIDE_KEY]: 'left' })).corner).toBe('top-left');
    expect(readLayout(memory({ [TILE_SIDE_KEY]: 'right' })).corner).toBe('top-right');
    // A corner chosen since wins.
    expect(
      readLayout(memory({ [TILE_SIDE_KEY]: 'left', [CORNER_KEY]: 'bottom-right' })).corner,
    ).toBe('bottom-right');
  });

  it('treats unknown values as the default rather than a broken layout', () => {
    const store = memory({
      [SELF_VIEW_KEY]: 'yes',
      [CORNER_KEY]: 'middle',
      [TILE_SIDE_KEY]: 'top',
    });
    expect(readLayout(store)).toEqual(DEFAULT_LAYOUT);
  });

  it('moves a remembered People big to work big (the view was removed)', () => {
    const store = memory({ [VIEW_KEY]: 'people' });
    migrateLayout(store);
    expect(store.m.get(VIEW_KEY)).toBe('work');
    const untouched = memory();
    migrateLayout(untouched);
    expect(untouched.m.has(VIEW_KEY)).toBe(false);
  });

  it('survives storage that throws (a locked-down WebView)', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readLayout(broken)).toEqual(DEFAULT_LAYOUT);
    expect(() => saveLayout(broken, DEFAULT_LAYOUT)).not.toThrow();
    expect(() => migrateLayout(broken)).not.toThrow();
  });
});

describe('moving the tiles to a corner', () => {
  const stage = { left: 100, top: 50, width: 800, height: 600 };

  it('snaps to the corner nearest where the drag ends', () => {
    expect(snapCorner('bottom-right', { startX: 850, startY: 600, x: 300, y: 100 }, stage)).toBe(
      'top-left',
    );
    expect(snapCorner('top-left', { startX: 150, startY: 100, x: 700, y: 500 }, stage)).toBe(
      'bottom-right',
    );
    expect(snapCorner('bottom-right', { startX: 850, startY: 600, x: 820, y: 120 }, stage)).toBe(
      'top-right',
    );
  });

  it('treats a tiny drag as a click, not a move', () => {
    expect(snapCorner('top-right', { startX: 850, startY: 100, x: 846, y: 103 }, stage)).toBe(
      'top-right',
    );
  });

  it('ignores a stage with no size', () => {
    const none = { left: 0, top: 0, width: 0, height: 0 };
    expect(snapCorner('top-left', { startX: 0, startY: 0, x: 900, y: 900 }, none)).toBe('top-left');
  });

  it('knows which side a corner is on', () => {
    expect(sideOf('top-left')).toBe('left');
    expect(sideOf('bottom-right')).toBe('right');
  });
});
