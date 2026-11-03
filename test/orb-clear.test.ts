import { describe, expect, it } from 'vitest';
import {
  clearSpot,
  logoF,
  loopPath,
  loopRestF,
  orbitFrames,
  overlaps,
  perim,
  rewindOrbit,
} from '../src/app/shared/orb-motion.js';

const stage = { x: 0, y: 0, w: 1200, h: 700 };

describe('the orb keeps clear of words and of your tiles (#38 polish)', () => {
  it('stays where it stopped when nothing is under it', () => {
    expect(clearSpot({ x: 600, y: 300 }, 22, [{ x: 0, y: 0, w: 100, h: 100 }], stage)).toEqual({
      x: 600,
      y: 300,
    });
  });

  it('caught on a heading, it settles just off the words, on your side', () => {
    // The heading's line of text, and the orb stopped on its right end.
    const heading = { x: 100, y: 100, w: 500, h: 48 };
    const p = clearSpot({ x: 580, y: 124 }, 22, [heading], stage, { x: 1100, y: 650 });
    expect(overlaps(p, 22, heading)).toBe(false);
    // One short step, into the margin on your side (the right), not up and over the words.
    expect(Math.hypot(p.x - 580, p.y - 124)).toBeLessThan(60);
    expect(p.x).toBeGreaterThan(600);
    expect(p.y).toBeGreaterThanOrEqual(124);
  });

  it('in a paragraph, it goes to the nearest edge of the block, not between its lines', () => {
    const lines = [0, 1, 2, 3].map((i) => ({ x: 100, y: 200 + i * 30, w: 600, h: 24 }));
    const p = clearSpot({ x: 400, y: 245 }, 20, lines, stage, { x: 1100, y: 245 });
    expect(lines.some((b) => overlaps(p, 20, b))).toBe(false);
    // Just above the block (the nearest clear edge), rather than across the whole paragraph.
    expect(p.y).toBeLessThanOrEqual(180);
    expect(Math.hypot(p.x - 400, p.y - 245)).toBeLessThan(90);
    // Near the right edge, the right margin wins.
    const q = clearSpot({ x: 690, y: 245 }, 20, lines, stage, { x: 1100, y: 245 });
    expect(q.x).toBeGreaterThanOrEqual(720);
  });

  it('never ends up under your self-view or off the stage', () => {
    const tile = { x: 1000, y: 20, w: 180, h: 120 };
    const p = clearSpot({ x: 1190, y: 10 }, 30, [tile], stage);
    expect(overlaps(p, 30, tile)).toBe(false);
    expect(p.x).toBeLessThanOrEqual(1170);
    expect(p.y).toBeGreaterThanOrEqual(30);
  });

  it('gives up gracefully when everything nearby is covered', () => {
    const wall = { x: 0, y: 0, w: 1200, h: 700 };
    expect(clearSpot({ x: 600, y: 300 }, 20, [wall], stage)).toEqual({ x: 600, y: 300 });
  });
});

describe('the dot rests where it can be seen', () => {
  // The "after" side of a before/after, inset into the stage, and your self-view top right.
  const after = { x: 612, y: 12, w: 576, h: 676, r: 10 };
  const tile = { x: 1000, y: 10, w: 190, h: 130 };

  it('rests at the logo spot when that is clear', () => {
    expect(loopRestF(after, [])).toBe(logoF(after.w, after.h, after.r));
    expect(loopRestF(after, [{ x: 0, y: 600, w: 300, h: 100 }])).toBe(
      logoF(after.w, after.h, after.r),
    );
  });

  it('moves round the loop, out from under your self-view, to the nearest clear point', () => {
    const f = loopRestF(after, [tile], 10);
    const [x, y] = perim(after.x, after.y, after.w, after.h, after.r, f);
    expect(overlaps({ x, y }, 10, tile)).toBe(false);
    // Just past the tile's edge: down the right side (the shorter way round).
    expect(x).toBeCloseTo(after.x + after.w, 0);
    expect(y).toBeGreaterThan(tile.y + tile.h);
    expect(y).toBeLessThan(tile.y + tile.h + 30);
  });

  it('draws the loop out of the dot, and laps and rewinds from it', () => {
    const f = loopRestF(after, [tile], 10);
    const start = perim(after.x, after.y, after.w, after.h, after.r, f);
    const p = loopPath(after.x, after.y, after.w, after.h, after.r, f);
    expect(p.length).toBeCloseTo(loopPath(after.x, after.y, after.w, after.h, after.r).length);
    const m = p.d.match(/^M([\d.]+) ([\d.]+)/)!;
    expect(Number(m[1])).toBeCloseTo(start[0], 1);
    expect(Number(m[2])).toBeCloseTo(start[1], 1);
    // It closes where it began, and goes all the way round (four corner arcs).
    expect(
      p.d.endsWith(`${Math.round(start[0] * 100) / 100} ${Math.round(start[1] * 100) / 100}`),
    ).toBe(true);
    expect(p.d.match(/A/g)!.length).toBeGreaterThanOrEqual(4);
    expect(orbitFrames(after.x, after.y, after.w, after.h, after.r, 8, f)[0]).toEqual(start);
    expect(rewindOrbit(after.x, after.y, after.w, after.h, after.r, 8, f)[0]).toEqual(start);
    // Without a start, it's the logo spot as before.
    expect(loopPath(0, 0, 200, 100, 20, logoF(200, 100, 20))).toEqual(loopPath(0, 0, 200, 100, 20));
  });
});
