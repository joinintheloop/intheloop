import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { changedFiles } from '../project/git.js';
import { allTasks, parsePlan } from '../project/plan.js';
import { tokensOf } from '../usage.js';
import type { EventData, EventType, TraceEvent } from './events.js';
import type {
  CommitWhy,
  FeedbackOrigin,
  Flag,
  RunGroup,
  RunInfo,
  TimelineItem,
  Why,
} from './explore-types.js';

export type * from './explore-types.js';

import { dataOf, lintTrace, readTrace } from './reader.js';

/**
 * Read-side views over a project's traces, for the trace viewer (app) and `inloop why` (CLI).
 * Nothing here writes or indexes: traces are read from `runs/*.jsonl` on demand, and every link
 * between them (meeting → live edit, transcript line → feedback → task → commit) is a join on
 * ids the harness already records (ADR-004, ADR-009).
 */

// ── Runs ──────────────────────────────────────────────────────────────────────────────────

const RUN_ID = /^run_[0-9a-z]{10,40}$/;
export const isRunId = (id: string) => RUN_ID.test(id);

function runFiles(projectDir: string): string[] {
  const dir = join(projectDir, 'runs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^run_[0-9a-z]+\.jsonl$/.test(f))
    .map((f) => join(dir, f));
}

/** Tolerates a half-written last line: the run may still be going. */
function readLive(path: string): TraceEvent[] {
  try {
    return readTrace(path);
  } catch {
    return readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          return l.trim() ? [JSON.parse(l) as TraceEvent] : [];
        } catch {
          return [];
        }
      });
  }
}

function ratings(projectDir: string): Map<string, { score: number; note: string }> {
  const file = join(projectDir, 'runs', 'ratings.jsonl');
  const out = new Map<string, { score: number; note: string }>();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try {
      const r = JSON.parse(line) as { run_id: string; score: number; note: string };
      out.set(r.run_id, { score: r.score, note: r.note });
    } catch {}
  }
  return out;
}

function of<T extends EventType>(events: TraceEvent[], type: T): EventData<T>[] {
  return events.filter((e) => e.type === type).map((e) => e.data as EventData<T>);
}

export function runInfo(events: TraceEvent[]): RunInfo {
  const first = events[0];
  const start = events.find((e) => e.type === 'run.start');
  const end = events.find((e) => e.type === 'run.end');
  const endData = end ? dataOf(end, 'run.end') : undefined;
  const turnEnds = of(events, 'turn.end');
  const commits = of(events, 'git.commit');
  const items = timeline(events);
  const count = (f: Flag) => items.filter((i) => i.flags.includes(f)).length;
  const role = first?.role ?? '?';
  const firstLine = (s: string) => s.split('\n')[0] ?? '';
  const title =
    role === 'host'
      ? 'Meeting'
      : role === 'builder'
        ? 'Build'
        : role === 'live_edit'
          ? firstLine(commits[0]?.message ?? '') || 'Live edit'
          : role.charAt(0).toUpperCase() + role.slice(1);
  return {
    runId: first?.run_id ?? '?',
    role,
    ...(first?.parent_run_id && { parentRunId: first.parent_run_id }),
    ...(first?.meeting_id && { meetingId: first.meeting_id }),
    startedAt: first?.ts ?? '',
    ...(endData && { durationMs: endData.duration_ms, outcome: endData.subtype }),
    isError: endData?.is_error ?? of(events, 'error').length > 0,
    model: start ? dataOf(start, 'run.start').model : '?',
    turns: endData?.num_turns ?? turnEnds.at(-1)?.num_turns ?? 0,
    tokens: tokensOf(events),
    // Cumulative in streaming sessions: take the latest, never sum.
    estUsd: endData?.total_cost_usd ?? turnEnds.at(-1)?.total_cost_usd ?? 0,
    flags: {
      denials: count('denial'),
      errors: count('error'),
      violations: count('violation'),
      questions: count('question'),
      commits: commits.length,
      missingReasons: count('missing-reason'),
      rejectedPhases: of(events, 'phase.transition').filter((p) => !p.accepted).length,
    },
    title,
  };
}

