import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TraceWriter } from '../trace/writer.js';
import { type AgentRuntime, ClaudeAgentRuntime, type RunMeta } from './claude.js';

/**
 * A background worker's handle (ADR-093): one Agent SDK session that answers one question and
 * hands back one structured result, and that its owner can stop. Built before any meeting code
 * used it (Codex review of the host-and-worker design, point 6), so the meeting only ever sees
 * three things:
 *
 * - `done`: settles once, with the validated result, a failure, or "cancelled". First outcome
 *   wins: a result that lands after a cancel is dropped, and a cancel after a result changes
 *   nothing (the caller's job record decides what that means).
 * - `cancel()`: settles `done` at once and stops the session; the session itself is given
 *   `SHUTDOWN_MS` to wind down (`closed`), then left to the SDK's abort.
 * - `expedite()`: "answer now with what you have". Best effort: it interrupts the current turn
 *   and asks for the result straight away, so a worker that's mid-search usually answers in a
 *   few seconds, but nothing guarantees it.
 */

export interface WorkerUsage {
  /** The SDK's estimate (API-equivalent; not billed on a subscription). */
  costUsd: number;
  turns: number;
}

export type WorkerOutcome<T> =
  | { status: 'done'; result: T; usage: WorkerUsage; ms: number }
  | {
      status: 'failed';
      why: 'timeout' | 'error' | 'invalid' | 'limit';
      message: string;
      usage: WorkerUsage;
      ms: number;
    }
  | { status: 'cancelled'; usage: WorkerUsage; ms: number };

export interface WorkerHandle<T> {
  readonly done: Promise<WorkerOutcome<T>>;
  /** Resolves once the session has stopped, or `SHUTDOWN_MS` after a cancel or timeout. */
  readonly closed: Promise<void>;
  cancel(why?: string): void;
  /** True when the request went in (a session that is still running). */
  expedite(): boolean;
}

export interface WorkerRequest<T> {
  trace: TraceWriter;
  /** Everything but the prompt: model, tools, guard hooks, cwd, env. */
  options: Options;
  /** The question and its context, as the first user message. */
  first: SDKUserMessage['message']['content'];
  meta: RunMeta;
  /** Validates the session's structured output. */
  check: (raw: unknown) => { ok: true; result: T } | { ok: false; why: string };
  timeoutMs: number;
}

export interface WorkerRunner<T> {
  start(req: WorkerRequest<T>): WorkerHandle<T>;
}

/** How long a stopped session gets to wind down before its owner stops waiting for it. */
export const SHUTDOWN_MS = 2000;

/** What a worker asked to answer now is told. */
export const EXPEDITE_TEXT =
  'The person wants your answer now. Stop looking and answer with what you have so far, in the required format; set confidence honestly.';

/** The user messages of one worker session: the question, then perhaps "answer now". */
class WorkerInput implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | undefined;
  private closedFlag = false;

  push(content: SDKUserMessage['message']['content']): void {
    if (this.closedFlag) return;
    const m: SDKUserMessage = {
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content },
      origin: { kind: 'channel', server: 'inloop' },
    };
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = undefined;
      w({ value: m, done: false });
    } else this.queue.push(m);
  }

  close(): void {
    this.closedFlag = true;
    this.waiting?.({ value: undefined, done: true });
    this.waiting = undefined;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const v = this.queue.shift();
        if (v) return Promise.resolve({ value: v, done: false });
        if (this.closedFlag) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => {
          this.waiting = r;
        });
      },
    };
  }
}

/** Runs workers on the Agent SDK, through the one runtime every session uses (ADR-001). */
export class ClaudeWorkerRunner<T> implements WorkerRunner<T> {
  constructor(private runtime: AgentRuntime = new ClaudeAgentRuntime()) {}

