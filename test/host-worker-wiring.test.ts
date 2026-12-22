import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { JobView, UiEvent } from '../src/app/shared/ipc.js';
import { chipFor, elapsed, mergeJob } from '../src/app/shared/job-chip.js';
import { ConfigSchema } from '../src/core/config.js';
import { cannedAnswer } from '../src/core/evals/fake-jobs.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import { DELIVERY, HANDOFF_LINES, HANDOFF_PARKED } from '../src/core/meeting/delivery.js';
import { formatHostReport, meetingReport } from '../src/core/meeting/host-report.js';
import { type HostContext, hostTools, type MeetingState } from '../src/core/meeting/host-tools.js';
import { fileJob } from '../src/core/meeting/job-files.js';
import { JobSupervisor } from '../src/core/meeting/job-supervisor.js';
import { MeetingJobs } from '../src/core/meeting/meeting-jobs.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import { checkWorkerResult, type WorkerResult } from '../src/core/meeting/worker-result.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { WorkerHandle, WorkerOutcome, WorkerRunner } from '../src/core/runtime/worker.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, PHONE_METHODS, PhoneJob, parseEnvelope } from '../src/phone/protocol.js';
import { AppChannel } from '../src/service/app-channel.js';
import { jobsNotice } from '../src/service/notices.js';
import { testTrace, tmp } from './helpers.js';