/** Every run in a project, grouped under the run that started it, newest group first. */
/**
 * Run summaries keyed by file, size and mtime. The viewer refreshes every 2s while anything is
 * running; without this, each refresh would re-parse every past run in the main process. A run
 * that gets more events (including the commit written just after `run.end`) changes size, so it
 * is re-read.
 */
const infoCache = new Map<string, { key: string; info: RunInfo; live: Liveness }>();
function cachedInfo(path: string): RunInfo {
  const st = statSync(path);
  const key = `${st.size}:${st.mtimeMs}`;
  let hit = infoCache.get(path);
  if (hit?.key !== key) {
    const events = readLive(path);
    hit = { key, info: runInfo(events), live: livenessOf(events) };
    infoCache.set(path, hit);
  }
  // Whether it's still going depends on the clock and the process table, so it's never cached.
  return withLiveness(hit.info, hit.live);
}

// ── Runs that stopped without finishing ───────────────────────────────────────────────────

/** What the trace says about whether its run is still going. */
export interface Liveness {
  ended: boolean;
  /** The process that wrote it, when recorded (older traces don't have it). */
  pid?: number;
  /** When it last wrote anything, in ms. */
  lastAt: number;
}

/** How long a run with no recorded process may go silent before it counts as stopped. */
export const QUIET_MS = 30 * 60_000;
/** Even with its process apparently alive (process ids get reused), this much silence means stopped. */
export const SILENT_MS = 6 * 3_600_000;

export function livenessOf(events: TraceEvent[]): Liveness {
  const start = events.find((e) => e.type === 'run.start');
  const pid = start ? dataOf(start, 'run.start').pid : undefined;
  const last = events.at(-1);
  return {
    ended: events.some((e) => e.type === 'run.end'),
    ...(pid !== undefined && { pid }),
    lastAt: last ? Date.parse(last.ts) : 0,
  };
}

/** Whether a process is still running. EPERM means it exists but belongs to someone else. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a run that never wrote `run.end` has stopped anyway, because the app quit or crashed
 * mid-run: the process that wrote it is gone, or it has been silent far too long.
 */
export function isInterrupted(l: Liveness, now = Date.now(), alive = pidAlive): boolean {
  if (l.ended || !l.lastAt) return false;
  const quiet = now - l.lastAt;
  if (l.pid !== undefined) return quiet > SILENT_MS || !alive(l.pid);
  return quiet > QUIET_MS;
}

/**
 * A run's summary as of now. One that stopped without finishing is marked `interrupted` and
 * given the length it reached, so nothing shows it as running (or polls it) forever.
 */
export function withLiveness(
  info: RunInfo,
  l: Liveness,
  now = Date.now(),
  alive = pidAlive,
): RunInfo {
  if (!isInterrupted(l, now, alive)) return info;
  const startedAt = Date.parse(info.startedAt);
  return {
    ...info,
    interrupted: true,
    durationMs: Number.isNaN(startedAt) ? 0 : Math.max(0, l.lastAt - startedAt),
  };
}

/** A run's saved rating, if it has one. */
export function ratingOf(
  projectDir: string,
  runId: string,
): { score: number; note: string } | undefined {
  return ratings(projectDir).get(runId);
}

