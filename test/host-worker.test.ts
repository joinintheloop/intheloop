import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { cannedAnswer, fakeJobs } from '../src/core/evals/fake-jobs.js';
import { canonicalize } from '../src/core/guards/paths.js';
import {
  deliveryLines,
  FAILURE_LINE,
  HANDOFF_LINES,
  HANDOFF_PARKED,
  mayDeliver,
  pickReady,
  promisesNothing,
  refusedLine,
  stillLine,
} from '../src/core/meeting/delivery.js';
import { ANSWERS_FILE, fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor, reconcileJobs } from '../src/core/meeting/job-supervisor.js';
import {
  admit,
  canMove,
  JobBook,
  type JobRecord,
  type jobView,
  sameQuestion,
  WORKER_LIMITS,
} from '../src/core/meeting/jobs.js';
import { type JobChannel, MeetingJobs, workerTools } from '../src/core/meeting/meeting-jobs.js';
import { speechSentences } from '../src/core/meeting/speech-stream.js';
import { checkWorkerResult, type WorkerResult } from '../src/core/meeting/worker-result.js';
import { gitInit } from '../src/core/project/git.js';
import { ProjectStore } from '../src/core/project/store.js';
import type {
  WorkerHandle,
  WorkerOutcome,
  WorkerRequest,
  WorkerRunner,
} from '../src/core/runtime/worker.js';
import { parseFakeWorker } from '../src/core/runtime/worker.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tmp } from './helpers.js';

/**
 * The host-and-worker meeting (ADR-093, ADR-094): the races, deterministically. A manual worker
 * runner finishes each job exactly when a test says, so "a result arrives mid-turn", "cancel
 * races completion" and the rest happen in a known order, not by timing.
 */