/** A runner whose jobs finish when the test says. */
class Manual implements WorkerRunner<WorkerResult> {
  finish: ((o: WorkerOutcome<WorkerResult>) => void)[] = [];
  start(): WorkerHandle<WorkerResult> {
    let r!: (o: WorkerOutcome<WorkerResult>) => void;
    const done = new Promise<WorkerOutcome<WorkerResult>>((x) => {
      r = x;
    });
    this.finish.push(r);
    return {
      done,
      closed: done.then(() => undefined),
      cancel: () => r({ status: 'cancelled', usage: { costUsd: 0, turns: 0 }, ms: 0 }),
      expedite: () => true,
    };
  }
  answer(n: number, patch: Partial<WorkerResult> = {}) {
    const c = checkWorkerResult(cannedAnswer('q', () => patch));
    if (c.ok)
      this.finish[n]!({ status: 'done', result: c.result, usage: { costUsd: 0, turns: 1 }, ms: 5 });
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('the host’s job tools (ADR-093)', () => {
  const script = {
    meetingId: 'mtg_x',
    kind: 'review',
    prepStatus: 'ready',
    author: 'model',
    segments: [
      {
        id: 'spend',
        title: 'Spend more on Instagram?',
        say: '',
        stage: {
          kind: 'decision',
          question: 'Spend more on Instagram, or fix cancellations first?',
          options: [
            { id: 'A', label: 'Spend more on Instagram' },
            { id: 'B', label: 'Fix cancellations first' },
          ],
        },
      },
    ],
  } as unknown as MeetingScript;

  async function setup() {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('jobs', home)).withTrace(trace);
    const person = new ScriptedPerson([], ['A'], []);
    const state: MeetingState = {
      phase: 'review',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map([['L3', 'What does one customer cost on Instagram?']]),
      liveEdits: new Map(),
      pins: new Map(),
      turn: { said: 'I think about fifty pounds.' },
      shown: [],
      presented: new Set(),
      asks: new Map(),
    };
    const runner = new Manual();
    const supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { fiveHourMax: 2, weekMax: 2 },
    });
    const spoken: string[] = [];
    const jobs = new MeetingJobs({
      store,
      config: ConfigSchema.parse({}),
      supervisor,
      trace,
      meetingId: 'mtg_x',
      meetingRunId: trace.runId,
      channel: person,
      hostBusy: () => true,
      tellHost: () => undefined,
      transcript: () => undefined,
      context: () => ({ stage: 'the memo', transcript: [], role: 'board' }),
      now: () => ({}),
      tickMs: 1e9,
    });
    const ctx: HostContext = {
      store,
      trace,
      channel: person,
      meetingId: 'mtg_x',
      state,
      script,
      jobs,
      sayLine: (w) => spoken.push(w),
    };
    const tools = hostTools(ctx);
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.find((x) => x.name === name)!;
      const r = (await t.handler({ reason: 'test', ...args } as never, {} as never)) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: r.content[0]!.text, error: Boolean(r.isError) };
    };
    return { call, state, spoken, runner, jobs, store, person };
  }

  it('look_into: the app says the hand-off, the host may only hand back, and what it said first is checked', async () => {
    const { call, state, spoken, runner, jobs } = await setup();
    const r = await call('look_into', {
      question: 'What does one customer cost on Instagram?',
      need: 'parallel',
      line_id: 'L3',
    });
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/don't say one or answer it yourself/);
    expect(HANDOFF_LINES).toContain(spoken[0]);
    // From here in this reply: one handing-back question, nothing else (ADR-049's rule).
    expect(state.turn.presented?.asks).toBe(false);
    const job = jobs.jobs()[0]!;
    expect(job.personSaid).toBe('What does one customer cost on Instagram?');
    expect(job.hostSaid).toBe('I think about fifty pounds.');
    expect(runner.finish).toHaveLength(1);
  });

  it('a pick on a card for an open question answers the question too', async () => {
    const { call, store } = await setup();
    const q = store.addQuestion('Spend more, or fix cancellations?', 'mtg_w');
    const card = script.segments[0]!;
    const id = card.id;
    card.id = q.id;
    try {
      expect((await call('ask_decision', { segment_id: q.id })).error).toBe(false);
    } finally {
      card.id = id;
    }
    expect(store.questions().find((x) => x.id === q.id)).toMatchObject({
      status: 'done',
      attrs: { answer: 'Spend more on Instagram' },
    });
  });

  it('look_into for a decision parks it; ask_decision waits unless they decide anyway', async () => {
    const { call, spoken, state } = await setup();
    await call('look_into', {
      question: 'What does each channel cost per customer?',
      need: 'decision',
      decision_id: 'spend',
    });
    expect(HANDOFF_PARKED).toContain(spoken[0]);
    // In the same reply, nothing else goes up after the hand-off (ADR-049).
    expect((await call('ask_decision', { segment_id: 'spend' })).text).toMatch(/^Not shown/);
    // The next reply.
    state.turn = {};
    const refused = await call('ask_decision', { segment_id: 'spend' });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/^Parked/);
    const anyway = await call('ask_decision', { segment_id: 'spend', decide_anyway: true });
    expect(anyway.error).toBe(false);
    expect(anyway.text).toMatch(/chose A/);
  });

  it('look_into "later" runs nothing and notes it for the builder', async () => {
    const { call, store, runner } = await setup();
    const r = await call('look_into', {
      question: 'Redo the menu photos in natural light',
      need: 'later',
    });
    expect(r.text).toMatch(/Noted for after the meeting/);
    expect(runner.finish).toHaveLength(0);
    expect(store.questions().some((q) => q.attrs.kind === 'later')).toBe(true);
  });

  it('check_pending reports, share_result says the answer word for word, cancel_job stops one', async () => {
    const { call, runner, person, state } = await setup();
    await call('look_into', {
      question: 'What does one customer cost on Instagram?',
      need: 'parallel',
    });
    expect((await call('check_pending', {})).text).toMatch(/Claude is looking/);
    expect((await call('share_result', {})).text).toMatch(/Not back yet/);
    runner.answer(0, { topic: 'cost per customer', spoken: 'About £74 each on Instagram.' });
    await settle();
    expect((await call('check_pending', {})).text).toMatch(/back \(cost per customer\)/);
    state.turn = {};
    const shared = await call('share_result', {});
    expect(shared.text).toMatch(/word for word/);
    expect(person.said.at(-1)).toBe(
      "Claude's back on the cost per customer question. About £74 each on Instagram.",
    );
    // After it, the host's own words are held to one handing-back question.
    expect(state.turn.presented?.words).toMatch(/About £74/);
    await call('look_into', {
      question: 'Is there a cheaper packaging supplier near Leeds?',
      need: 'parallel',
    });
    expect((await call('cancel_job', {})).text).toMatch(/Cancelled/);
    expect((await call('cancel_job', {})).error).toBe(true);
  });

  it('an answer back and not said is offered before the read-back, once', async () => {
    const { call, runner, state, jobs } = await setup();
    await call('look_into', {
      question: 'What does one customer cost on Instagram?',
      need: 'parallel',
    });
    runner.answer(0, { topic: 'cost per customer', spoken: 'About £74 each on Instagram.' });
    await settle();
    state.phase = 'close';
    state.facts.planUpdated = true;
    const first = await call('request_confirmation', { summary: 'Next: the memo.' });
    expect(first.error).toBe(true);
    expect(first.text).toMatch(/Claude's answer on the cost per customer question .* is back/);
    // Told once: the next read-back goes ahead (here the scripted person gives no answer).
    expect((await call('request_confirmation', { summary: 'Next: the memo.' })).text).not.toMatch(
      /Claude's answer/,
    );
    // An answer the host was already told about with a turn (and offered) isn't pressed again.
    await call('look_into', {
      question: 'Is there a cheaper packaging supplier?',
      need: 'parallel',
    });
    runner.answer(1, { topic: 'packaging supplier', spoken: 'Two near Leeds.' });
    await settle();
    expect(jobs.noteForTurn()).toMatch(/packaging supplier/);
    expect((await call('request_confirmation', { summary: 'Next: the memo.' })).text).not.toMatch(
      /Claude's answer/,
    );
  });
});

