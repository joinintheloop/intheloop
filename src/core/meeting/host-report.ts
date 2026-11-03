import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { EventData, TraceEvent } from '../trace/events.js';
import { readTrace } from '../trace/reader.js';
import { tokensOf } from '../usage.js';

/**
 * `inloop host-report` (ADR-096): how meetings went for the person, from the traces of recent
 * meetings: how long they waited for Claude's first words, how often the host handed a question
 * to a background worker, how long the answers took and how long they waited to be said, and the
 * plan usage per meeting. Read-only and free: it only reads `runs/*.jsonl`.
 */

export interface MeetingReport {
  project: string;
  runId: string;
  meetingId?: string;
  at: string;
  host: string;
  /** Which host provider ran it (ADR-097); `claude` for traces from before the seam. */
  provider: string;
  /** Times a third-party host handed the meeting to Claude. */
  fallbacks: number;
  /** Turns per provider that answered them (`turn.timing`; empty before the seam). */
  answeredBy: Record<string, number>;
  turns: number;
  /** Person's turn handed to the host → its first words (ms), per turn. */
  firstWords: number[];
  /** Turns where a tool call came before any words. */
  toolFirst: number;
  /** Turns whose first words took over 8 s. */
  slowTurns: number;
  jobs: {
    requested: number;
    done: number;
    failed: number;
    cancelled: number;
    /** Hand-off → answer back (ms), each answer. */
    answerMs: number[];
    /** Answer back → its first sound (ms), each spoken delivery. */
    deliveryMs: number[];
    spoken: number;
    afterMeeting: number;
    cut: number;
    held: number;
    /** Answers back that were never said, shown or filed. */
    undelivered: string[];
    workerUsd: number;
  };
  hostUsd: number;
  tokens: number;
}

export const SLOW_TURN_MS = 8000;