  start(req: WorkerRequest<T>): WorkerHandle<T> {
    const started = Date.now();
    const abort = new AbortController();
    const input = new WorkerInput();
    let q: Query | undefined;
    let usage: WorkerUsage = { costUsd: 0, turns: 0 };
    let settle!: (o: WorkerOutcome<T>) => void;
    let settled = false;
    const done = new Promise<WorkerOutcome<T>>((r) => {
      settle = (o) => {
        if (settled) return;
        settled = true;
        r(o);
      };
    });
    let expediting = false;
    const stop = () => {
      input.close();
      abort.abort();
      try {
        q?.close();
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      settle({
        status: 'failed',
        why: 'timeout',
        message: `no answer in ${Math.round(req.timeoutMs / 1000)} s`,
        usage,
        ms: Date.now() - started,
      });
      stop();
    }, req.timeoutMs);
    timer.unref?.();

    input.push(req.first);
    const running = this.runtime
      .run({
        trace: req.trace,
        prompt: input,
        options: { ...req.options, abortController: abort },
        meta: req.meta,
        onQuery: (x) => {
          q = x;
        },
        onMessage: (m) => {
          if (m.type !== 'result') return;
          usage = { costUsd: m.total_cost_usd, turns: m.num_turns };
          const raw = m.subtype === 'success' ? m.structured_output : undefined;
          // An interrupted turn ends without the result: the "answer now" message is next.
          if (raw === undefined && expediting) {
            expediting = false;
            return;
          }
          input.close();
          if (raw === undefined) {
            settle({
              status: 'failed',
              why:
                m.subtype === 'error_max_turns' || m.subtype === 'error_max_budget_usd'
                  ? 'limit'
                  : 'error',
              message: m.subtype === 'success' ? 'no structured result' : m.subtype,
              usage,
              ms: Date.now() - started,
            });
            return;
          }
          const c = req.check(raw);
          settle(
            c.ok
              ? { status: 'done', result: c.result, usage, ms: Date.now() - started }
              : {
                  status: 'failed',
                  why: 'invalid',
                  message: c.why,
                  usage,
                  ms: Date.now() - started,
                },
          );
        },
      })
      .then((outcome) => {
        settle({
          status: 'failed',
          why: 'error',
          message: outcome.errors.join('; ') || outcome.subtype,
          usage: { costUsd: outcome.totalCostUsd, turns: outcome.numTurns },
          ms: Date.now() - started,
        });
      })
      .catch((err: Error) => {
        settle({
          status: 'failed',
          why: 'error',
          message: err.message,
          usage,
          ms: Date.now() - started,
        });
      })
      .finally(() => clearTimeout(timer));

    let stopping: Promise<void> | undefined;
    const closed = done.then(
      () =>
        (stopping ??= Promise.race([
          running.then(() => undefined),
          new Promise<void>((r) => setTimeout(r, SHUTDOWN_MS).unref?.()),
        ])),
    );

    return {
      done,
      closed,
      cancel: () => {
        settle({ status: 'cancelled', usage, ms: Date.now() - started });
        stop();
      },
      expedite: () => {
        if (settled || !q) return false;
        expediting = true;
        void q.interrupt().catch(() => undefined);
        input.push(EXPEDITE_TEXT);
        return true;
      },
    };
  }
}

/**
 * A worker that answers after a set time without any model: for tests, the bench and the
 * evals (`--worker fake:<ms>`), so timing and the awkward cases can be checked for free.
 * `fail` fails after the delay; `hang` never answers (the timeout ends it).
 */
export class FakeWorkerRunner<T> implements WorkerRunner<T> {
  /** Every request, for tests. */
  readonly requests: WorkerRequest<T>[] = [];

  constructor(
    private opts: {
      ms: number;
      outcome?: 'done' | 'fail' | 'hang';
      /** The answer for a request (the bench's canned results). */
      answer: (req: WorkerRequest<T>) => unknown;
      /** The usage each fake job reports (default none). */
      usage?: WorkerUsage;
    },
  ) {}

  start(req: WorkerRequest<T>): WorkerHandle<T> {
    this.requests.push(req);
    const started = Date.now();
    const usage = this.opts.usage ?? { costUsd: 0, turns: 0 };
    let settle!: (o: WorkerOutcome<T>) => void;
    let settled = false;
    const done = new Promise<WorkerOutcome<T>>((r) => {
      settle = (o) => {
        if (settled) return;
        settled = true;
        clearTimeout(answerTimer);
        clearTimeout(timeout);
        r(o);
      };
    });
    const answer = () => {
      if (this.opts.outcome === 'fail') {
        settle({
          status: 'failed',
          why: 'error',
          message: 'fake failure',
          usage,
          ms: Date.now() - started,
        });
        return;
      }
      const c = req.check(this.opts.answer(req));
      settle(
        c.ok
          ? { status: 'done', result: c.result, usage, ms: Date.now() - started }
          : { status: 'failed', why: 'invalid', message: c.why, usage, ms: Date.now() - started },
      );
    };
    const answerTimer = this.opts.outcome === 'hang' ? undefined : setTimeout(answer, this.opts.ms);
    const timeout = setTimeout(
      () =>
        settle({
          status: 'failed',
          why: 'timeout',
          message: 'no answer in time',
          usage,
          ms: Date.now() - started,
        }),
      req.timeoutMs,
    );
    return {
      done,
      closed: done.then(() => undefined),
      cancel: () => settle({ status: 'cancelled', usage, ms: Date.now() - started }),
      expedite: () => {
        if (settled) return false;
        clearTimeout(answerTimer);
        setTimeout(answer, Math.min(this.opts.ms, 50));
        return true;
      },
    };
  }
}

/** Parses `fake:<ms>`, `fake:fail` or `fake:hang` (the bench's and evals' `--worker`). */
export function parseFakeWorker(
  spec: string,
): { ms: number; outcome: 'done' | 'fail' | 'hang' } | undefined {
  const m = spec.match(/^fake:(\d+|fail|hang)(?::(\d+))?$/);
  if (!m) return undefined;
  if (m[1] === 'fail') return { ms: Number(m[2] ?? 1000), outcome: 'fail' };
  if (m[1] === 'hang') return { ms: 0, outcome: 'hang' };
  return { ms: Number(m[1]), outcome: 'done' };
}
