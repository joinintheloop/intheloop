import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { shortId } from '../ids.js';
import type { PlanUsage } from '../usage.js';
import type { JobView } from './job-view.js';
import { contentWords } from './repeats.js';
import type { WorkerResult } from './worker-result.js';

/**
 * Background jobs a meeting hands to a Claude worker (ADR-093), as records on disk.
 *
 * A job's record is written before its worker starts (Codex review, point 4), in the project's
 * private `.inloop/jobs/` (never committed, never seen by the builder), and every change goes
 * through `transition`, which only allows the moves below. So a cancel racing a result, a result
 * after the meeting ended, and a restart with a job half done all end in one known state.
 *
 *   queued ─► running ─► ready ─► saying ─► said
 *     │          │         │  ▲      │
 *     │          │         │  └──────┘ (cut off part-way: back to ready, what was heard kept)
 *     │          │         └─► filed   (the meeting ended first: notes and questions.md)
 *     │          ├─► failed ─► filed
 *     ├──────────┴─► cancelled         (the person said or tapped cancel)
 *     └──────────┴─► lost ─► filed     (the app stopped while it ran)
 *
 * A worker's answer is Claude's, never the person's: its record keeps who made it (model, run)
 * and its sources, and anything written to the project says so.
 */

export type JobState =
  | 'queued'
  | 'running'
  | 'ready'
  | 'saying'
  | 'said'
  | 'failed'
  | 'cancelled'
  | 'filed'
  | 'lost';

/**
 * Why the host handed it over (Codex review, point 2): an answer a decision waits on (the
 * decision is parked until it's back), or research while the meeting goes on. Work for later
 * never becomes a job: it goes on the list for the builder.
 */
export type JobNeed = 'decision' | 'parallel';

export interface JobRecord {
  v: 1;
  id: string;
  meetingId: string;
  /** The meeting's host run: job events go in its trace. */
  meetingRunId: string;
  /** The worker's own run (its trace), once it started. */
  childRunId?: string;
  /** What Claude is looking into, as the host put it. */
  question: string;
  /** Where the person asked, and what they said there. */
  lineId?: string;
  personSaid?: string;
  why: string;
  need: JobNeed;
  /** The decision it holds up (a plan segment id, or the question's words). */
  decision?: string;
  /**
   * What the host itself said about it before handing it over, in the same reply: unchecked,
   * so the worker is asked to correct it if it was wrong (Codex review, point 1).
   */
  hostSaid?: string;
  state: JobState;
  /** The process that ran it: a record still `running` under a dead pid was lost. */
  pid: number;
  at: {
    requested: string;
    started?: string;
    ended?: string;
    delivered?: string;
    filed?: string;
  };
  result?: WorkerResult & { by: { kind: 'claude-worker'; model: string; runId?: string } };
  failure?: { why: string; message: string };
  delivery?: {
    how?: 'spoken' | 'chat' | 'recap';
    /** Sentences of the answer that were heard before it was cut off. */
    heard?: string;
    interrupted?: boolean;
    /** Said again after a cut, from where it was cut (ADR-100). */
    resumed?: boolean;
    /** Times the answer started to be said. */
    attempts: number;
    /** The host offered it ("Want it now?"). */
    offered?: boolean;
    /** The person decided the parked decision before this came back. */
    decidedBefore?: string;
    /** A slow job's one status line was said. */
    stillSaid?: boolean;
    /** A failure's line was said. */
    failureSaid?: boolean;
  };
  usage?: { costUsd: number; turns: number };
  /** Where it went in the project once filed. */
  published?: { questionId?: string; notes?: string; commit?: string };
  /** Bumped on every change: a phone acknowledges the revision it showed. */
  rev: number;
}