export function listRuns(projectDir: string): RunGroup[] {
  const rated = ratings(projectDir);
  const infos = runFiles(projectDir).map((f) => {
    const info = cachedInfo(f);
    const r = rated.get(info.runId);
    return r ? { ...info, rating: r } : info;
  });
  const byId = new Map(infos.map((i) => [i.runId, i]));
  const rootOf = (i: RunInfo): RunInfo => {
    let at = i;
    for (let n = 0; n < 10 && at.parentRunId && byId.has(at.parentRunId); n++) {
      at = byId.get(at.parentRunId)!;
    }
    return at;
  };
  const groups = new Map<string, RunGroup>();
  for (const i of infos) {
    const root = rootOf(i);
    const g = groups.get(root.runId) ?? { run: root, children: [] };
    if (i !== root) g.children.push(i);
    groups.set(root.runId, g);
  }
  const byStart = (a: RunInfo, b: RunInfo) => a.startedAt.localeCompare(b.startedAt);
  for (const g of groups.values()) g.children.sort(byStart);
  return [...groups.values()].sort((a, b) => byStart(b.run, a.run));
}

export function loadRun(projectDir: string, runId: string): TraceEvent[] {
  if (!isRunId(runId)) throw new Error(`not a run id: ${runId}`);
  const path = join(projectDir, 'runs', `${runId}.jsonl`);
  if (!existsSync(path)) throw new Error(`no trace for ${runId}`);
  return readLive(path);
}

// ── Timeline ──────────────────────────────────────────────────────────────────────────────

const READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'Skill']);
/** `mcp__host__capture_feedback` → `capture_feedback`. */
export const toolLabel = (name: string) => name.replace(/^mcp__[a-z]+__/, '');
const REF = /\b((?:fb|task|q|dec)_(?!id\b)[0-9a-z]{4,}|run_[0-9a-z]{10,})\b/g;
const IS_REF = new RegExp(`^${REF.source}$`);
const refsIn = (s: string) => [...new Set(s.match(REF) ?? [])];

/**
 * One item per meaningful event. Each tool call is merged with its result and any permission
 * decision, so the timeline reads as "did X because Y, and here's what came back".
 */