/** Every project folder under the home (a loop, and the loops inside a loop). */
function projectDirs(home: string): { name: string; dir: string }[] {
  if (!existsSync(home)) return [];
  const out: { name: string; dir: string }[] = [];
  for (const e of readdirSync(home, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = join(home, e.name);
    if (existsSync(join(dir, 'runs'))) out.push({ name: e.name, dir });
    for (const s of readdirSync(dir, { withFileTypes: true })) {
      if (s.isDirectory() && !s.name.startsWith('.') && existsSync(join(dir, s.name, 'runs')))
        out.push({ name: `${e.name}/${s.name}`, dir: join(dir, s.name) });
    }
  }
  return out;
}

/** The report for one meeting's host trace. */
export function meetingReport(project: string, events: TraceEvent[]): MeetingReport | undefined {
  const start = events.find((e) => e.type === 'run.start');
  if (!start || start.role !== 'host') return undefined;
  const firstWords: number[] = [];
  let toolFirst = 0;
  let turns = 0;
  let open: { at: number; tool: boolean } | undefined;
  const close = () => {
    open = undefined;
  };
  for (const e of events) {
    const t = Date.parse(e.ts);
    if (e.type === 'input' && (e.data as EventData<'input'>).source === 'user') {
      turns++;
      open = { at: t, tool: false };
    } else if (open && e.type === 'tool.call') {
      open.tool = true;
    } else if (
      open &&
      (e.type === 'assistant.text' ||
        (e.type === 'transcript.line' &&
          (e.data as EventData<'transcript.line'>).speaker !== 'person'))
    ) {
      firstWords.push(t - open.at);
      if (open.tool) toolFirst++;
      close();
    }
  }
  const jobsDone = new Set<string>();
  const delivered = new Set<string>();
  const cancelled = new Set<string>();
  const jobs: MeetingReport['jobs'] = {
    requested: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
    answerMs: [],
    deliveryMs: [],
    spoken: 0,
    afterMeeting: 0,
    cut: 0,
    held: 0,
    undelivered: [],
    workerUsd: 0,
  };
  for (const e of events) {
    switch (e.type) {
      case 'job.requested':
        jobs.requested++;
        break;
      case 'job.done': {
        const d = e.data as EventData<'job.done'>;
        jobs.done++;
        jobs.answerMs.push(d.since_asked_ms);
        jobs.workerUsd += d.cost_usd;
        jobsDone.add(d.job);
        break;
      }
      case 'job.failed': {
        const d = e.data as EventData<'job.failed'>;
        jobs.failed++;
        jobs.workerUsd += d.cost_usd;
        break;
      }
      case 'job.cancelled':
        jobs.cancelled++;
        cancelled.add((e.data as EventData<'job.cancelled'>).job);
        break;
      case 'job.held':
        jobs.held++;
        break;
      case 'job.delivered': {
        const d = e.data as EventData<'job.delivered'>;
        if (d.how === 'still') break;
        if (d.cut) {
          jobs.cut++;
          break;
        }
        delivered.add(d.job);
        if (d.how === 'spoken') {
          jobs.spoken++;
          jobs.deliveryMs.push(d.wait_ms);
        }
        if (d.after_meeting || d.how === 'recap') jobs.afterMeeting++;
        break;
      }
    }
  }
  jobs.undelivered = [...jobsDone].filter((j) => !delivered.has(j) && !cancelled.has(j));
  // A meeting a third-party host handed to Claude has a run per host: each run's own total.
  const hostUsd = events
    .filter((e) => e.type === 'run.end')
    .reduce((a, e) => a + (e.data as EventData<'run.end'>).total_cost_usd, 0);
  const answeredBy: Record<string, number> = {};
  for (const e of events)
    if (e.type === 'turn.timing') {
      const p = (e.data as EventData<'turn.timing'>).provider;
      answeredBy[p] = (answeredBy[p] ?? 0) + 1;
    }
  const startData = start.data as EventData<'run.start'>;
  const tk = tokensOf(events);
  return {
    project,
    runId: start.run_id,
    ...(start.meeting_id && { meetingId: start.meeting_id }),
    at: start.ts,
    host: startData.model,
    provider: startData.provider ?? 'claude',
    fallbacks: events.filter((e) => e.type === 'host.fallback').length,
    answeredBy,
    turns,
    firstWords,
    toolFirst,
    slowTurns: firstWords.filter((m) => m > SLOW_TURN_MS).length,
    jobs,
    hostUsd,
    tokens: tk.input + tk.output + tk.cached,
  };
}

/** Meetings since `sinceMs` across every loop under `home`, oldest first. */
export function hostReport(
  home: string,
  opts: { sinceMs: number; loop?: string; provider?: string },
): MeetingReport[] {
  const out: MeetingReport[] = [];
  for (const p of projectDirs(home)) {
    if (opts.loop && p.name !== opts.loop && !p.name.startsWith(`${opts.loop}/`)) continue;
    const runs = join(p.dir, 'runs');
    for (const f of readdirSync(runs)) {
      if (!f.endsWith('.jsonl')) continue;
      const path = join(runs, f);
      try {
        if (statSync(path).mtimeMs < opts.sinceMs) continue;
        const events = readTrace(path);
        const r = meetingReport(p.name, events);
        if (
          r &&
          Date.parse(r.at) >= opts.sinceMs &&
          (!opts.provider || r.provider === opts.provider || opts.provider in r.answeredBy)
        )
          out.push(r);
      } catch {
        // A trace being written, or damaged: left out.
      }
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export function pct(xs: number[], p: number): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

const sec = (ms?: number) => (ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`);

/** The report as a table: one row per meeting, then all of them together. */
export function formatHostReport(rows: MeetingReport[]): string {
  if (!rows.length) return 'No meetings in that time.';
  const head =
    '| when | loop | host | turns | first words p50 / p95 | slow (>8 s) | tool first | hand-offs | answer p50 | said / after / cut / held | delivery wait p50 | not delivered | plan usage (est.) |';
  const line = `|${' --- |'.repeat(13)}`;
  const row = (label: string, loop: string, host: string, rs: MeetingReport[]) => {
    const fw = rs.flatMap((r) => r.firstWords);
    const turns = rs.reduce((a, r) => a + r.turns, 0);
    const req = rs.reduce((a, r) => a + r.jobs.requested, 0);
    const ans = rs.flatMap((r) => r.jobs.answerMs);
    const del = rs.flatMap((r) => r.jobs.deliveryMs);
    const sum = (f: (r: MeetingReport) => number) => rs.reduce((a, r) => a + f(r), 0);
    const usd = sum((r) => r.hostUsd + r.jobs.workerUsd);
    return `| ${label} | ${loop} | ${host} | ${turns} | ${sec(pct(fw, 50))} / ${sec(pct(fw, 95))} | ${sum((r) => r.slowTurns)} | ${turns ? Math.round((sum((r) => r.toolFirst) / Math.max(1, fw.length)) * 100) : 0}% | ${req}${turns ? ` (${Math.round((req / turns) * 100)}%)` : ''} | ${sec(pct(ans, 50))} | ${sum((r) => r.jobs.spoken)} / ${sum((r) => r.jobs.afterMeeting)} / ${sum((r) => r.jobs.cut)} / ${sum((r) => r.jobs.held)} | ${sec(pct(del, 50))} | ${sum((r) => r.jobs.undelivered.length)} | $${usd.toFixed(2)}, worker $${sum((r) => r.jobs.workerUsd).toFixed(2)} |`;
  };
  const lines = [head, line];
  for (const r of rows)
    lines.push(
      row(
        r.at.slice(0, 16).replace('T', ' '),
        r.project,
        `${r.provider === 'claude' ? '' : `${r.provider} · `}${r.host.replace(/^claude-/, '')}${r.fallbacks ? ' → claude' : ''}`,
        [r],
      ),
    );
  lines.push(row('**all**', `${new Set(rows.map((r) => r.project)).size} loops`, '', rows));
  const flags = rows.flatMap((r) => [
    ...(r.fallbacks
      ? [
          `${r.runId} (${r.project}): ${r.provider} failed and Claude hosted the rest (${Object.entries(
            r.answeredBy,
          )
            .map(([p, n]) => `${n} turn(s) ${p}`)
            .join(', ')})`,
        ]
      : []),
    ...(r.slowTurns
      ? [`${r.runId} (${r.project}): ${r.slowTurns} turn(s) over 8 s to first words`]
      : []),
    ...r.jobs.undelivered.map(
      (j) => `${r.runId} (${r.project}): ${j} came back and was never said, shown or filed`,
    ),
  ]);
  if (flags.length) lines.push('', 'Look at:', ...flags.map((f) => `- ${f}`));
  lines.push(
    '',
    'Plan usage is the SDK’s API-equivalent estimate; on a subscription nothing is charged per call.',
  );
  return lines.join('\n');
}
