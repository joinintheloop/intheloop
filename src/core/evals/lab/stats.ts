import type { LabRun } from './types.js';

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Per scenario, the candidate's mean overall minus the incumbent's, averaged over scenarios,
 * with its standard error (ADR-099). Scenarios differ far more from each other than hosts do,
 * so comparing each scenario with itself is what makes a small gain visible.
 */
export function pairedDelta(a: LabRun, b: LabRun): { mean: number; se: number; n: number } {
  const by = (r: LabRun) => {
    const m = new Map<string, number[]>();
    for (const x of r.meetings)
      if (x.judgement) m.set(x.scenario, [...(m.get(x.scenario) ?? []), x.judgement.overall]);
    return m;
  };
  const A = by(a);
  const B = by(b);
  const ds = [...A.keys()].filter((k) => B.has(k)).map((k) => mean(B.get(k)!) - mean(A.get(k)!));
  if (ds.length < 2) return { mean: 0, se: Number.POSITIVE_INFINITY, n: ds.length };
  const m = mean(ds);
  const sd = Math.sqrt(ds.reduce((acc, x) => acc + (x - m) ** 2, 0) / (ds.length - 1));
  return { mean: m, se: sd / Math.sqrt(ds.length), n: ds.length };
}