export function timeline(events: TraceEvent[]): TimelineItem[] {
  const t0 = events[0] ? Date.parse(events[0].ts) : 0;
  const items: TimelineItem[] = [];
  const calls = new Map<string, TimelineItem>();
  const lint = new Set(
    lintTrace(events)
      .filter((i) => i.rule === 'reason')
      .map((i) => i.seq),
  );

  const push = (
    e: TraceEvent,
    item: Omit<TimelineItem, 'seq' | 'at' | 'flags' | 'refs'> & {
      flags?: Flag[];
      refs?: string[];
    },
  ) => {
    const full: TimelineItem = {
      seq: e.seq,
      at: Date.parse(e.ts) - t0,
      flags: [],
      refs: [],
      ...item,
    };
    items.push(full);
    return full;
  };

  for (const e of events) {
    switch (e.type) {
      case 'run.start': {
        const d = dataOf(e, 'run.start');
        push(e, {
          kind: 'run',
          title: `${e.role} started on ${d.model}`,
          detail: `prompts ${d.prompts.hash}${d.prompts.dirty ? ' (uncommitted changes)' : ''}${d.effort ? `, effort ${d.effort}` : ''}`,
          tone: 'quiet',
          ...(e.parent_run_id && { refs: [e.parent_run_id] }),
        });
        break;
      }
      case 'input': {
        const d = dataOf(e, 'input');
        // The app's own nudges are context; people and the builder are the conversation.
        push(e, {
          kind: 'heard',
          title:
            d.source === 'user' || d.source === 'transcript'
              ? 'Person'
              : d.source === 'builder'
                ? 'From the builder'
                : 'From the app',
          detail: d.text,
          tone: d.source === 'app' ? 'quiet' : 'plain',
          refs: refsIn(d.text),
        });
        break;
      }
      case 'assistant.text':
        push(e, {
          kind: 'said',
          title: e.role === 'host' ? 'Host' : 'Builder',
          detail: dataOf(e, 'assistant.text').text,
          tone: 'plain',
        });
        break;
      case 'tool.call': {
        const d = dataOf(e, 'tool.call');
        const missing = lint.has(e.seq);
        const item = push(e, {
          kind: 'tool',
          title: toolLabel(d.name),
          ...(d.reason && { detail: d.reason }),
          tone: READ_ONLY.has(d.name) ? 'quiet' : 'plain',
          flags: missing ? ['missing-reason'] : [],
          refs: refsIn(JSON.stringify(d.input)),
          tool: {
            name: d.name,
            input: d.input,
            ...(d.reason && { reason: d.reason }),
            reasonSource: d.reason_source,
          },
        });
        calls.set(d.tool_use_id, item);
        break;
      }
      case 'tool.result': {
        const d = dataOf(e, 'tool.result');
        const call = calls.get(d.tool_use_id);
        if (!call?.tool) break;
        call.tool.result = {
          isError: d.is_error,
          content: d.content,
          ...(d.latency_ms !== undefined && { latencyMs: d.latency_ms }),
        };
        if (d.is_error && !call.flags.includes('denial')) {
          // A refused phase change is the state machine working, not a failure.
          if (toolLabel(call.tool.name) === 'advance_phase') call.tone = 'warn';
          else {
            call.flags.push('error');
            call.tone = 'bad';
          }
        }
        break;
      }
      case 'permission': {
        const d = dataOf(e, 'permission');
        if (d.decision !== 'deny') break;
        const call = d.tool_use_id ? calls.get(d.tool_use_id) : undefined;
        if (call?.tool) {
          call.tool.denied = d.reason;
          call.flags = [...call.flags.filter((f) => f !== 'error'), 'denial'];
          call.tone = 'bad';
        } else {
          push(e, {
            kind: 'error',
            title: `Denied ${toolLabel(d.tool)}`,
            detail: d.reason,
            tone: 'bad',
            flags: ['denial'],
          });
        }
        break;
      }
      case 'phase.transition': {
        const d = dataOf(e, 'phase.transition');
        push(e, {
          kind: 'phase',
          title: d.accepted ? `Phase: ${d.from} to ${d.to}` : `Phase change refused: ${d.to}`,
          detail: d.accepted ? d.reason : `Missing: ${d.missing.join('; ')}`,
          tone: d.accepted ? 'good' : 'warn',
        });
        break;
      }
      case 'stage.show': {
        const d = dataOf(e, 'stage.show');
        const item = d.item as { kind?: string; caption?: string; title?: string };
        push(e, {
          kind: 'stage',
          title: `On stage: ${item.caption ?? item.title ?? item.kind ?? 'item'}`,
          detail: d.reason,
          tone: 'quiet',
        });
        break;
      }
      case 'meeting.skip': {
        const d = dataOf(e, 'meeting.skip');
        const what =
          d.how === 'slide'
            ? `Moved the deck to slide ${d.slide ?? '?'}`
            : `${d.how === 'next' ? 'Next' : d.how === 'back' ? 'Back' : 'Jumped'}: ${d.from ?? '?'} → ${d.to ?? '?'}`;
        push(e, {
          kind: 'stage',
          title: `${what}${d.cut_off ? ' (cut Claude off)' : ''}`,
          ...(d.open?.length && { detail: `Still open: ${d.open.join(', ')}` }),
          tone: 'plain',
        });
        break;
      }
      case 'feedback.captured': {
        const d = dataOf(e, 'feedback.captured');
        push(e, {
          kind: 'feedback',
          title: `Feedback ${d.feedback_id}`,
          detail: d.target ? `${d.text} (at ${d.target})` : d.text,
          tone: 'good',
          refs: [d.feedback_id],
        });
        break;
      }
      case 'decision.recorded': {
        const d = dataOf(e, 'decision.recorded');
        push(e, {
          kind: 'decision',
          title: `Decided: ${d.choice}`,
          detail: `${d.question} (by ${d.via})`,
          tone: 'good',
          refs: [d.decision_id],
        });
        break;
      }
      case 'confirmation.captured': {
        const d = dataOf(e, 'confirmation.captured');
        push(e, {
          kind: 'confirmation',
          title: `${d.purpose === 'booking' ? 'Booking' : 'Next steps'} ${d.confirmed ? 'confirmed' : 'not confirmed'}`,
          detail: `by ${d.via}${d.quote ? `: "${d.quote}"` : ''}`,
          tone: d.confirmed ? 'good' : 'warn',
        });
        break;
      }
      case 'plan.updated': {
        const d = dataOf(e, 'plan.updated');
        push(e, { kind: 'plan', title: 'Plan updated', detail: d.summary, tone: 'plain' });
        break;
      }
      case 'task.status': {
        const d = dataOf(e, 'task.status');
        push(e, {
          kind: 'task',
          title: `${d.task_id}: ${d.from ?? '?'} to ${d.to}`,
          tone: d.to === 'done' ? 'good' : 'plain',
          refs: [d.task_id],
        });
        break;
      }
      case 'question.queued': {
        const d = dataOf(e, 'question.queued');
        push(e, {
          kind: 'question',
          title: `Question ${d.question_id}`,
          detail: d.text,
          tone: 'warn',
          flags: ['question'],
          refs: [d.question_id],
        });
        break;
      }
      case 'memory.saved': {
        const d = dataOf(e, 'memory.saved');
        push(e, { kind: 'memory', title: 'Remembered', detail: d.text, tone: 'plain' });
        break;
      }
      case 'memory.forgotten': {
        const d = dataOf(e, 'memory.forgotten');
        push(e, { kind: 'memory', title: 'Forgot', detail: d.text, tone: 'plain' });
        break;
      }
      case 'mode.set': {
        const d = dataOf(e, 'mode.set');
        push(e, {
          kind: 'memory',
          title: `How Claude works: ${d.from} to ${d.to}`,
          detail: `“${d.quote}”`,
          tone: 'plain',
          ...(d.line_id && { refs: [d.line_id] }),
        });
        break;
      }
      case 'builder.spawn': {
        const d = dataOf(e, 'builder.spawn');
        push(e, {
          kind: 'spawn',
          title: d.kind === 'live_edit' ? 'Started a live edit' : 'Started a build',
          detail: [...d.task_ids, ...d.feedback_ids].join(', '),
          tone: 'plain',
          refs: [d.child_run_id, ...d.task_ids, ...d.feedback_ids],
        });
        break;
      }
      case 'git.commit': {
        const d = dataOf(e, 'git.commit');
        push(e, {
          kind: 'commit',
          title: d.message.split('\n')[0] ?? 'Commit',
          detail: d.sha.slice(0, 8),
          tone: 'good',
          refs: [
            d.sha,
            ...Object.values(d.trailers)
              .flatMap((v) => v.split(/[,\s]+/))
              .filter((v) => IS_REF.test(v)),
          ],
        });
        break;
      }
      case 'usage.plan': {
        const d = dataOf(e, 'usage.plan');
        const p = (n?: number) => (n === undefined ? 'n/a' : `${Math.round(n * 100)}%`);
        push(e, {
          kind: 'usage',
          title: `Plan usage: 5-hour ${p(d.five_hour)}, week ${p(d.week)}`,
          tone: 'quiet',
        });
        break;
      }
      case 'contract_violation': {
        const d = dataOf(e, 'contract_violation');
        push(e, {
          kind: 'violation',
          title: `Contract: ${d.rule}`,
          detail: d.detail,
          tone: 'bad',
          flags: ['violation'],
        });
        break;
      }
      case 'error':
        push(e, {
          kind: 'error',
          title: 'Error',
          detail: dataOf(e, 'error').message,
          tone: 'bad',
          flags: ['error'],
        });
        break;
      case 'run.end': {
        const d = dataOf(e, 'run.end');
        push(e, {
          kind: 'end',
          title: d.is_error ? `Ended: ${d.subtype}` : 'Finished',
          detail: `${d.num_turns} turns in ${(d.duration_ms / 1000).toFixed(1)}s`,
          tone: d.is_error ? 'bad' : 'quiet',
          ...(d.is_error && { flags: ['error'] as Flag[] }),
        });
        break;
      }
    }
  }
  return items;
}