describe('the app channel: floor, chip and saying an answer (ADR-094)', () => {
  const preview = {} as LivePreview;

  it('reports the floor from what the window says and what it knows', () => {
    const ch = new AppChannel(
      () => undefined,
      preview,
      { speak: async () => undefined },
      undefined,
      true,
    );
    expect(ch.floor()).toMatchObject({
      speaking: false,
      personTalking: false,
      card: false,
      away: false,
    });
    ch.setFloor('hearing');
    expect(ch.floor().personTalking).toBe(true);
    ch.setFloor('listening');
    expect(ch.floor().personTalking).toBe(false);
    void ch.choose('Logo?', [
      { id: 'A', label: 'One' },
      { id: 'B', label: 'Two' },
    ]);
    expect(ch.floor().card).toBe(true);
  });

  it('says an answer, and holds it if the person starts talking as it would sound', async () => {
    const spoken: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      preview,
      {
        speak: async (t: string, _s?: AbortSignal, o?: { onStart?: () => void }) => {
          o?.onStart?.();
          spoken.push(t);
        },
      },
      undefined,
      true,
    );
    const r = await ch.sayAnswer(
      ["Claude's back on the logo question.", 'The vector file prints best.'],
      () => true,
      'job_abc123',
    );
    expect(r).toEqual({
      heard: "Claude's back on the logo question. The vector file prints best.",
      complete: true,
    });
    expect(spoken).toHaveLength(2);
    let talking = false;
    const held = ch.sayAnswer(['Another answer.'], () => !talking, 'job_def456');
    talking = true;
    expect(await held).toMatchObject({ held: true });
    expect(spoken).toHaveLength(2);
    // The chat's line for it is taken back.
    expect(events.at(-1)).toMatchObject({ type: 'host-cut', said: '' });
  });

  it('a phone meeting waits for the phone to say it played the answer', async () => {
    const ch = new AppChannel(
      () => undefined,
      preview,
      undefined,
      undefined,
      false,
      'classic',
      true,
    );
    const view = { id: 'job_abc123', question: 'q', state: 'saying', since: 1, rev: 3 } as JobView;
    ch.job(view);
    const saying = ch.sayAnswer(['Claude’s back.', 'Answer.'], () => true, 'job_abc123');
    await settle();
    expect(ch.floor().speaking).toBe(true);
    expect(ch.jobCall({ id: 'job_abc123', action: 'heard' })).toMatchObject({
      ok: true,
      job: view,
    });
    expect(await saying).toMatchObject({ complete: true });
    expect(ch.jobs().jobs).toEqual([view]);
  });

  it('with the meeting’s jobs: an answer said unasked on a clear floor, and held if they start talking', async () => {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('jobs-app', home)).withTrace(trace);
    const spoken: string[] = [];
    const ch = new AppChannel(
      () => undefined,
      preview,
      {
        speak: async (t: string, _s?: AbortSignal, o?: { onStart?: () => void }) => {
          o?.onStart?.();
          spoken.push(t);
        },
      },
      undefined,
      true,
    );
    const runner = new Manual();
    const supervisor = new JobSupervisor({
      runner,
      file: fileJob,
      limits: { fiveHourMax: 2, weekMax: 2 },
    });
    const jobs = new MeetingJobs({
      store,
      config: ConfigSchema.parse({}),
      supervisor,
      trace,
      meetingId: 'mtg_x',
      meetingRunId: trace.runId,
      channel: ch,
      hostBusy: () => false,
      tellHost: () => undefined,
      transcript: () => undefined,
      context: () => ({ stage: 'the site', transcript: [], role: 'report' }),
      now: () => ({}),
      tickMs: 1e9,
    });
    const quiet = DELIVERY.quietMs;
    DELIVERY.quietMs = 0;
    try {
      jobs.request({
        question: 'Do other bakeries put hours at the top?',
        why: 'w',
        need: 'parallel',
      });
      // The person is talking when it comes back: it waits.
      ch.setFloor('hearing');
      runner.answer(0, { topic: 'hours at the top', spoken: 'Most do, near the address.' });
      await settle();
      expect(spoken).toEqual([]);
      // They stop: the next look says it, past its own queued sentences.
      ch.setFloor('listening');
      await jobs.tick();
      expect(spoken).toEqual([
        "Claude's back on the hours at the top question.",
        'Most do, near the address.',
      ]);
      expect(jobs.jobs()[0]!.state).toBe('said');
    } finally {
      DELIVERY.quietMs = quiet;
    }
  });

  it('passes Tell me and Cancel to the meeting', () => {
    const ch = new AppChannel(() => undefined, preview, undefined, undefined, false);
    const got: string[] = [];
    ch.onJobAction((id, a) => got.push(`${a} ${id}`));
    ch.jobCall({ id: 'job_abc123', action: 'tell' });
    ch.jobCall({ id: 'job_abc123', action: 'cancel' });
    ch.jobCall({ id: 'job_abc123', action: 'seen', rev: 2 });
    expect(got).toEqual(['tell job_abc123', 'cancel job_abc123']);
  });
});