const NEXT: Record<JobState, JobState[]> = {
  queued: ['running', 'cancelled', 'failed', 'lost'],
  running: ['ready', 'failed', 'cancelled', 'lost'],
  ready: ['saying', 'said', 'filed', 'cancelled'],
  saying: ['said', 'ready'],
  said: [],
  failed: ['filed'],
  cancelled: [],
  filed: [],
  lost: ['filed'],
};

export function canMove(from: JobState, to: JobState): boolean {
  return NEXT[from].includes(to);
}

/** Still being worked on. */
export const WORKING: JobState[] = ['queued', 'running'];
/** Nothing more will happen to it. */
export const SETTLED: JobState[] = ['said', 'cancelled', 'filed'];

export class JobBook {
  readonly dir: string;
  constructor(projectDir: string) {
    this.dir = join(projectDir, '.inloop', 'jobs');
  }

  private file(id: string): string {
    if (!/^job_[0-9a-z]{4,30}$/.test(id)) throw new Error(`not a job id: ${id}`);
    return join(this.dir, `${id}.json`);
  }

  private write(r: JobRecord): void {
    mkdirSync(this.dir, { recursive: true });
    const f = this.file(r.id);
    // Whole or not at all: a crash mid-write leaves the last good record.
    writeFileSync(`${f}.tmp`, `${JSON.stringify(r, null, 2)}\n`);
    renameSync(`${f}.tmp`, f);
  }

  create(
    input: Omit<JobRecord, 'v' | 'id' | 'state' | 'pid' | 'at' | 'rev'>,
    now = new Date(),
  ): JobRecord {
    const r: JobRecord = {
      v: 1,
      id: shortId('job'),
      ...input,
      state: 'queued',
      pid: process.pid,
      at: { requested: now.toISOString() },
      rev: 1,
    };
    this.write(r);
    return r;
  }

  get(id: string): JobRecord | undefined {
    try {
      return JSON.parse(readFileSync(this.file(id), 'utf8')) as JobRecord;
    } catch {
      return undefined;
    }
  }

  list(): JobRecord[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => /^job_[0-9a-z]+\.json$/.test(f))
      .map((f) => this.get(f.slice(0, -5)))
      .filter((r): r is JobRecord => Boolean(r))
      .sort((a, b) => a.at.requested.localeCompare(b.at.requested));
  }

  forMeeting(meetingId: string): JobRecord[] {
    return this.list().filter((r) => r.meetingId === meetingId);
  }

  /**
   * Moves a job to `to`, with `patch`, if the move is allowed from where it is now; otherwise
   * nothing changes and the answer is null. Read and written in one synchronous step, so two
   * callers in this process can't both win.
   */
  transition(
    id: string,
    to: JobState,
    patch: (r: JobRecord) => Partial<JobRecord> = () => ({}),
  ): JobRecord | null {
    const r = this.get(id);
    if (!r || !canMove(r.state, to)) return null;
    const next: JobRecord = { ...r, ...patch(r), state: to, rev: r.rev + 1 };
    this.write(next);
    return next;
  }

  /** Changes a job without moving it (delivery notes, the worker's run id). */
  update(id: string, patch: (r: JobRecord) => Partial<JobRecord>): JobRecord | null {
    const r = this.get(id);
    if (!r) return null;
    const next: JobRecord = { ...r, ...patch(r), rev: r.rev + 1 };
    this.write(next);
    return next;
  }
}

/**
 * The same question asked again (Codex review, point 2): nearly all of the shorter one's meaning
 * words in the other. "What does a customer cost on Instagram?" and "how much is one Instagram
 * customer costing me" are one job; "Instagram customer cost" and "newsletter customer cost"
 * aren't: the one word that differs is the one that matters.
 */
export function sameQuestion(a: string, b: string): boolean {
  const x = new Set(contentWords(a).map(stem));
  const y = new Set(contentWords(b).map(stem));
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 2 && shared / Math.min(x.size, y.size) >= 0.75;
}

const stem = (w: string) => w.replace(/(ing|ers|er|es|s)$/, '');

