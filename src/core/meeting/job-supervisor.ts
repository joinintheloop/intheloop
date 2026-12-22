import { existsSync } from 'node:fs';
import { enqueue } from '../builder/queue.js';
import type { Config } from '../config.js';
import { timeId } from '../ids.js';
import { commit } from '../project/git.js';
import type { ProjectStore } from '../project/store.js';
import {
  ClaudeWorkerRunner,
  type WorkerHandle,
  type WorkerOutcome,
  type WorkerRequest,
  type WorkerRunner,
} from '../runtime/worker.js';
import type { TraceWriter } from '../trace/writer.js';
import { fileJob } from './job-files.js';
import {
  type Admission,
  type JobBook,
  type JobNeed,
  type JobRecord,
  sameQuestion,
  WORKER_LIMITS,
  WORKING,
  type WorkerLimits,
} from './jobs.js';
import type { WorkerResult } from './worker-result.js';

/**
 * Runs a meeting's background jobs, and owns them past the meeting (ADR-093; Codex review,
 * point 4). One per process: the meeting asks it for a job and listens while it lasts; a job
 * still running when the meeting ends keeps going here, and its answer is filed into the project
 * (questions.md and the meeting's notes) under the builder's own lock, so it never lands in the
 * middle of a build's writes.
 *
 * One worker at a time by default (`WorkerLimits.concurrent`); more wait their turn in order.
 */

export type JobEvent =
  | { type: 'requested' | 'started' | 'ready' | 'failed' | 'cancelled' | 'filed'; job: JobRecord }
  | { type: 'slow'; job: JobRecord };

export interface JobStart {
  /** The meeting's trace: every job event goes there, during the meeting and after. */
  trace: TraceWriter;
  model: string;
  /** Builds the worker's request when its turn comes (the meeting as it is by then). */
  request: (job: JobRecord, childRunId: string) => WorkerRequest<WorkerResult>;
}

export type RequestOutcome =
  | { ok: true; job: JobRecord; deduped: boolean }
  | { ok: false; admission: Exclude<Admission, { ok: true }> };

interface Entry {
  book: JobBook;
  store: ProjectStore;
  start: JobStart;
  handle?: WorkerHandle<WorkerResult>;
  slowTimer?: NodeJS.Timeout;
}

/** Files a job into the project once its meeting is over (questions.md, the meeting's notes). */
export type FileJob = (store: ProjectStore, job: JobRecord) => { changed: string[] };

export class JobSupervisor {
  private entries = new Map<string, Entry>();
  private order: string[] = [];
  private listeners = new Map<string, (e: JobEvent) => void>();
  private watchers: ((e: JobEvent & { meetingId: string; projectDir: string }) => void)[] = [];
  readonly limits: WorkerLimits;

  constructor(
    private opts: {
      runner: WorkerRunner<WorkerResult>;
      limits?: Partial<WorkerLimits>;
      /** Writes a finished job into the project after its meeting. */
      file: FileJob;
      now?: () => number;
    },
  ) {
    this.limits = { ...WORKER_LIMITS, ...opts.limits };
  }

  /** The meeting listens to its jobs while it runs. */
  attach(meetingId: string, fn: (e: JobEvent) => void): void {
    this.listeners.set(meetingId, fn);
  }

  /** The meeting is over: its jobs go on, and what they find is filed. */
  detach(meetingId: string): void {
    this.listeners.delete(meetingId);
  }

  /** Every job event in every meeting (the service's notifications). */
  watch(fn: (e: JobEvent & { meetingId: string; projectDir: string }) => void): () => void {
    this.watchers.push(fn);
    return () => {
      this.watchers = this.watchers.filter((w) => w !== fn);
    };
  }

  private emit(e: JobEvent, store: ProjectStore): void {
    this.listeners.get(e.job.meetingId)?.(e);
    for (const w of this.watchers) w({ ...e, meetingId: e.job.meetingId, projectDir: store.dir });
  }

