import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import type { Role } from '../src/core/trace/events.js';
import { TraceWriter } from '../src/core/trace/writer.js';

// Every temp folder a test file makes is removed when it finishes, so test runs don't pile up
// in the system temp directory (hundreds of leftovers once helped fill the owner's disk).
// (Vitest runs each file in a worker thread, where process 'exit' never fires, so this hooks
// into the file's own afterAll; helpers is evaluated once per test file.)
const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function tmp(prefix = 'inloop-test-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

export function testTrace(role: Role = 'builder', dir = tmp()): TraceWriter {
  return new TraceWriter({ dir, runId: 'run_test', role });
}
