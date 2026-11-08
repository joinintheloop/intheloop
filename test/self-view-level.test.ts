import { describe, expect, it } from 'vitest';
import { smoothLevel } from '../src/app/shared/self-level.js';

const run = (from: number, levels: number[], dt = 16) =>
  levels.reduce((cur, l) => smoothLevel(cur, l, dt), from);

describe('the self-view level', () => {
  it('ignores room noise', () => {
    expect(run(0, Array(60).fill(0.04))).toBe(0);
  });

  it('opens quickly and settles slowly', () => {
    const opened = run(0, Array(6).fill(1)); // ~100 ms of talking
    expect(opened).toBeGreaterThan(0.75);
    const after = run(1, Array(6).fill(0)); // ~100 ms of quiet
    expect(after).toBeGreaterThan(0.6);
    expect(run(1, Array(120).fill(0))).toBe(0); // gone within 2 s
  });

  it('does not jump when the level flickers to 0 for one frame', () => {
    const before = run(0, Array(30).fill(0.8));
    const after = smoothLevel(before, 0, 16);
    expect(before - after).toBeLessThan(0.1);
  });
});