describe('the phone side of jobs (ADR-095)', () => {
  const fixture = (name: string) =>
    JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'ios', 'Fixtures', `${name}.json`), 'utf8'),
    );

  it('the fixtures parse, and every job in them is a PhoneJob', () => {
    for (const f of [
      'events-jobs',
      'call-meeting-job',
      'call-meeting-jobs',
      'result-meeting-jobs',
      'call-meeting-floor',
    ])
      expect(parseEnvelope(fixture(f)), f).not.toBeNull();
    const ev = fixture('events-jobs').body.events as { job: unknown }[];
    for (const e of ev) expect(PhoneJob.safeParse(e.job).success).toBe(true);
    expect(PHONE_METHODS).toEqual(
      expect.arrayContaining(['meeting:job', 'meeting:jobs', 'meeting:floor']),
    );
  });

  it('resends a job event until a phone says it showed that revision', async () => {
    const calls: unknown[][] = [];
    const service = {
      call: async (method: string, args: unknown[]) => {
        calls.push([method, ...args]);
        return { ok: true };
      },
      inMeeting: true,
      liveMeeting: () => undefined,
      summary: async (name: string) => ({ name }),
    };
    const hub = new PhoneHub({
      service: service as never,
      ledger: new CommandLedger(join(tmp(), 'l.json')),
      coalesceMs: 1,
    });
    const sent: unknown[] = [];
    hub.subscribe((env) => {
      if (env.body.kind === 'events') sent.push(...env.body.events);
    });
    const job = { id: 'job_abc123', question: 'q', state: 'working', since: 1, rev: 2 } as JobView;
    hub.publish({ type: 'job', job });
    hub.flush();
    expect(sent).toHaveLength(1);
    // The acknowledgement for that revision stops the resends.
    const ack = await hub.handle(
      envelope('phone', {
        kind: 'call',
        method: 'meeting:job',
        args: [{ id: 'job_abc123', action: 'seen', rev: 2 }],
      }),
    );
    expect(ack.body).toMatchObject({ kind: 'result', ok: true });
    expect(calls[0]?.[0]).toBe('meeting:job');
    hub.close();
  });
});