// ── usage admission (Codex review, point 5) ─────────────────────────────────────────────────

export interface WorkerLimits {
  /** Workers running at once. One to start with. */
  concurrent: number;
  /** Jobs per meeting, queued ones included. */
  perMeeting: number;
  timeoutMs: number;
  maxTurns: number;
  /** A runaway guard, as the builder has (the SDK's estimate). */
  maxBudgetUsd: number;
  /** A slow job gets one status line after this long. */
  slowMs: number;
  /** No new jobs once the 5-hour window is this full… */
  fiveHourMax: number;
  /** …or the week is, so the builder keeps its headroom. */
  weekMax: number;
}

export const WORKER_LIMITS: WorkerLimits = {
  concurrent: 1,
  perMeeting: 4,
  timeoutMs: 180_000,
  maxTurns: 12,
  maxBudgetUsd: 0.5,
  slowMs: 45_000,
  fiveHourMax: 0.7,
  weekMax: 0.85,
};

export type Admission =
  | { ok: true }
  | { ok: false; why: 'usage'; window: '5-hour' | 'week'; used: number }
  | { ok: false; why: 'cap'; cap: number }
  | { ok: false; why: 'off' };

/**
 * Whether a new job may start. On a subscription it needs room in **both** windows: the 5-hour
 * window and the week, each below its limit, so the build after the meeting still has its share.
 * A window not reported yet doesn't block. On an API key, only the per-meeting cap applies (each
 * job also has its own budget).
 */
export function admit(
  limits: WorkerLimits,
  billing: 'subscription' | 'api',
  usage: PlanUsage | undefined,
  jobsThisMeeting: number,
): Admission {
  if (limits.perMeeting <= 0 || limits.concurrent <= 0) return { ok: false, why: 'off' };
  if (jobsThisMeeting >= limits.perMeeting)
    return { ok: false, why: 'cap', cap: limits.perMeeting };
  if (billing === 'subscription') {
    const five = usage?.fiveHour?.utilization;
    const week = usage?.week?.utilization;
    if (five !== undefined && five >= limits.fiveHourMax)
      return { ok: false, why: 'usage', window: '5-hour', used: five };
    if (week !== undefined && week >= limits.weekMax)
      return { ok: false, why: 'usage', window: 'week', used: week };
    if (usage?.status === 'rejected') return { ok: false, why: 'usage', window: '5-hour', used: 1 };
  }
  return { ok: true };
}

// ── what screens show ───────────────────────────────────────────────────────────────────────

export type { JobView };

export function jobView(r: JobRecord, extra: { line?: string; note?: string } = {}): JobView {
  const state: JobView['state'] =
    r.state === 'queued' || r.state === 'running'
      ? 'working'
      : r.state === 'lost'
        ? 'failed'
        : r.state;
  const answered = r.result && (r.state === 'said' || r.state === 'filed' || r.state === 'saying');
  const ended = r.at.ended ? Date.parse(r.at.ended) : undefined;
  return {
    id: r.id,
    question: shortQuestion(r.question),
    state,
    since: Date.parse(r.at.requested),
    ...(ended && { endedAt: ended }),
    ...(r.result?.topic && { topic: r.result.topic }),
    ...(extra.note
      ? { note: extra.note }
      : r.state === 'queued'
        ? { note: 'Waiting its turn' }
        : {}),
    ...(extra.line && { line: extra.line }),
    ...(answered && {
      spoken: r.result!.spoken,
      detail: r.result!.detail,
      sources: r.result!.sources.filter((s) => s.kind !== 'file' || !s.ref.startsWith('/')),
      confidence: r.result!.confidence,
    }),
    ...(r.decision && { holds: r.decision.slice(0, 80) }),
    rev: r.rev,
  };
}

/** The question, short enough for a chip. */
export function shortQuestion(q: string, max = 80): string {
  const t = q.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}