  /**
   * Asks for a job. The same question as a job still open in this meeting gets that job back
   * (`deduped`), not a second worker. Otherwise `admission` (the usage gate, worked out by the
   * caller) decides; the record is written before anything starts.
   */
  request(
    book: JobBook,
    store: ProjectStore,
    input: {
      meetingId: string;
      meetingRunId: string;
      question: string;
      why: string;
      need: JobNeed;
      decision?: string;
      lineId?: string;
      personSaid?: string;
      hostSaid?: string;
    },
    start: JobStart,
    admission: Admission,
  ): RequestOutcome {
    const open = book
      .forMeeting(input.meetingId)
      .find(
        (j) =>
          (WORKING.includes(j.state) || j.state === 'ready' || j.state === 'saying') &&
          sameQuestion(j.question, input.question),
      );
    if (open) return { ok: true, job: open, deduped: true };
    if (!admission.ok) return { ok: false, admission };
    const job = book.create({
      meetingId: input.meetingId,
      meetingRunId: input.meetingRunId,
      question: input.question,
      why: input.why,
      need: input.need,
      ...(input.decision && { decision: input.decision }),
      ...(input.lineId && { lineId: input.lineId }),
      ...(input.personSaid && { personSaid: input.personSaid }),
      ...(input.hostSaid && { hostSaid: input.hostSaid }),
    });
    start.trace.emit('job.requested', {
      job: job.id,
      question: job.question,
      need: job.need,
      ...(job.decision && { decision: job.decision }),
      ...(job.lineId && { line_id: job.lineId }),
      why: job.why,
    });
    this.entries.set(job.id, { book, store, start });
    this.order.push(job.id);
    this.emit({ type: 'requested', job }, store);
    this.pump();
    return { ok: true, job, deduped: false };
  }