// ── Why ───────────────────────────────────────────────────────────────────────────────────

interface Loaded {
  info: RunInfo;
  events: TraceEvent[];
}

function loadAll(projectDir: string): Loaded[] {
  return runFiles(projectDir).map((f) => {
    const events = readLive(f);
    return { info: runInfo(events), events };
  });
}

function feedbackOrigin(runs: Loaded[], feedbackId: string): FeedbackOrigin | undefined {
  for (const { info, events } of runs) {
    const i = events.findIndex(
      (e) =>
        e.type === 'feedback.captured' && dataOf(e, 'feedback.captured').feedback_id === feedbackId,
    );
    if (i < 0) continue;
    const ev = events[i]!;
    const d = dataOf(ev, 'feedback.captured');
    type Said = { lineId: string | undefined; text: string };
    const lines: Said[] = events.slice(0, i).flatMap((e): Said[] => {
      if (e.type === 'transcript.line') {
        const t = dataOf(e, 'transcript.line');
        return [{ lineId: t.line_id, text: t.text }];
      }
      if (e.type !== 'input') return [];
      const inp = dataOf(e, 'input');
      // A recorded meeting is one input (tagged with its first line) holding every line.
      if (inp.source === 'transcript' && /^\[L\d+\]/m.test(inp.text)) {
        return transcriptLines(inp.text);
      }
      return inp.source === 'user' || inp.source === 'transcript'
        ? [{ lineId: inp.line_id, text: inp.text }]
        : [];
    });
    const explicit = d.line_id ? lines.find((l) => l.lineId === d.line_id) : undefined;
    const nearest = lines.at(-1);
    const said = explicit
      ? { text: explicit.text, lineId: d.line_id, match: 'explicit' as const }
      : nearest
        ? {
            text: nearest.text,
            ...(nearest.lineId && { lineId: nearest.lineId }),
            match: 'nearest' as const,
          }
        : undefined;
    return {
      feedbackId,
      text: d.text,
      ...(d.target && { target: d.target }),
      meetingRunId: info.runId,
      ...(info.meetingId && { meetingId: info.meetingId }),
      at: ev.ts,
      ...(said && { said }),
    };
  }
  return undefined;
}

