import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCase } from '../src/core/evals/case.js';
import { reasonCoverage, totalCost } from '../src/core/evals/runner.js';
import {
  CASES_DIR,
  compare,
  listCases,
  type SuiteResult,
  summarize,
} from '../src/core/evals/suite.js';
import { parseTranscript } from '../src/core/meeting/channels.js';
import type { TraceEvent } from '../src/core/trace/events.js';

const ev = (
  run_id: string,
  role: TraceEvent['role'],
  type: string,
  data: unknown,
  seq = 0,
): TraceEvent => ({
  v: 1,
  seq,
  ts: '2026-10-28T00:00:00Z',
  run_id,
  role,
  type,
  data,
});

describe('eval cases', () => {
  it('every case in evals/cases loads and validates', () => {
    const names = listCases();
    expect(names.length).toBeGreaterThanOrEqual(3);
    for (const n of names) expect(() => loadCase(join(CASES_DIR, n))).not.toThrow();
  });
});

describe('metrics', () => {
  it('adds each run’s last cumulative cost, never summing within a run', () => {
    const events = [
      ev('run_a', 'host', 'run.end', { total_cost_usd: 0.5 }),
      ev('run_b', 'builder', 'run.end', { total_cost_usd: 1.25 }),
    ];
    expect(totalCost(events)).toBeCloseTo(1.75);
  });

  it('counts explained builder actions, ignoring reads and host calls', () => {
    const call = (name: string, reason_source: string, role: TraceEvent['role'] = 'builder') =>
      ev('r', role, 'tool.call', { name, reason_source, tool_use_id: 'x', input: {} });
    const events = [
      call('Edit', 'preceding_text'),
      call('Write', 'missing'),
      call('mcp__builder__commit_task', 'arg'),
      call('Read', 'missing'),
      call('mcp__host__update_plan', 'missing', 'host'),
    ];
    expect(reasonCoverage(events)).toEqual({ covered: 2, total: 3 });
  });
});

describe('scorecard and compare', () => {
  const suite = (passes: boolean[]): SuiteResult => ({
    at: 'x',
    prompts: { files: {}, hash: 'h' },
    models: { host: 'h', builder: 'b', prep: 'p', grader: 'g' },
    cases: passes.map((p) => ({
      name: 'c1',
      pass: p,
      passed: p ? 2 : 1,
      total: 2,
      costUsd: 1,
      durationMs: 1,
      runIds: [],
      projectDir: '',
      checks: [
        { label: 'always', type: 'max_denials', pass: true, detail: '' },
        { label: 'flaky', type: 'scheduled', pass: p, detail: '' },
      ],
    })),
  });

  it('collapses repeats into pass rates per check', () => {
    const [s] = summarize(suite([true, false]));
    expect(s).toMatchObject({ runs: 2, passRate: 0.5, checkPassRate: 0.75 });
    expect(s?.checks).toEqual({ always: 1, flaky: 0.5 });
  });

  it('reports only the checks that changed', () => {
    expect(compare(suite([false]), suite([true]))).toEqual([
      { caseName: 'c1', label: 'flaky', before: 0, after: 1 },
    ]);
  });
});

describe('replayed transcripts', () => {
  it('accept the line ids added when the transcript was first fed in', () => {
    expect(
      parseTranscript('[L1] Maya: hi\n[L2] Host: hello').map((l) => [l.speaker, l.text]),
    ).toEqual([
      ['Maya', 'hi'],
      ['Host', 'hello'],
    ]);
  });
});