describe('the chip (ADR-093)', () => {
  const v = (
    id: string,
    state: JobView['state'],
    rev: number,
    more: Partial<JobView> = {},
  ): JobView => ({ id, question: `q ${id}`, state, since: 0, rev, ...more });

  it('keeps the newest revision of each job', () => {
    let jobs = mergeJob([], v('job_a11111', 'working', 2));
    jobs = mergeJob(jobs, v('job_a11111', 'ready', 3));
    jobs = mergeJob(jobs, v('job_a11111', 'working', 2));
    expect(jobs).toEqual([v('job_a11111', 'ready', 3)]);
  });

  it('shows what matters: being said, then ready, then the newest working, then a failure briefly', () => {
    expect(chipFor([], 0)).toBeUndefined();
    const working = chipFor([v('job_a11111', 'working', 1)], 42_000);
    expect(working).toMatchObject({
      title: 'Claude is looking into',
      elapsed: '0:42',
      tell: true,
      cancel: true,
    });
    expect(
      chipFor([v('job_a11111', 'working', 1), v('job_b11111', 'ready', 1, { topic: 'logo' })], 0),
    ).toMatchObject({ title: "Claude's answer is ready", detail: 'logo', more: 1 });
    expect(chipFor([v('job_a11111', 'failed', 1, { endedAt: 0 })], 1000)?.tone).toBe('failed');
    expect(chipFor([v('job_a11111', 'failed', 1, { endedAt: 0 })], 10_000)).toBeUndefined();
    expect(chipFor([v('job_a11111', 'said', 4)], 0)).toBeUndefined();
    expect(elapsed(0, 65_000)).toBe('1:05');
  });

  it('a notification for what finished after the meeting', () => {
    expect(jobsNotice('crumb', 'Crumb and Co', 2)).toMatchObject({
      id: 'jobs:crumb',
      body: expect.stringMatching(/2 questions/),
    });
  });
});

describe('host-report (ADR-096)', () => {
  it('measures first words, hand-offs, time to answer and delivery wait from a trace', () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 10, 2, 9, 0, 0, ms)).toISOString();
    const e = (ms: number, type: string, data: unknown): TraceEvent => ({
      v: 1,
      seq: 0,
      ts: at(ms),
      run_id: 'run_x',
      role: 'host',
      meeting_id: 'mtg_x',
      type,
      data,
    });
    const events = [
      e(0, 'run.start', { model: 'claude-haiku-5-5' }),
      e(100, 'input', { id: 'm1', source: 'user', text: 'What does it cost?' }),
      e(2100, 'tool.call', {
        tool_use_id: 't',
        name: 'mcp__host__look_into',
        input: {},
        reason_source: 'arg',
      }),
      e(2200, 'job.requested', { job: 'job_a11111', question: 'q', need: 'parallel', why: 'w' }),
      e(2300, 'transcript.line', {
        line_id: 'handoff',
        speaker: 'host',
        text: "I'll have Claude look into that.",
      }),
      e(9000, 'input', { id: 'm2', source: 'user', text: 'Next.' }),
      e(19_000, 'assistant.text', { text: 'Here is the menu.' }),
      e(40_000, 'job.done', {
        job: 'job_a11111',
        ms: 37_000,
        since_asked_ms: 37_800,
        confidence: 'likely',
        sources: 1,
        topic: 't',
        cost_usd: 0.08,
        turns: 4,
      }),
      e(43_000, 'job.delivered', {
        job: 'job_a11111',
        how: 'spoken',
        wait_ms: 3000,
        since_asked_ms: 40_800,
        via: 'idle',
      }),
      e(50_000, 'run.end', {
        subtype: 'success',
        is_error: false,
        num_turns: 3,
        total_cost_usd: 0.02,
        duration_ms: 50_000,
        permission_denials: 0,
      }),
    ];
    const r = meetingReport('crumb', events)!;
    expect(r.turns).toBe(2);
    expect(r.firstWords).toEqual([2200, 10_000]);
    expect(r.toolFirst).toBe(1);
    expect(r.slowTurns).toBe(1);
    expect(r.jobs).toMatchObject({
      requested: 1,
      done: 1,
      spoken: 1,
      answerMs: [37_800],
      deliveryMs: [3000],
      undelivered: [],
    });
    expect(r.jobs.workerUsd).toBeCloseTo(0.08);
    const table = formatHostReport([r]);
    expect(table).toMatch(/\| 1 \(50%\) \|/);
    expect(table).toMatch(/turn\(s\) over 8 s/);
  });
});