/**
 * A recorded meeting arrives as one input holding the whole transcript, as `[L7] Maya: …` lines.
 * Split it so a feedback item's line id finds its own line, not the transcript's first one.
 */
function transcriptLines(text: string): { lineId: string | undefined; text: string }[] {
  const out: { lineId: string | undefined; text: string }[] = [];
  for (const raw of text.split('\n')) {
    const m = /^\[(L\d+)\]\s*(?:([^:]{1,40}):\s*)?(.*)$/.exec(raw.trim());
    if (m) out.push({ lineId: m[1], text: m[3] ?? '' });
    else if (out.length && raw.trim()) out.at(-1)!.text += ` ${raw.trim()}`;
  }
  return out.length ? out : [{ lineId: undefined, text }];
}

function stepTarget(projectDir: string, input: unknown): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  const v = i.file_path ?? i.path ?? i.selector ?? i.pattern ?? i.task_id ?? i.page;
  if (typeof v !== 'string') return undefined;
  const rel = relative(projectDir, v);
  return isAbsolute(v) && !rel.startsWith('..') ? rel || '.' : v;
}

async function explainCommit(
  projectDir: string,
  runs: Loaded[],
  run: Loaded,
  commitIndex: number,
): Promise<CommitWhy> {
  const ev = run.events[commitIndex]!;
  const c = dataOf(ev, 'git.commit');
  const prev = run.events.slice(0, commitIndex).findLastIndex((e) => e.type === 'git.commit');
  const slice = run.events.slice(prev + 1, commitIndex);
  const denied = new Map(
    slice
      .filter((e) => e.type === 'permission' && dataOf(e, 'permission').decision === 'deny')
      .map((e) => [dataOf(e, 'permission').tool_use_id, dataOf(e, 'permission').reason]),
  );
  const steps = slice
    .filter((e) => e.type === 'tool.call')
    .map((e) => {
      const d = dataOf(e, 'tool.call');
      const target = stepTarget(projectDir, d.input);
      const deny = denied.get(d.tool_use_id);
      return {
        tool: toolLabel(d.name),
        readOnly: READ_ONLY.has(d.name),
        ...(d.reason && { reason: d.reason }),
        reasonSource: d.reason_source,
        ...(target && { target }),
        ...(deny && { denied: deny }),
      };
    });

  const taskId = c.trailers['InLoop-Task'];
  let taskText: string | undefined;
  if (taskId && existsSync(join(projectDir, 'plan.md'))) {
    const plan = parsePlan(readFileSync(join(projectDir, 'plan.md'), 'utf8'));
    taskText = allTasks(plan).find((t) => t.id === taskId)?.text;
  }
  const fbIds = (c.trailers['InLoop-Feedback'] ?? '')
    .split(/[,\s]+/)
    .filter((s) => s.startsWith('fb_'));
  const feedback = fbIds
    .map((id) => feedbackOrigin(runs, id))
    .filter((f): f is FeedbackOrigin => Boolean(f));

  const parent = run.info.parentRunId
    ? runs.find((r) => r.info.runId === run.info.parentRunId)
    : undefined;
  const spawn = parent?.events.find(
    (e) => e.type === 'builder.spawn' && dataOf(e, 'builder.spawn').child_run_id === run.info.runId,
  );

  let files: string[] = [];
  try {
    files = await changedFiles(projectDir, c.sha);
  } catch {
    // The commit isn't in this repo (a copied project or a replay): show the rest anyway.
  }

  return {
    sha: c.sha,
    message: c.message,
    runId: run.info.runId,
    role: run.info.role,
    at: ev.ts,
    ...(taskId && { taskId }),
    ...(taskText && { taskText }),
    feedback,
    ...(parent && {
      spawnedBy: {
        runId: parent.info.runId,
        role: parent.info.role,
        ...(spawn && { kind: dataOf(spawn, 'builder.spawn').kind }),
      },
    }),
    steps,
    files,
    usage: {
      tokens: run.info.tokens,
      estUsd: run.info.estUsd,
      turns: run.info.turns,
      ...(run.info.durationMs !== undefined && { durationMs: run.info.durationMs }),
    },
  };
}