  private runningCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.handle) n++;
    return n;
  }

  /** Starts queued jobs while there's room, oldest first. */
  private pump(): void {
    while (this.runningCount() < this.limits.concurrent) {
      const id = this.order.find((x) => {
        const e = this.entries.get(x);
        return e && !e.handle;
      });
      if (!id) return;
      this.order = this.order.filter((x) => x !== id);
      this.begin(id);
    }
  }

  private begin(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    const childRunId = timeId('run');
    const job = e.book.transition(id, 'running', (r) => ({
      childRunId,
      at: { ...r.at, started: new Date(this.now()).toISOString() },
    }));
    if (!job) {
      // Cancelled while it waited.
      this.entries.delete(id);
      return;
    }
    let req: WorkerRequest<WorkerResult>;
    try {
      req = e.start.request(job, childRunId);
    } catch (err) {
      this.finish(id, {
        status: 'failed',
        why: 'error',
        message: (err as Error).message,
        usage: { costUsd: 0, turns: 0 },
        ms: 0,
      });
      return;
    }
    e.start.trace.emit('job.started', {
      job: id,
      child_run_id: childRunId,
      model: e.start.model,
      wait_ms: this.now() - Date.parse(job.at.requested),
    });
    this.emit({ type: 'started', job }, e.store);
    const handle = this.opts.runner.start(req);
    e.handle = handle;
    e.slowTimer = setTimeout(() => {
      const now = e.book.get(id);
      if (now?.state === 'running') this.emit({ type: 'slow', job: now }, e.store);
    }, this.limits.slowMs);
    e.slowTimer.unref?.();
    void handle.done.then((o) => this.finish(id, o));
  }

  private finish(id: string, o: WorkerOutcome<WorkerResult>): void {
    const e = this.entries.get(id);
    if (!e) return;
    clearTimeout(e.slowTimer);
    this.entries.delete(id);
    const at = new Date(this.now()).toISOString();
    const usage = { costUsd: o.usage.costUsd, turns: o.usage.turns };
    const before = e.book.get(id);
    const asked = before ? Date.parse(before.at.requested) : this.now();
    if (o.status === 'done' && o.result.found) {
      const job = e.book.transition(id, 'ready', (r) => ({
        at: { ...r.at, ended: at },
        usage,
        result: {
          ...o.result,
          by: {
            kind: 'claude-worker',
            model: e.start.model,
            ...(r.childRunId && { runId: r.childRunId }),
          },
        },
      }));
      if (job) {
        e.start.trace.emit('job.done', {
          job: id,
          ms: o.ms,
          since_asked_ms: this.now() - asked,
          confidence: o.result.confidence,
          sources: o.result.sources.length,
          topic: o.result.topic,
          cost_usd: usage.costUsd,
          turns: usage.turns,
        });
        this.settled(e, job, 'ready');
      }
    } else if (o.status === 'done' || o.status === 'failed') {
      const why = o.status === 'done' ? 'not-found' : o.why;
      const message = o.status === 'done' ? o.result.detail || o.result.spoken : o.message;
      const job = e.book.transition(id, 'failed', (r) => ({
        at: { ...r.at, ended: at },
        usage,
        failure: { why, message: message.slice(0, 500) },
      }));
      if (job) {
        e.start.trace.emit('job.failed', {
          job: id,
          why,
          message: message.slice(0, 300),
          ms: o.ms,
          since_asked_ms: this.now() - asked,
          cost_usd: usage.costUsd,
        });
        this.settled(e, job, 'failed');
      }
    }
    // A cancel was recorded by `cancel` itself.
    this.pump();
  }

  /** A job finished: the meeting hears it, or, with the meeting over, it's filed. */
  private settled(e: Entry, job: JobRecord, type: 'ready' | 'failed'): void {
    if (this.listeners.has(job.meetingId)) {
      this.emit({ type, job }, e.store);
      return;
    }
    this.emit({ type, job }, e.store);
    void this.fileLate(e, job);
  }

  /**
   * Files a job whose meeting is over, under the builder's lock (`enqueue`), so it lands between
   * a build's writes, never inside them, and commits only the files it changed.
   */
  private async fileLate(e: Entry, job: JobRecord): Promise<void> {
    try {
      await enqueue(e.store.dir, async () => {
        const now = e.book.get(job.id);
        // Filed meanwhile (the next meeting started and filed it itself).
        if (!now || (now.state !== 'ready' && now.state !== 'failed' && now.state !== 'lost'))
          return;
        const { changed } = this.opts.file(e.store, now);
        const sha = changed.length
          ? await commit(
              e.store.dir,
              `Claude looked into a question from the meeting: ${now.question.slice(0, 60)}`,
              { 'InLoop-Meeting': now.meetingId, 'InLoop-Job': now.id },
              changed,
            )
          : undefined;
        const filed = e.book.transition(now.id, 'filed', (r) => ({
          at: { ...r.at, filed: new Date(this.now()).toISOString() },
          published: { ...r.published, ...(sha && { commit: sha }) },
        }));
        if (filed) {
          e.start.trace.emit('job.delivered', {
            job: filed.id,
            how: 'recap',
            wait_ms: this.now() - Date.parse(filed.at.ended ?? filed.at.requested),
            since_asked_ms: this.now() - Date.parse(filed.at.requested),
            after_meeting: true,
          });
          this.emit({ type: 'filed', job: filed }, e.store);
        }
      });
    } catch (err) {
      // Its loop was deleted while this waited (ADR-145): there's nowhere to file it, or to say so.
      if (!existsSync(e.store.dir)) return;
      e.start.trace.emit('error', { message: (err as Error).message, where: 'job filing' });
    }
  }

  /**
   * Cancels a job (said or tapped). A queued or running job stops; a finished one not yet said
   * is dropped. Null when it's past cancelling (said, filed, already cancelled): the race with a
   * result landing at the same moment ends in whichever got there first.
   */
  cancel(book: JobBook, id: string, by: string, trace?: TraceWriter): JobRecord | null {
    const job = book.transition(id, 'cancelled', (r) => ({
      at: { ...r.at, ended: r.at.ended ?? new Date(this.now()).toISOString() },
    }));
    if (!job) return null;
    const e = this.entries.get(id);
    const t = trace ?? e?.start.trace;
    t?.emit('job.cancelled', {
      job: id,
      by,
      since_asked_ms: this.now() - Date.parse(job.at.requested),
    });
    if (e) {
      clearTimeout(e.slowTimer);
      this.entries.delete(id);
      this.order = this.order.filter((x) => x !== id);
      e.handle?.cancel(by);
      this.emit({ type: 'cancelled', job }, e.store);
      this.pump();
    }
    return job;
  }

  /**
   * Stops every job of a loop whose folder has gone (ADR-145). Nothing is read or written there:
   * the records went with it, and a write would bring the folder back.
   */
  abandon(projectDir: string): void {
    const gone = [...this.entries].filter(([, e]) => e.store.dir === projectDir);
    for (const [id] of gone) this.entries.delete(id);
    this.order = this.order.filter((id) => this.entries.has(id));
    for (const [, e] of gone) {
      clearTimeout(e.slowTimer);
      e.handle?.cancel('deleted');
    }
    this.pump();
  }

  /** "Tell me now": asks a running worker for what it has. Best effort. */
  expedite(id: string): boolean {
    return this.entries.get(id)?.handle?.expedite() ?? false;
  }

  /** This process is running or queuing the job (so a restart check leaves it alone). */
  isSupervising(id: string): boolean {
    return this.entries.has(id);
  }

  /** Jobs this process is still working on. */
  get busy(): number {
    return this.entries.size;
  }

  /** Resolves once nothing is running or waiting (tests, and quitting). */
  async idle(timeoutMs = 10_000): Promise<void> {
    const until = this.now() + timeoutMs;
    while (this.entries.size && this.now() < until) await new Promise((r) => setTimeout(r, 25));
  }

  /**
   * The app is quitting: every job still running is stopped and recorded as lost, so the next
   * start files it rather than waiting for it.
   */
  shutdown(): void {
    for (const [id, e] of [...this.entries]) {
      clearTimeout(e.slowTimer);
      e.handle?.cancel('quit');
      e.book.transition(id, 'lost', (r) => ({
        at: { ...r.at, ended: new Date(this.now()).toISOString() },
        failure: { why: 'lost', message: 'the app stopped while Claude was looking into it' },
      }));
    }
    this.entries.clear();
    this.order = [];
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
}

