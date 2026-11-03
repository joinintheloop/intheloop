import { describe, expect, it } from 'vitest';
import { pairedDelta } from '../src/core/evals/lab/stats.js';
import type { LabRun } from '../src/core/evals/lab/types.js';

const run = (scores: Record<string, number[]>): LabRun =>
  ({
    meetings: Object.entries(scores).flatMap(([scenario, xs]) =>
      xs.map((overall, i) => ({ scenario, rep: i + 1, judgement: { overall } })),
    ),
  }) as unknown as LabRun;

describe('pairedDelta (ADR-099)', () => {
  it('compares each scenario with itself, averaging its repeats', () => {
    const d = pairedDelta(run({ a: [4, 6], b: [2], c: [8] }), run({ a: [6, 6], b: [3], c: [8] }));
    // a: 6 - 5 = 1, b: 1, c: 0
    expect(d.n).toBe(3);
    expect(d.mean).toBeCloseTo(2 / 3);
    expect(d.se).toBeCloseTo(Math.sqrt(1 / 3) / Math.sqrt(3));
  });

  it('leaves out scenarios only one side ran, and has no error bar below two', () => {
    const d = pairedDelta(run({ a: [5], b: [5] }), run({ a: [7] }));
    expect(d).toEqual({ mean: 0, se: Number.POSITIVE_INFINITY, n: 1 });
  });
});