/**
 * Why does this exist? `ref` is a commit sha (or a prefix of at least 7 characters) or a
 * feedback id. A commit leads back to its task, the feedback behind it, and the words the person
 * said; a feedback id leads forward to every commit that addressed it.
 */
export async function why(projectDir: string, ref: string): Promise<Why> {
  const runs = loadAll(projectDir);
  const r = ref.trim().toLowerCase();
  const matches: { run: Loaded; index: number }[] = [];
  for (const run of runs) {
    run.events.forEach((e, index) => {
      if (e.type !== 'git.commit') return;
      const c = dataOf(e, 'git.commit');
      const isSha = /^[0-9a-f]{7,40}$/.test(r) && c.sha.startsWith(r);
      const isFeedback =
        r.startsWith('fb_') && (c.trailers['InLoop-Feedback'] ?? '').split(/[,\s]+/).includes(r);
      // A meeting's own commit (transcript, notes) isn't the work the feedback asked for.
      if (isSha || (isFeedback && run.info.role !== 'host')) matches.push({ run, index });
    });
  }
  // One at a time: each one runs git, and a feedback id can match many commits.
  const commits: CommitWhy[] = [];
  for (const m of matches) commits.push(await explainCommit(projectDir, runs, m.run, m.index));
  commits.sort((a, b) => a.at.localeCompare(b.at));
  const feedback = r.startsWith('fb_') ? feedbackOrigin(runs, r) : undefined;
  return { ref, commits, ...(feedback && { feedback }) };
}