/**
 * After a restart (Codex review, point 4): jobs a dead process left queued or running are lost;
 * they, and any finished job never said or filed, go into the project now. Called as a meeting
 * starts, while the build is paused, so nothing else is writing. Returns what was filed.
 */
export function reconcileJobs(
  book: JobBook,
  store: ProjectStore,
  file: FileJob,
  alive: (pid: number) => boolean = pidAlive,
  supervised: (id: string) => boolean = () => false,
): { filed: JobRecord[]; changed: string[] } {
  const filed: JobRecord[] = [];
  const changed = new Set<string>();
  for (const j of book.list()) {
    if (supervised(j.id)) continue;
    let r: JobRecord | null = j;
    if (WORKING.includes(j.state) && (j.pid !== process.pid ? !alive(j.pid) : true))
      r = book.transition(j.id, 'lost', (x) => ({
        at: { ...x.at, ended: new Date().toISOString() },
        failure: { why: 'lost', message: 'the app stopped while Claude was looking into it' },
      }));
    if (!r || (r.state !== 'ready' && r.state !== 'failed' && r.state !== 'lost')) continue;
    for (const c of file(store, r).changed) changed.add(c);
    const done = book.transition(r.id, 'filed', (x) => ({
      at: { ...x.at, filed: new Date().toISOString() },
    }));
    if (done) filed.push(done);
  }
  return { filed, changed: [...changed] };
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let shared: JobSupervisor | undefined;

/**
 * The process's one supervisor (the Mac app's service, or a CLI meeting), made on first use
 * with the Agent SDK worker and the limits in config.json.
 */
export function sharedSupervisor(
  config: Pick<Config, 'meeting'>,
  make: () => WorkerRunner<WorkerResult> = () => new ClaudeWorkerRunner<WorkerResult>(),
): JobSupervisor {
  shared ??= new JobSupervisor({
    runner: make(),
    file: fileJob,
    limits: workerLimits(config),
  });
  return shared;
}

/** The limits from config.json over the defaults. */
export function workerLimits(config: Pick<Config, 'meeting'>): Partial<WorkerLimits> {
  const w = config.meeting.workers;
  return {
    perMeeting: w.perMeeting,
    concurrent: w.concurrent,
    fiveHourMax: w.fiveHourMax,
    weekMax: w.weekMax,
  };
}
