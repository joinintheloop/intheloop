import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type EventData, type EventType, type TraceEvent, validateEvent } from './events.js';

export function readTrace(path: string): TraceEvent[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as TraceEvent);
}

export function dataOf<T extends EventType>(event: TraceEvent, _type: T): EventData<T> {
  return event.data as EventData<T>;
}

export function eventsOf<T extends EventType>(events: TraceEvent[], type: T): EventData<T>[] {
  return events.filter((e) => e.type === type).map((e) => e.data as EventData<T>);
}

/** Finds `<run_id>.jsonl` in any project's `runs/` (or `.inloop/runs/` for app-level runs). */
export function findRun(home: string, runIdOrPath: string): string | undefined {
  if (existsSync(runIdOrPath)) return runIdOrPath;
  const file = `${runIdOrPath}.jsonl`;
  if (!existsSync(home)) return undefined;
  const roots = [join(home, '.inloop', 'runs')];
  for (const entry of readdirSync(home, { withFileTypes: true })) {
    if (entry.isDirectory()) roots.push(join(home, entry.name, 'runs'));
  }
  for (const root of roots) {
    const candidate = join(root, file);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'Skill']);

export interface LintIssue {
  seq: number;
  rule: string;
  detail: string;
}

/**
 * Invariants every trace must satisfy. These are the harness's own contract: if a check fails,
 * the bug is in our code or prompts, not in the agent's work.
 */
export function lintTrace(events: TraceEvent[]): LintIssue[] {
  const issues: LintIssue[] = [];
  events.forEach((e, i) => {
    const v = validateEvent(e);
    if (!v.ok) issues.push({ seq: e.seq, rule: 'schema', detail: v.error });
    if (e.seq !== i) issues.push({ seq: e.seq, rule: 'seq', detail: `expected seq ${i}` });
  });

  if (events[0]?.type !== 'run.start') {
    issues.push({ seq: 0, rule: 'run.start', detail: 'trace must begin with run.start' });
  }
  const end = events.find((e) => e.type === 'run.end');
  if (!end) issues.push({ seq: -1, rule: 'run.end', detail: 'trace has no run.end' });

  const results = new Set(
    events.filter((e) => e.type === 'tool.result').map((e) => dataOf(e, 'tool.result').tool_use_id),
  );
  for (const e of events.filter((ev) => ev.type === 'tool.call')) {
    const call = dataOf(e, 'tool.call');
    // The spec asks for a reason before each *meaningful* action; a bare read isn't one.
    if (call.reason_source === 'missing' && !READ_ONLY_TOOLS.has(call.name)) {
      issues.push({ seq: e.seq, rule: 'reason', detail: `${call.name} called with no reason` });
    }
    if (end && !results.has(call.tool_use_id)) {
      issues.push({ seq: e.seq, rule: 'tool.result', detail: `${call.name} has no result` });
    }
  }
  return issues;
}
