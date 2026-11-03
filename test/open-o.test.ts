import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { breakLength, clockPoint, OPEN_O, openODash, openOGeom } from '../src/app/shared/open-o.js';

/**
 * The Open O (ADR-060) is drawn in four places from one construction: the Python generator
 * (brand/tools/openo.py, which writes the icons, the brand files and the website's CSS), the
 * apps' TypeScript (shared/open-o.ts) and the iPhone's Swift (OpenOMark.swift). These keep them
 * the same shape, and keep the dot out of the ring.
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const nums = (s: string) => s.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];

describe('the Open O', () => {
  it('matches the generated mark', () => {
    const svg = read('brand/open-o/mark.svg');
    const [, d] = svg.match(/<path d="([^"]+)"/) ?? [];
    const [x0, y0, rc, , , , , x1, y1] = nums(d ?? '');
    const g = openOGeom(84);
    expect(rc).toBeCloseTo(g.rc, 1);
    const [ex0, ey0] = clockPoint(OPEN_O.theta + g.half, g.rc, 50, 50);
    const [ex1, ey1] = clockPoint(OPEN_O.theta - g.half, g.rc, 50, 50);
    expect(x0).toBeCloseTo(ex0, 1);
    expect(y0).toBeCloseTo(ey0, 1);
    expect(x1).toBeCloseTo(ex1, 1);
    expect(y1).toBeCloseTo(ey1, 1);
    const dot = svg.match(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/);
    const [dx, dy] = clockPoint(OPEN_O.theta, g.rc, 50, 50);
    expect(Number(dot?.[1])).toBeCloseTo(dx, 1);
    expect(Number(dot?.[2])).toBeCloseTo(dy, 1);
    expect(Number(dot?.[3])).toBeCloseTo(g.rd, 1);
  });

  it("matches the website's open and closed loops", () => {
    const css = read('web/open-o.css');
    const open = openODash(openOGeom(84));
    const shut = openODash(openOGeom(84, OPEN_O.clearClosed));
    const base = css.match(/\.oo-arc \{[^}]*stroke-dasharray: ([\d.]+) ([\d.]+);/);
    const closed = css.match(
      /\.oo-closed \.oo-arc \{\s*stroke-dasharray: ([\d.]+) [\d.]+;\s*transform: rotate\((-?[\d.]+)deg\)/,
    );
    expect(Number(base?.[1])).toBeCloseTo(open.dash, 0);
    expect(Number(base?.[2])).toBeCloseTo(open.circ, 0);
    expect(Number(closed?.[1])).toBeCloseTo(shut.dash, 0);
    expect(Number(closed?.[2])).toBeCloseTo(shut.rotate, 0);
  });

  it("matches the iPhone's numbers", () => {
    const swift = read('ios/Sources/Shared/OpenOMark.swift');
    const value = (name: string) =>
      Number(swift.match(new RegExp(`static let ${name} = ([\\d.]+)`))?.[1]);
    expect(value('theta')).toBe(OPEN_O.theta);
    expect(value('stroke')).toBe(OPEN_O.stroke);
    expect(value('dot')).toBe(OPEN_O.dot);
    expect(value('clear')).toBe(OPEN_O.clear);
    expect(value('clearSmall')).toBe(OPEN_O.clearSmall);
    expect(value('clearClosed')).toBe(OPEN_O.clearClosed);
  });

  it('never lets the dot touch the ring, open or closed', () => {
    for (const clear of [OPEN_O.clear, OPEN_O.clearSmall, OPEN_O.clearClosed]) {
      for (const D of [16, 32, 84, 628]) {
        const g = openOGeom(D, clear);
        const [dx, dy] = clockPoint(OPEN_O.theta, g.rc, 0, 0);
        const [ex, ey] = clockPoint(OPEN_O.theta + g.half, g.rc, 0, 0);
        const gap = Math.hypot(ex - dx, ey - dy) - g.rd - g.sw / 2;
        expect(gap).toBeCloseTo(clear * g.sw, 6);
        expect(gap).toBeGreaterThan(0);
      }
    }
    // The orb's loop round the work: the break is the dot, two round caps and the clear space.
    expect(breakLength(6, 3, 3.5 / 3)).toBeCloseTo(2 * (6 + 1.5 + 3.5), 6);
  });

  it('keeps the break at half past one, wide enough not to read as a power symbol', () => {
    expect(OPEN_O.theta).toBe(45);
    expect(2 * openOGeom(84).half).toBeGreaterThan(80);
  });
});