class ManualRunner implements WorkerRunner<WorkerResult> {
  started: {
    req: WorkerRequest<WorkerResult>;
    finish: (o: WorkerOutcome<WorkerResult>) => void;
    cancelled: boolean;
  }[] = [];
  start(req: WorkerRequest<WorkerResult>): WorkerHandle<WorkerResult> {
    let settle!: (o: WorkerOutcome<WorkerResult>) => void;
    let done = false;
    const p = new Promise<WorkerOutcome<WorkerResult>>((r) => {
      settle = (o) => {
        if (done) return;
        done = true;
        r(o);
      };
    });
    const entry = { req, finish: settle, cancelled: false };
    this.started.push(entry);
    return {
      done: p,
      closed: p.then(() => undefined),
      cancel: () => {
        entry.cancelled = true;
        settle({ status: 'cancelled', usage: { costUsd: 0, turns: 0 }, ms: 1 });
      },
      expedite: () => true,
    };
  }
  /** Finishes the nth started job with an answer. */
  answer(n: number, patch: Partial<WorkerResult> = {}) {
    const e = this.started[n]!;
    const c = checkWorkerResult(cannedAnswer('the question', () => patch));
    if (!c.ok) throw new Error(c.why);
    e.finish({ status: 'done', result: c.result, usage: { costUsd: 0.05, turns: 3 }, ms: 1000 });
  }
  fail(n: number) {
    this.started[n]!.finish({
      status: 'failed',
      why: 'timeout',
      message: 'no answer in 180 s',
      usage: { costUsd: 0.02, turns: 5 },
      ms: 180_000,
    });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

async function project(): Promise<{
  store: ProjectStore;
  trace: TraceWriter;
  events: TraceEvent[];
}> {
  const dir = tmp('inloop-jobs-');
  await gitInit(dir);
  const trace = new TraceWriter({
    dir: join(dir, 'runs'),
    runId: 'run_meeting1',
    role: 'host',
    meetingId: 'mtg_one',
  });
  const events: TraceEvent[] = [];
  trace.onEvent((e) => events.push(e));
  const store = new ProjectStore(dir, trace);
  store.write('plan.md', '# Plan\n');
  return { store, trace, events };
}

/** A channel with a floor the test sets, that records what it says. */
class FloorChannel implements JobChannel {
  readonly kind = 'voice' as const;
  readonly mode = 'live' as const;
  said: string[] = [];
  views: ReturnType<typeof jobView>[] = [];
  f = {
    speaking: false,
    personTalking: false,
    card: false,
    quietMs: 10_000,
    movedMs: 10_000,
    away: false,
  };
  /** What the next sayAnswer does: play through, get cut after n sentences, or be held. */
  next: { cutAfter?: number; hold?: boolean } = {};
  private action?: (id: string, a: 'tell' | 'cancel') => void;
  job(v: ReturnType<typeof jobView>) {
    this.views.push(v);
  }
  onJobAction(fn: (id: string, a: 'tell' | 'cancel') => void) {
    this.action = fn;
  }
  madeWay = 0;
  /** False: a phone meeting, where Claude's voice can't be stopped from here. */
  canMakeWay = true;
  makeWay() {
    if (!this.canMakeWay) return false;
    this.madeWay++;
    this.f.speaking = false;
    return true;
  }
  tap(id: string, a: 'tell' | 'cancel') {
    this.action?.(id, a);
  }
  floor() {
    return this.f;
  }
  async sayAnswer(lines: string[], guard: () => boolean) {
    // The recheck right before the first sound.
    if (this.next.hold || !guard()) {
      this.next = {};
      return { heard: '', complete: false, held: true };
    }
    const all = lines.join(' ');
    if (this.next.cutAfter !== undefined) {
      // Cut after n sentences, as the voice would be.
      const heard = lines
        .flatMap((l) => speechSentences(l))
        .slice(0, this.next.cutAfter)
        .join(' ');
      this.next = {};
      this.said.push(heard);
      return { heard, complete: false };
    }
    this.said.push(all);
    return { heard: all, complete: true };
  }
  async say(text: string) {
    this.said.push(text);
  }
  async nextTurn() {
    return null;
  }
  async show() {}
  async choose() {
    return { ok: false as const, error: 'none' };
  }
  async confirm() {
    return { ok: false as const, error: 'none' };
  }
  async rate() {
    return null;
  }
  note() {}
}

const config = ConfigSchema.parse({});

function meeting(
  store: ProjectStore,
  trace: TraceWriter,
  supervisor: JobSupervisor,
  opts: { busy?: () => boolean } = {},
) {
  const channel = new FloorChannel();
  const told: string[] = [];
  const transcript: string[] = [];
  const jobs = new MeetingJobs({
    store,
    config,
    supervisor,
    trace,
    meetingId: 'mtg_one',
    meetingRunId: 'run_meeting1',
    channel: channel as unknown as ConstructorParameters<typeof MeetingJobs>[0]['channel'],
    hostBusy: opts.busy ?? (() => false),
    tellHost: (t) => told.push(t),
    transcript: (l) => transcript.push(l),
    context: () => ({ stage: 'the board memo', transcript, role: 'board (mode advise)' }),
    now: () => ({ stage: 'the board memo' }),
    random: () => 0,
    // No timer: each test ticks by hand, so the order is the test's.
    tickMs: 1e9,
  });
  return { channel, jobs, told, transcript };
}

const ask = (
  jobs: MeetingJobs,
  question: string,
  more: Partial<Parameters<MeetingJobs['request']>[0]> = {},
) => jobs.request({ question, why: 'not in the plan or on stage', need: 'parallel', ...more });

describe('worker results (ADR-093)', () => {
  it('drops a sentence that only announces a list, so the list itself is said', () => {
    const r = checkWorkerResult({
      ...cannedAnswer('q'),
      spoken: 'Three things. Prices wait on Maya. The gallery has no receipt. Hours are unchecked.',
    });
    expect(r.ok && r.result.spoken).toBe('Prices wait on Maya. The gallery has no receipt.');
    const short = checkWorkerResult({ ...cannedAnswer('q'), spoken: 'Not yet. It needs prices.' });
    expect(short.ok && short.result.spoken).toBe('Not yet. It needs prices.');
  });

  it('keeps two plain sentences to say, and moves the rest to the detail', () => {
    const r = checkWorkerResult({
      ...cannedAnswer('q'),
      spoken: '**Instagram** cost £74 per customer. The newsletter cost nothing. Ten came from it.',
    });
    expect(r.ok && r.result.spoken).toBe(
      'Instagram cost £74 per customer. The newsletter cost nothing.',
    );
    expect(r.ok && r.result.detail.startsWith('Ten came from it.')).toBe(true);
    expect(r.ok && r.trimmed).toBe(true);
  });

  it('refuses a result that isn’t the schema', () => {
    expect(checkWorkerResult({ spoken: 'yes' }).ok).toBe(false);
    expect(checkWorkerResult({ ...cannedAnswer('q'), confidence: 'certain' }).ok).toBe(false);
  });

  it('parses fake worker specs for the bench and evals', () => {
    expect(parseFakeWorker('fake:2000')).toEqual({ ms: 2000, outcome: 'done' });
    expect(parseFakeWorker('fake:fail')).toEqual({ ms: 1000, outcome: 'fail' });
    expect(parseFakeWorker('fake:hang')).toEqual({ ms: 0, outcome: 'hang' });
    expect(parseFakeWorker('real')).toBeUndefined();
  });
});

describe('job records and the usage gate', () => {
  it('only allows the moves in the state machine', () => {
    expect(canMove('running', 'ready')).toBe(true);
    expect(canMove('said', 'ready')).toBe(false);
    expect(canMove('cancelled', 'ready')).toBe(false);
    expect(canMove('saying', 'ready')).toBe(true);
  });

  it('gates new jobs on both plan windows and the meeting cap', () => {
    const at = '2026-11-02T00:00:00Z';
    expect(admit(WORKER_LIMITS, 'subscription', undefined, 0)).toEqual({ ok: true });
    expect(
      admit(
        WORKER_LIMITS,
        'subscription',
        { fiveHour: { utilization: 0.5 }, week: { utilization: 0.84 }, at },
        0,
      ),
    ).toEqual({ ok: true });
    expect(
      admit(
        WORKER_LIMITS,
        'subscription',
        { fiveHour: { utilization: 0.5 }, week: { utilization: 0.86 }, at },
        0,
      ),
    ).toMatchObject({ ok: false, why: 'usage', window: 'week' });
    expect(
      admit(WORKER_LIMITS, 'subscription', { fiveHour: { utilization: 0.72 }, at }, 0),
    ).toMatchObject({ ok: false, why: 'usage', window: '5-hour' });
    expect(admit(WORKER_LIMITS, 'subscription', undefined, 4)).toMatchObject({
      ok: false,
      why: 'cap',
    });
    // On an API key the windows don't apply; the cap does.
    expect(admit(WORKER_LIMITS, 'api', { week: { utilization: 0.99 }, at }, 0)).toEqual({
      ok: true,
    });
    expect(admit({ ...WORKER_LIMITS, perMeeting: 0 }, 'api', undefined, 0)).toEqual({
      ok: false,
      why: 'off',
    });
  });

  it('knows the same question asked again', () => {
    expect(
      sameQuestion(
        'What does one customer cost on Instagram?',
        'how much is an Instagram customer costing me',
      ),
    ).toBe(true);
    expect(sameQuestion('Instagram customer cost', 'newsletter customer cost')).toBe(false);
  });
});

describe('the app’s own lines', () => {
  it('names Claude and promises nothing about what or when', () => {
    for (const l of [...HANDOFF_LINES, ...HANDOFF_PARKED]) {
      expect(l).toMatch(/Claude/);
      expect(promisesNothing(l)).toBe(true);
    }
    for (const l of [
      refusedLine('usage'),
      refusedLine('cap'),
      refusedLine('off'),
      FAILURE_LINE,
      stillLine({ question: 'the logo' }),
    ])
      expect(promisesNothing(l)).toBe(true);
    // The design's old status line promised an outcome (Codex review, point 3).
    expect(promisesNothing("Still digging; we'll have it before we wrap.")).toBe(false);
  });

  it('says whose answer it is, a correction up front, and picks up a cut answer where it was cut', () => {
    const base = {
      v: 1,
      id: 'job_abc123',
      meetingId: 'm',
      meetingRunId: 'r',
      question: 'What does a customer cost?',
      why: 'w',
      need: 'parallel',
      state: 'ready',
      pid: 1,
      at: { requested: '' },
      rev: 1,
      result: {
        ...cannedAnswer('q'),
        topic: 'cost per customer',
        spoken: 'About £74 each. The newsletter cost nothing.',
        by: { kind: 'claude-worker', model: 'm' },
      },
    } as JobRecord;
    expect(deliveryLines(base)).toEqual({
      lead: "Claude's back on the cost per customer question.",
      body: 'About £74 each. The newsletter cost nothing.',
    });
    // A long topic is said as it is, not as "the … question".
    const long = {
      ...base,
      result: { ...base.result!, topic: 'online ordering for a small bakery' },
    };
    expect(deliveryLines(long).lead).toBe("Claude's back on online ordering for a small bakery.");
    const corrected = {
      ...base,
      result: { ...base.result!, corrects_host: 'It isn’t £50, as I said.' },
    };
    expect(deliveryLines(corrected).lead).toMatch(/^A correction from Claude/);
    expect(deliveryLines(corrected).body).toMatch(/^It isn’t £50/);
    const cut = { ...base, delivery: { attempts: 1, interrupted: true, heard: 'About £74 each.' } };
    expect(deliveryLines(cut)).toEqual({
      lead: "The rest of Claude's answer on the cost per customer question:",
      body: 'The newsletter cost nothing.',
    });
  });

  it('"go on" after a cut never says the opening lead-in again (ADR-100)', () => {
    const base = {
      v: 1,
      id: 'job_abc123',
      meetingId: 'm',
      meetingRunId: 'r',
      question: 'What are the hours?',
      why: 'w',
      need: 'parallel',
      state: 'ready',
      pid: 1,
      at: { requested: '' },
      rev: 1,
      result: {
        ...cannedAnswer('q'),
        topic: 'hours',
        spoken: 'Most open at *seven*. Sunday is shorter.',
        by: { kind: 'claude-worker', model: 'm' },
      },
    } as JobRecord;
    // Cut during the lead-in (the host lab cuts after the first sentence): none of the answer
    // was heard, so all of it is said, but not as if from the start.
    const leadOnly = { ...base, delivery: { attempts: 1, interrupted: true, heard: '' } };
    expect(deliveryLines(leadOnly)).toEqual({
      lead: 'Picking up where I was on the hours question:',
      body: 'Most open at *seven*. Sunday is shorter.',
    });
    // What was heard is the voice's plain-speech form: it still lines up with the answer.
    const plain = {
      ...base,
      delivery: { attempts: 1, interrupted: true, heard: 'Most open at seven.' },
    };
    expect(deliveryLines(plain).body).toBe('Sunday is shorter.');
    // A correction cut after its first sentence picks up after it, not from the start.
    const corrected = {
      ...base,
      result: { ...base.result!, corrects_host: 'It isn’t eight, as I said.' },
      delivery: { attempts: 1, interrupted: true, heard: 'It isn’t eight, as I said.' },
    };
    expect(deliveryLines(corrected)).toEqual({
      lead: "The rest of Claude's answer on the hours question:",
      body: 'Most open at *seven*. Sunday is shorter.',
    });
  });

  it('an answer the host just offered waits for their reply, not a short pause (ADR-100)', () => {
    const clear = {
      hostBusy: false,
      speaking: false,
      personTalking: false,
      card: false,
      quietMs: 3000,
      movedMs: 5000,
    };
    const offered = { delivery: { attempts: 0, offered: true } };
    expect(mayDeliver(clear, { delivery: { attempts: 0 } }).ok).toBe(true);
    expect(mayDeliver(clear, offered)).toEqual({
      ok: false,
      why: 'offered, waiting for their reply',
    });
    expect(mayDeliver({ ...clear, quietMs: 10_000 }, offered).ok).toBe(true);
  });

  it('waits for conversational permission, not just silence', () => {
    const clear = {
      hostBusy: false,
      speaking: false,
      personTalking: false,
      card: false,
      quietMs: 5000,
      movedMs: 5000,
    };
    expect(mayDeliver(clear).ok).toBe(true);
    expect(mayDeliver({ ...clear, card: true }).ok).toBe(false);
    expect(mayDeliver({ ...clear, personTalking: true }).ok).toBe(false);
    expect(mayDeliver({ ...clear, movedMs: 500 }).ok).toBe(false);
    expect(mayDeliver({ ...clear, quietMs: 800 }).ok).toBe(false);
    expect(mayDeliver({ ...clear, hostBusy: true }).ok).toBe(false);
  });

  it('says the most relevant answer first, not the oldest', () => {
    const job = (id: string, q: string, at: string, more: Partial<JobRecord> = {}) =>
      ({ id, question: q, at: { requested: at }, need: 'parallel', ...more }) as JobRecord;
    const old = job('job_old111', 'Is there a cheaper packaging supplier?', '1');
    const logo = job('job_logo11', 'Which logo file prints best?', '2');
    expect(pickReady([old, logo], { stage: 'the logo options' })?.id).toBe('job_logo11');
    expect(pickReady([old, logo], {})?.id).toBe('job_old111');
    const parked = job('job_park11', 'What does it cost?', '3', {
      need: 'decision',
      decision: 'price',
    });
    expect(pickReady([old, logo, parked], { stage: 'the logo', parked: ['price'] })?.id).toBe(
      'job_park11',
    );
  });
});

describe('a meeting’s background jobs, race by race', () => {
  let runner: ManualRunner;
  let supervisor: JobSupervisor;
  beforeEach(() => {
    runner = new ManualRunner();
    supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { fiveHourMax: 2, weekMax: 2 },
    });
  });

  it('searches but opens no pages when a folder is shared with the loop (#272)', () => {
    expect(workerTools(true, true)).toEqual(['Read', 'Glob', 'Grep', 'WebSearch']);
    expect(workerTools(true, false)).toContain('WebFetch');
    expect(workerTools(false, false)).toEqual(['Read', 'Glob', 'Grep']);
  });

  it('writes the question down before the worker starts, and says the hand-off at once', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    expect(r.say).toMatch(/Claude/);
    const rec = new JobBook(store.dir).get(r.job!.id)!;
    expect(rec.question).toBe('What does one customer cost on Instagram?');
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['job.requested', 'job.started']),
    );
    expect(events.findIndex((e) => e.type === 'job.requested')).toBeLessThan(
      events.findIndex((e) => e.type === 'job.started'),
    );
    expect(channel.views.at(-1)).toMatchObject({ state: 'working', question: rec.question });
    // The worker is read-only: its tools and guard say so.
    const req = runner.started[0]!.req;
    expect(req.options.tools).toEqual(['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']);
    expect(req.options.outputFormat?.type).toBe('json_schema');
    expect(req.options.settings).toBeUndefined();
    // The guard lets the SDK's StructuredOutput tool through (the answer itself), and nothing
    // that writes. Denied, every real worker failed with "no structured result".
    const guard = req.options.hooks?.PreToolUse?.[0]?.hooks[0];
    const call = (tool_name: string, tool_input: unknown) =>
      guard!(
        { hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 't' } as never,
        't',
        { signal: new AbortController().signal },
      );
    expect(await call('StructuredOutput', { topic: 'x' })).toEqual({});
    expect(JSON.stringify(await call('Write', { file_path: 'x.md' }))).toMatch(/deny/);
    expect(JSON.stringify(await call('Bash', { command: 'ls' }))).toMatch(/deny/);
    // A Grep or Glob rooted at the loop passes the guard (it sees only the base path), so the
    // deny rules are what keep its matches out of .env, .git and .inloop, as for the builder.
    expect(JSON.stringify(await call('Grep', { pattern: 'KEY', path: store.dir }))).toBe('{}');
    const real = canonicalize(store.dir);
    expect(req.options.disallowedTools).toEqual(
      expect.arrayContaining([
        `Read(/${real}/.env*)`,
        `Read(/${real}/**/.env*)`,
        `Read(/${real}/.git/**)`,
        `Read(/${real}/.inloop/**)`,
      ]),
    );
    // A correction only for what the host said first: with nothing said, it's dropped.
    const out = { ...cannedAnswer('x'), corrects_host: 'The task is marked done but broken.' };
    const plain = req.check(out);
    expect(plain.ok && plain.result.corrects_host).toBeFalsy();
    ask(jobs, 'Is the gallery page done?', { hostSaid: 'Yes, the gallery is done.' });
    runner.answer(0);
    await settle();
    const said = runner.started[1]!.req.check(out);
    expect(said.ok && said.result.corrects_host).toBe('The task is marked done but broken.');
  });

  it('runs one worker at a time and asks again the same question only once', async () => {
    const { store, trace } = await project();
    const { jobs } = meeting(store, trace, supervisor);
    const a = ask(jobs, 'What does one customer cost on Instagram?');
    const again = ask(jobs, 'how much is one Instagram customer costing me?');
    expect(again.job?.id).toBe(a.job?.id);
    expect(again.say).toBeUndefined();
    expect(again.tell).toMatch(/already looking/);
    const b = ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    expect(runner.started).toHaveLength(1);
    expect(new JobBook(store.dir).get(b.job!.id)!.state).toBe('queued');
    runner.answer(0);
    await settle();
    expect(runner.started).toHaveLength(2);
  });

  it('a result arriving mid-turn waits, is offered with the next turn, then said when the floor clears', async () => {
    const { store, trace, events } = await project();
    let busy = true;
    const { jobs, channel } = meeting(store, trace, supervisor, { busy: () => busy });
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    runner.answer(0, { spoken: 'About £74 each on Instagram.', topic: 'cost per customer' });
    await settle();
    await jobs.tick();
    expect(channel.said).toEqual([]);
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('ready');
    expect(channel.views.at(-1)?.state).toBe('ready');
    // The person's next turn is the natural point: the host is told, once.
    expect(jobs.noteForTurn()).toMatch(/is back, not said yet/);
    expect(jobs.noteForTurn()).toBe('');
    busy = false;
    await jobs.tick();
    expect(channel.said).toEqual([
      "Claude's back on the cost per customer question. About £74 each on Instagram.",
    ]);
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('said');
    expect(events.find((e) => e.type === 'job.delivered')?.data).toMatchObject({
      how: 'spoken',
      via: 'idle',
    });
  });

  it('never talks over the person, a card, or a move just made', async () => {
    const { store, trace } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    ask(jobs, 'What does one customer cost on Instagram?');
    runner.answer(0);
    channel.f.card = true;
    await settle();
    await jobs.tick();
    channel.f.card = false;
    channel.f.personTalking = true;
    await jobs.tick();
    channel.f.personTalking = false;
    channel.f.movedMs = 100;
    await jobs.tick();
    expect(channel.said).toEqual([]);
    channel.f.movedMs = 10_000;
    await jobs.tick();
    expect(channel.said).toHaveLength(1);
  });

  it('holds an answer back when the person starts talking just as it would sound', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    // The floor is clear when the answer lands, but they start talking as it would sound.
    channel.next = { hold: true };
    runner.answer(0);
    await settle();
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('ready');
    expect(events.some((e) => e.type === 'job.held')).toBe(true);
    await jobs.tick();
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('said');
  });

  it('keeps an answer cut off part-way, and picks it up where it was cut', async () => {
    const { store, trace } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    // Cut after the lead-in and the answer's first sentence.
    channel.next = { cutAfter: 2 };
    runner.answer(0, {
      spoken: 'About £74 each on Instagram. The newsletter cost nothing.',
      topic: 'cost per customer',
    });
    await settle();
    const after = new JobBook(store.dir).get(r.job!.id)!;
    expect(after.state).toBe('ready');
    expect(after.delivery?.interrupted).toBe(true);
    // It's offered again with the next turn, and said from where it was cut.
    expect(jobs.noteForTurn()).toMatch(/cut off part-way/);
    await jobs.tick();
    expect(channel.said.at(-1)).toMatch(
      /^The rest of Claude's answer on the cost per customer question:/,
    );
  });

  it('"go on" after a cut in the lead-in carries on, and the trace says it resumed (ADR-100)', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What are the bakery hours?');
    // They talk over it after its first sentence, the lead-in, as the host lab's person does.
    channel.next = { cutAfter: 1 };
    runner.answer(0, { spoken: 'Most open at seven. Sunday is shorter.', topic: 'hours' });
    await settle();
    expect(channel.said).toEqual(["Claude's back on the hours question."]);
    // "Go on": the host calls share_result.
    const shared = await jobs.share(r.job!.id);
    expect(shared.ok).toBe(true);
    expect(channel.said.at(-1)).toBe(
      'Picking up where I was on the hours question: Most open at seven. Sunday is shorter.',
    );
    const after = new JobBook(store.dir).get(r.job!.id)!;
    expect(after.state).toBe('said');
    expect(after.delivery?.resumed).toBe(true);
    expect(events.filter((e) => e.type === 'job.delivered').at(-1)?.data).toMatchObject({
      how: 'spoken',
      via: 'host',
      resumed: true,
    });
  });

  it('after the host offers an answer, a short pause is not a yes (ADR-100)', async () => {
    const { store, trace } = await project();
    let busy = true;
    const { jobs, channel } = meeting(store, trace, supervisor, { busy: () => busy });
    const r = ask(jobs, 'What are the bakery hours?');
    runner.answer(0, { spoken: 'Most open at seven.', topic: 'hours' });
    await settle();
    // Back while the host was busy: it's offered with their turn ("Want it now?").
    expect(jobs.noteForTurn()).toMatch(/Want it now\?/);
    busy = false;
    // Three seconds of quiet after the offer: still theirs to answer.
    channel.f.quietMs = 3000;
    await jobs.tick();
    expect(channel.said).toEqual([]);
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('ready');
    // A long quiet: the app goes ahead.
    channel.f.quietMs = 10_000;
    await jobs.tick();
    expect(channel.said).toEqual(["Claude's back on the hours question. Most open at seven."]);
  });

  it('an answer cut off twice is left in the chat, not said a third time', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    channel.next = { cutAfter: 1 };
    runner.answer(0, { spoken: 'About £74 each on Instagram. The newsletter cost nothing.' });
    await settle();
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('ready');
    channel.next = { cutAfter: 1 };
    await jobs.tick();
    const after = new JobBook(store.dir).get(r.job!.id)!;
    expect(after.state).toBe('said');
    expect(after.delivery?.how).toBe('chat');
    expect(events.filter((e) => e.type === 'job.delivered').at(-1)?.data).toMatchObject({
      how: 'chat',
    });
    await jobs.tick();
    expect(channel.said).toHaveLength(2);
  });

  it('parks a decision that waits on an answer, and brings it back when the answer is said', async () => {
    const { store, trace } = await project();
    const { jobs, told } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does each channel cost per customer?', {
      need: 'decision',
      decision: 'spend-more-on-instagram',
    });
    expect(r.say).toMatch(/hold/);
    expect(jobs.parkedFor('spend-more-on-instagram', false)).toMatch(/^Parked/);
    expect(jobs.stateLines().join('\n')).toMatch(/parked decisions/);
    runner.answer(0);
    await settle();
    await jobs.tick();
    expect(jobs.parkedFor('spend-more-on-instagram', false)).toBeUndefined();
    expect(told.at(-1)).toMatch(/was parked for it: ask it now/);
  });

  it('a late answer to a decision already taken reopens it once, instead of being dropped', async () => {
    const { store, trace } = await project();
    const { jobs, told, channel } = meeting(store, trace, supervisor);
    ask(jobs, 'What does each channel cost per customer?', {
      need: 'decision',
      decision: 'spend-more-on-instagram',
    });
    // The person decides anyway.
    expect(jobs.parkedFor('spend-more-on-instagram', true)).toBeUndefined();
    runner.answer(0);
    await settle();
    await jobs.tick();
    expect(channel.said.at(-1)).toMatch(/which you've already decided/);
    expect(told.at(-1)).toMatch(/came after they decided/);
    expect(jobs.takeReopen('spend-more-on-instagram')).toBe(true);
    expect(jobs.takeReopen('spend-more-on-instagram')).toBe(false);
  });

  it('several answers back: one at a time, the parked one first', async () => {
    const { store, trace } = await project();
    supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { concurrent: 3, fiveHourMax: 2, weekMax: 2 },
    });
    const { jobs, channel } = meeting(store, trace, supervisor);
    ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    ask(jobs, 'What does each channel cost per customer?', {
      need: 'decision',
      decision: 'channel',
    });
    // Both land while a card is up; the parked decision's answer goes first once it's gone.
    channel.f.card = true;
    runner.answer(0, { topic: 'packaging suppliers' });
    runner.answer(1, { topic: 'cost per customer' });
    await settle();
    expect(channel.said).toEqual([]);
    channel.f.card = false;
    await jobs.tick();
    expect(channel.said).toHaveLength(1);
    expect(channel.said[0]).toMatch(/cost per customer/);
    await jobs.tick();
    expect(channel.said[1]).toMatch(/packaging suppliers/);
  });

  it('cancel racing completion: whichever lands first wins, and the other changes nothing', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    // Cancel first, then the worker's answer lands.
    const a = ask(jobs, 'What does one customer cost on Instagram?');
    expect(jobs.cancel(undefined, 'voice')?.state).toBe('cancelled');
    runner.answer(0);
    await settle();
    expect(new JobBook(store.dir).get(a.job!.id)!.state).toBe('cancelled');
    expect(runner.started[0]!.cancelled).toBe(true);
    // Answer first, then a cancel tap: the answer not yet said is dropped, nothing is filed.
    const b = ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    await settle();
    runner.answer(1);
    channel.f.card = true;
    await settle();
    channel.tap(b.job!.id, 'cancel');
    expect(new JobBook(store.dir).get(b.job!.id)!.state).toBe('cancelled');
    // And a cancel after it was said is refused.
    expect(jobs.cancel(b.job!.id, 'voice')).toBeNull();
    expect(events.filter((e) => e.type === 'job.cancelled')).toHaveLength(2);
    const qs = existsSync(store.path('questions.md'))
      ? readFileSync(store.path('questions.md'), 'utf8')
      : '';
    expect(qs).not.toMatch(/Instagram|packaging/);
  });

  it('a failure is said once at a clear moment, and noted as a question', async () => {
    const { store, trace } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    runner.fail(0);
    await settle();
    await jobs.tick();
    expect(channel.said).toEqual([FAILURE_LINE]);
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('filed');
    expect(
      store.questions().some((q) => q.text.includes('packaging') && q.attrs.by === 'claude'),
    ).toBe(true);
  });

  it('the meeting ends first: a ready answer is filed now, a running one when it finishes, under the builder’s lock', async () => {
    const { store, trace, events } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const a = ask(jobs, 'What does one customer cost on Instagram?');
    const b = ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    // Back while they're deciding something, and the meeting ends before it can be said.
    channel.f.card = true;
    runner.answer(0, { topic: 'cost per customer', spoken: 'About £74 each.' });
    await settle();
    const closed = jobs.close();
    expect(closed.pending).toBe(1);
    expect(new JobBook(store.dir).get(a.job!.id)!.state).toBe('filed');
    const q = store.questions().find((x) => x.attrs.job === a.job!.id)!;
    // Claude's answer, with where it came from, never the person's answer.
    expect(q).toMatchObject({ status: 'todo', attrs: { by: 'claude', claude: 'About £74 each.' } });
    expect(readFileSync(store.path(ANSWERS_FILE('mtg_one')), 'utf8')).toMatch(/after the meeting/);
    // The second job starts, finishes after the meeting, and is filed and committed by itself.
    await settle();
    runner.answer(1, { topic: 'packaging suppliers' });
    await supervisor.idle(2000);
    for (let i = 0; i < 40 && new JobBook(store.dir).get(b.job!.id)!.state !== 'filed'; i++)
      await new Promise((r) => setTimeout(r, 25));
    const rec = new JobBook(store.dir).get(b.job!.id)!;
    expect(rec.state).toBe('filed');
    expect(rec.published?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(
      events.some(
        (e) => e.type === 'job.delivered' && (e.data as { after_meeting?: boolean }).after_meeting,
      ),
    ).toBe(true);
  });

  it('after a restart, a job left running is filed as lost, and a finished one as answered', async () => {
    const { store } = await project();
    const book = new JobBook(store.dir);
    const lost = book.create({
      meetingId: 'mtg_old',
      meetingRunId: 'run_old',
      question: 'What does the newsletter cost?',
      why: 'w',
      need: 'parallel',
    });
    book.transition(lost.id, 'running');
    // Recorded by another process that has gone.
    book.update(lost.id, () => ({ pid: 999_999 }));
    const done = book.create({
      meetingId: 'mtg_old',
      meetingRunId: 'run_old',
      question: 'Which logo prints best?',
      why: 'w',
      need: 'parallel',
    });
    book.transition(done.id, 'running');
    book.transition(done.id, 'ready', () => ({
      result: { ...cannedAnswer('logo'), by: { kind: 'claude-worker', model: 'm' } },
    }));
    const r = reconcileJobs(book, store, fileJob, () => false);
    expect(r.filed.map((j) => j.id).sort()).toEqual([lost.id, done.id].sort());
    expect(book.get(lost.id)!.state).toBe('filed');
    expect(store.questions().find((q) => q.attrs.job === lost.id)?.attrs.note).toMatch(
      /app stopped/,
    );
    expect(store.questions().find((q) => q.attrs.job === done.id)?.attrs.claude).toBeTruthy();
    // Run again: nothing more to do.
    expect(reconcileJobs(book, store, fileJob, () => false).filed).toEqual([]);
  });

  it('refuses a job when the plan is nearly used up, says why, and notes the question', async () => {
    const { store, trace } = await project();
    supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { perMeeting: 1, fiveHourMax: 2, weekMax: 2 },
    });
    const { jobs } = meeting(store, trace, supervisor);
    ask(jobs, 'What does one customer cost on Instagram?');
    const r = ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    expect(r.job).toBeUndefined();
    expect(r.say).toBe(refusedLine('cap'));
    expect(r.tell).toMatch(/Not handed to Claude/);
    expect(store.questions().some((q) => q.text.includes('packaging'))).toBe(true);
    expect(runner.started).toHaveLength(1);
  });

  it('a slow job gets one status line, at a clear moment', async () => {
    const { store, trace } = await project();
    supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { slowMs: 0, fiveHourMax: 2, weekMax: 2 },
    });
    const { jobs, channel } = meeting(store, trace, supervisor);
    ask(jobs, 'Is there a cheaper packaging supplier near Leeds?');
    await jobs.tick();
    await jobs.tick();
    expect(channel.said).toEqual([
      stillLine({ question: 'Is there a cheaper packaging supplier near Leeds?' }),
    ]);
  });

  it('a tap on Tell me says a ready answer as soon as Claude’s voice is free', async () => {
    const { store, trace } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    runner.answer(0);
    // Not a clear floor for an unasked answer (just moved), but they asked.
    channel.f.movedMs = 0;
    await settle();
    channel.tap(r.job!.id, 'tell');
    await settle();
    expect(channel.said).toHaveLength(1);
  });

  it('a tap on Tell me cuts in on what Claude is saying, at once', async () => {
    const { store, trace } = await project();
    let busy = false;
    const { jobs, channel } = meeting(store, trace, supervisor, { busy: () => busy });
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    await settle();
    const before = channel.said.length;
    // Claude is mid-reply: an unasked answer would wait, a tap doesn't.
    channel.f.speaking = true;
    busy = true;
    runner.answer(0);
    await settle();
    await jobs.tick();
    expect(channel.said).toHaveLength(before);
    channel.tap(r.job!.id, 'tell');
    await settle();
    expect(channel.madeWay).toBe(1);
    expect(channel.said).toHaveLength(before + 1);
  });

  it('a tap while Claude is still looking: said the moment it is back, over Claude, never over the person', async () => {
    const { store, trace } = await project();
    let busy = true;
    const { jobs, channel } = meeting(store, trace, supervisor, { busy: () => busy });
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    await settle();
    const before = channel.said.length;
    channel.tap(r.job!.id, 'tell');
    await settle();
    expect(channel.views.at(-1)?.note).toBe('Getting what it has so far…');
    channel.f.speaking = true;
    channel.f.personTalking = true;
    runner.answer(0);
    await settle();
    await jobs.tick();
    expect(channel.said).toHaveLength(before);
    channel.f.personTalking = false;
    await jobs.tick();
    expect(channel.madeWay).toBe(1);
    expect(channel.said).toHaveLength(before + 1);
    busy = false;
  });

  it('where Claude can’t be stopped (the phone), a tapped answer waits for a clear floor', async () => {
    const { store, trace } = await project();
    let busy = true;
    const { jobs, channel } = meeting(store, trace, supervisor, { busy: () => busy });
    channel.canMakeWay = false;
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    await settle();
    const before = channel.said.length;
    channel.tap(r.job!.id, 'tell');
    channel.f.speaking = true;
    runner.answer(0);
    await settle();
    await jobs.tick();
    expect(channel.said).toHaveLength(before);
    channel.f.speaking = false;
    busy = false;
    await jobs.tick();
    expect(channel.said).toHaveLength(before + 1);
  });

  it('a tapped answer held because they started talking is still asked for', async () => {
    const { store, trace } = await project();
    const { jobs, channel } = meeting(store, trace, supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    channel.f.movedMs = 0;
    runner.answer(0);
    await settle();
    const before = channel.said.length;
    channel.next = { hold: true };
    channel.tap(r.job!.id, 'tell');
    await settle();
    expect(channel.said).toHaveLength(before);
    // Not a clear floor for an unasked answer, but the request stands.
    await jobs.tick();
    expect(channel.said).toHaveLength(before + 1);
  });
});

describe('fake workers for the bench and evals', () => {
  it('answer after their delay, and can fail', async () => {
    const { store, trace } = await project();
    const ok = fakeJobs('fake:10');
    const { jobs, channel } = meeting(store, trace, ok.supervisor);
    const r = ask(jobs, 'What does one customer cost on Instagram?');
    await ok.supervisor.idle(1000);
    await settle();
    // With the floor clear, it was said as soon as it was back.
    expect(new JobBook(store.dir).get(r.job!.id)!.state).toBe('said');
    expect(channel.said[0]).toMatch(/stand-in answer/);
    const bad = fakeJobs('fake:fail:10');
    const m2 = meeting(store, trace, bad.supervisor);
    const f = ask(m2.jobs, 'Is there a cheaper packaging supplier near Leeds?');
    await bad.supervisor.idle(1000);
    await settle();
    // Said as a failure at once (the floor is clear), and noted for after the meeting.
    expect(new JobBook(store.dir).get(f.job!.id)!.state).toBe('filed');
    expect(m2.channel.said).toEqual([FAILURE_LINE]);
  });
});
