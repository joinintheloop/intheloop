import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isInterrupted,
  type Liveness,
  listRuns,
  livenessOf,
  loadRun,
  QUIET_MS,
  runInfo,
  SILENT_MS,
  withLiveness,
} from '../src/core/trace/explore.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tmp } from './helpers.js';

/**
 * A run with no `run.end` used to show as "running" forever (a build from the night before, in
 * the owner's trace viewer), and kept the viewer polling. These pin down when it's interrupted.
 */

const HOUR = 3_600_000;
const LAST = Date.parse('2026-10-29T21:20:00Z');
const facts = (over: Partial<Liveness> = {}): Liveness => ({ ended: false, lastAt: LAST, ...over });
const sinceLast = (ms: number) => LAST + ms;
const alive = () => true;
const dead = () => false;

function build(runId: string, pid: number): string {
  const dir = tmp('inloop-liveness-');
  const w = new TraceWriter({ dir: join(dir, 'runs'), runId, role: 'builder' });
  w.emit('run.start', {
    model: 'sonnet',
    auth_mode: 'test',
    sdk_version: '0',
    app_version: '0',
    prompts: { files: {}, hash: 'abc' },
    options: {},
    pid,
  });
  w.emit('error', { message: 'the app quit here' });
  return dir;
}

describe('runs that stopped without finishing', () => {
  it('never calls a finished run interrupted', () => {
    expect(isInterrupted(facts({ ended: true, pid: 1 }), sinceLast(48 * HOUR), dead)).toBe(false);
  });

  it('is interrupted as soon as the process that wrote it is gone', () => {
    expect(isInterrupted(facts({ pid: 4242 }), sinceLast(5_000), dead)).toBe(true);
    expect(isInterrupted(facts({ pid: 4242 }), sinceLast(5_000), alive)).toBe(false);
  });

  it('is interrupted after hours of silence even if its process id is in use again', () => {
    expect(isInterrupted(facts({ pid: 4242 }), sinceLast(SILENT_MS + 1), alive)).toBe(true);
  });

  it('falls back to silence for traces that never recorded a process', () => {
    expect(isInterrupted(facts(), sinceLast(QUIET_MS - 1))).toBe(false);
    expect(isInterrupted(facts(), sinceLast(QUIET_MS + 1))).toBe(true);
  });

  it('shows a build whose process is gone as interrupted, ended at its last event', () => {
    // A process id that can't be running.
    const [g] = listRuns(build('run_01cccccccccccc', 2 ** 30));
    expect(g!.run.outcome).toBeUndefined();
    expect(g!.run.interrupted).toBe(true);
    expect(g!.run.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('keeps a run from a live process running, until it has been silent too long', () => {
    const dir = build('run_01dddddddddddd', process.pid);
    expect(listRuns(dir)[0]!.run.interrupted).toBeUndefined();
    const events = loadRun(dir, 'run_01dddddddddddd');
    expect(livenessOf(events)).toMatchObject({ ended: false, pid: process.pid });
    const later = withLiveness(runInfo(events), livenessOf(events), Date.now() + SILENT_MS + 1);
    expect(later.interrupted).toBe(true);
  });
});
