import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Role } from '../src/core/trace/events.js';
import { TraceWriter } from '../src/core/trace/writer.js';

export function tmp(prefix = 'inloop-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function testTrace(role: Role = 'builder', dir = tmp()): TraceWriter {
  return new TraceWriter({ dir, runId: 'run_test', role });
}
