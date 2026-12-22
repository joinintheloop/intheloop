import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { denyRules, guardHook } from '../guards/hooks.js';
import { canonicalize } from '../guards/paths.js';
import { charterForPrompt } from '../project/charter.js';
import { sharedFoldersContext, sharedReadRoots } from '../project/folders.js';
import type { ProjectStore } from '../project/store.js';
import type { WorkerRequest } from '../runtime/worker.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import { billingMode, lastPlanUsage } from '../usage.js';
import type { Channel } from './channels.js';
import {
  aboutTopic,
  deliveryLines,
  FAILURE_LINE,
  type FloorView,
  HandoffPicker,
  mayDeliver,
  pickReady,
  refusedLine,
  stillLine,
} from './delivery.js';
import { fileJob } from './job-files.js';
import type { JobSupervisor } from './job-supervisor.js';
import {
  admit,
  JobBook,
  type JobNeed,
  type JobRecord,
  jobView,
  sameQuestion,
  WORKING,
} from './jobs.js';
import { plainSpeech } from './plain-speech.js';
import { endsWithQuestion } from './repeats.js';
import { checkWorkerResult, type WorkerResult, workerJsonSchema } from './worker-result.js';

/**
 * A meeting's side of its background jobs (ADR-093, ADR-094): asking for them, the chip, and
 * saying what comes back at the right moment. The supervisor runs them and owns them past the
 * meeting; this decides what the person hears.
 *
 * The rules, in short:
 * - The hand-off line is the app's, said at once; the host doesn't say its own or answer.
 * - An answer is said by the app, word for word, after a lead-in that says whose it is. Never by
 *   the host. It's said unasked only when the floor is clear (nobody talking, nothing queued, no
 *   card up, nothing moved just now) and checked again as its sound starts; otherwise the host
 *   offers it at the person's next turn, and they can say or tap "tell me" any time.
 * - Cut off part-way, it isn't lost: it's ready again, and picks up where it was cut.
 * - A decision that waits on an answer is parked until it's back. An answer that comes after the
 *   person decided anyway is still said, as information, and the decision may be asked again.
 * - The meeting ending first: what's back is filed, what's still running is filed when done.
 */

/** What a meeting's channel can do for jobs; all optional (a recorded transcript has none). */
export interface JobChannel {
  /** The chip, on every screen. */
  job?(view: ReturnType<typeof jobView>): void;
  /** The person tapped Tell me or Cancel on the chip. */
  onJobAction?(fn: (id: string, action: 'tell' | 'cancel') => void): void;
  /** What's happening on the floor now, from real signals (ADR-071). */
  floor?(): Omit<FloorView, 'hostBusy'>;
  /**
   * Says an answer's lines, checking `guard` again right before the first sound; resolves with
   * what was heard. `held`: not started (the guard said no). Absent: plain `say`.
   */
  sayAnswer?(
    lines: string[],
    guard: () => boolean,
    job: string,
  ): Promise<{ heard: string; complete: boolean; held?: boolean }>;
  /**
   * The person tapped Tell me: whatever Claude is saying stops so the answer is said now, and
   * the rest of that reply isn't said (as with Stop). False (or absent): it can't be stopped
   * from here (the phone is doing the talking), so the answer waits its turn.
   */
  makeWay?(): boolean;
}

/** Times an answer starts to be said before it's left in the chat. */
export const MAX_ATTEMPTS = 2;

export interface MeetingJobsDeps {
  store: ProjectStore;
  config: Config;
  supervisor: JobSupervisor;
  trace: TraceWriter;
  meetingId: string;
  meetingRunId: string;
  channel: Channel & JobChannel;
  /** Whether the host is writing a reply (or a message waits for it). */
  hostBusy: () => boolean;
  /** Pushes an app message to the host (a parked decision's answer is back). */
  tellHost: (text: string) => void;
  /** Adds a line to the transcript. */
  transcript: (line: string) => void;
  /** The meeting as it is now, for the worker's context. */
  context: () => {
    stage: string;
    stageText?: string;
    transcript: string[];
    role: string;
    images?: { id: string; mediaType: 'image/jpeg' | 'image/png'; data: string }[];
  };
  /** What's on stage and the person's last line, to say the most relevant answer first. */
  now: () => { stage?: string; lastLine?: string };
  random?: () => number;
  /** How often the floor is checked while an answer waits (ms). */
  tickMs?: number;
}

/**
 * What the worker may use. With a shared folder in reach it searches but doesn't open pages: a
 * hostile page could ask it to put a shared file's words in the next address it opens (#272).
 */
export function workerTools(web: boolean, sharing: boolean): string[] {
  const online = sharing ? ['WebSearch'] : ['WebSearch', 'WebFetch'];
  return ['Read', 'Glob', 'Grep', ...(web ? online : [])];
}

export class MeetingJobs {
  readonly book: JobBook;
  private ids: string[] = [];
  /** Decisions parked for a job's answer: decision key → job id. */
  readonly parked = new Map<string, string>();
  /** Decisions decided before their job's answer came: may be asked once more. */
  readonly reopen = new Set<string>();
  private handoff: HandoffPicker;
  private timer: NodeJS.Timeout | undefined;
  private delivering = false;
  private closed = false;
  /** Said by the app since the host's last turn: told with its next one, once. */
  private news: string[] = [];
  /** Jobs whose readiness the host has been told about with a person's turn. */
  private told = new Set<string>();
  /** Jobs the person asked to hear as soon as they're back. */
  private wanted = new Set<string>();
  /** Of those, the ones asked for by a tap: said the moment they're back, over Claude's voice. */
  private tapped = new Set<string>();
  /** Ready answers the host was stopped for before its read-back (once each). */
  private readBack = new Set<string>();

  constructor(private d: MeetingJobsDeps) {
    this.book = new JobBook(d.store.dir);
    this.handoff = new HandoffPicker(d.random);
    d.supervisor.attach(d.meetingId, (e) => {
      if (this.closed) return;
      this.show(e.job);
      if (e.type === 'ready' || e.type === 'failed') this.kick();
      if (e.type === 'slow') this.kick();
    });
    d.channel.onJobAction?.((id, action) => {
      if (!this.ids.includes(id)) return;
      if (action === 'cancel') this.cancel(id, 'tap');
      else void this.tellNow(id, 'tap');
    });
  }

  private get limits() {
    return this.d.supervisor.limits;
  }

  jobs(): JobRecord[] {
    return this.ids.map((id) => this.book.get(id)).filter((j): j is JobRecord => Boolean(j));
  }

  private show(job: JobRecord, extra: { line?: string; note?: string } = {}): void {
    this.d.channel.job?.(jobView(job, extra));
  }

  // ── asking ────────────────────────────────────────────────────────────────────────────────

  /**
   * The host hands a question over. Returns the line the app says for it (the hand-off, or why
   * it couldn't), and what the host is told.
   */
  request(input: {
    question: string;
    why: string;
    need: JobNeed;
    decision?: string;
    lineId?: string;
    personSaid?: string;
    hostSaid?: string;
  }): { say?: string; tell: string; job?: JobRecord } {
    const admission = admit(
      this.limits,
      billingMode(this.d.config),
      lastPlanUsage(),
      this.jobs().length,
    );
    const r = this.d.supervisor.request(
      this.book,
      this.d.store,
      { meetingId: this.d.meetingId, meetingRunId: this.d.meetingRunId, ...input },
      {
        trace: this.d.trace,
        model: this.d.config.models.worker,
        request: (job, childRunId) => this.workerRequest(job, childRunId),
      },
      admission,
    );
    if (!r.ok) {
      const q = this.d.store.addQuestion(input.question, this.d.meetingId, {
        by: 'host',
        note:
          r.admission.why === 'usage'
            ? 'not looked into: plan usage was high'
            : 'not looked into in the meeting',
      });
      const why =
        r.admission.why === 'usage'
          ? `plan usage is high (${r.admission.window} window ${Math.round(r.admission.used * 100)}%), and the builder needs the rest`
          : r.admission.why === 'cap'
            ? `this meeting already has ${r.admission.cap} things with Claude`
            : 'background work is off';
      return {
        say: refusedLine(r.admission.why),
        tell: `Not handed to Claude: ${why}. The app told them and noted it for after the meeting (${q.id}). Don't answer it yourself; carry on with the meeting.`,
      };
    }
    const job = r.job;
    if (r.deduped) {
      // The same question again, now for a decision: that decision waits on the job already out.
      if (input.need === 'decision' && input.decision && WORKING.includes(job.state))
        this.parked.set(input.decision, job.id);
      const secs = Math.round((Date.now() - Date.parse(job.at.requested)) / 1000);
      return {
        tell:
          job.state === 'ready'
            ? `Claude already has the answer to that (${job.id}). Call share_result for it now.`
            : `Claude is already looking into that (${job.id}, ${secs} s so far). Say so in a few words; don't hand it over again or answer it yourself.`,
        job,
      };
    }
    this.ids.push(job.id);
    if (job.need === 'decision' && job.decision) this.parked.set(job.decision, job.id);
    this.show(job);
    this.kick();
    return {
      say: this.handoff.pick(job.need === 'decision'),
      tell:
        job.need === 'decision' && job.decision
          ? `Handed to Claude as ${job.id}. The app has said the hand-off line for you, so don't say one or answer it yourself. The decision "${job.decision}" is parked until the answer is back: offer them another topic from the plan in one short question, and don't move the agenda on yourself.`
          : `Handed to Claude as ${job.id}. The app has said the hand-off line for you, so don't say one or answer it yourself. Carry on with the meeting: at most one short question that hands it back to them.`,
      job,
    };
  }

  /** The worker's request, built when its turn comes. */
  private workerRequest(job: JobRecord, childRunId: string): WorkerRequest<WorkerResult> {
    const { store, config } = this.d;
    const trace = new TraceWriter({
      dir: join(store.dir, 'runs'),
      runId: childRunId,
      role: 'worker',
      parentRunId: this.d.meetingRunId,
      meetingId: this.d.meetingId,
    });
    const c = this.d.context();
    // The folders the person shared with the loop: read only, their keys never (ADR-110).
    const readRoots = sharedReadRoots(store.dir);
    const tools = workerTools(config.meeting.workers.web, readRoots.length > 0);
    const options: Options = {
      model: config.models.worker,
      effort: 'medium',
      systemPrompt: loadPrompt('worker.md'),
      tools,
      allowedTools: tools,
      settingSources: [],
      skills: [],
      cwd: store.dir,
      ...(readRoots.length && { additionalDirectories: readRoots }),
      // The same declarative rules as the builder: the guard sees a Grep or Glob's base path and
      // pattern, not each file it matches, so these keep a search rooted at the loop out of
      // `.env`, `.git` and `.inloop`, and a shared folder's keys out of reach (ADR-003, ADR-110).
      // Canonical, as the builder's: the rules are matched against resolved paths.
      disallowedTools: denyRules(canonicalize(store.dir), readRoots),
      persistSession: false,
      permissionMode: 'dontAsk',
      maxTurns: this.limits.maxTurns,
      maxBudgetUsd: this.limits.maxBudgetUsd,
      outputFormat: { type: 'json_schema', schema: workerJsonSchema() },
      hooks: {
        PreToolUse: [
          {
            hooks: [
              // `StructuredOutput` is how the SDK hands back the json_schema answer; it writes
              // nothing. Denied, every real job failed with "no structured result" (host bench
              // with the real worker, 2026-11-02).
              guardHook({
                role: 'worker',
                projectRoot: store.dir,
                allowedTools: [...tools, 'StructuredOutput'],
                readRoots,
                trace,
              }),
            ],
          },
        ],
      },
      env: authEnv(config.auth),
    };
    const text = [
      '<question>',
      job.question,
      '</question>',
      '',
      `Why the host handed it to you: ${job.why}`,
      job.need === 'decision' && job.decision
        ? `A decision waits on your answer: "${job.decision}". Answer what that decision needs.`
        : 'The meeting carries on while you look; your answer is said at the next natural pause.',
      ...(job.personSaid ? [`The person's words: "${job.personSaid}"`] : []),
      ...(job.hostSaid
        ? [
            `Before handing it over, the host said: "${job.hostSaid}". It wasn't checked: if any of it is wrong or unsupported, put it right in corrects_host.`,
          ]
        : []),
      '',
      `On stage now: ${c.stage}`,
      ...(c.stageText ? [`What it says: ${c.stageText.slice(0, 3000)}`] : []),
      `How Claude works with them: ${c.role}`,
      '',
      '<plan.md>',
      store.read('plan.md').trim().slice(0, 6000),
      '</plan.md>',
      ...(charterForPrompt(store.charter())
        ? ['<charter>', charterForPrompt(store.charter()), '</charter>']
        : []),
      ...(store.standard() ? ['<standard>', store.standard(), '</standard>'] : []),
      ...(readRoots.length ? [sharedFoldersContext(readRoots)] : []),
      // The person isn't technical: access to their files is given in the app, never by a command.
      'If the answer involves Claude reading files on their Mac that are outside this loop: they share a folder with the loop (read only) from the loop’s page, under Your folders › Add a folder, or the host can put up a folder picker in the meeting. Never suggest a terminal command, Claude Code, or editing settings.',
      '<meeting-so-far>',
      c.transcript.slice(-40).join('\n'),
      '</meeting-so-far>',
    ].join('\n');
    const images = c.images ?? [];
    return {
      trace,
      options,
      first: images.length
        ? [
            { type: 'text', text },
            ...images.map((i) => ({
              type: 'image' as const,
              source: { type: 'base64' as const, media_type: i.mediaType, data: i.data },
            })),
          ]
        : text,
      meta: {
        model: config.models.worker,
        effort: 'medium',
        authMode: config.auth.mode,
        inputs: { job: job.id, meeting_id: this.d.meetingId, need: job.need },
      },
      // A correction is only for what the host said first: with nothing said, it's dropped, so
      // the app never says "A correction from Claude" about nothing (worker probes, 2026-11-02).
      check: (raw) => {
        const c = checkWorkerResult(raw);
        if (!c.ok || job.hostSaid || !c.result.corrects_host) return c;
        const { corrects_host: _dropped, ...result } = c.result;
        return { ...c, result };
      },
      timeoutMs: this.limits.timeoutMs,
    };
  }

  // ── status, cancel, tell me now ───────────────────────────────────────────────────────────

  /** For `check_pending` and the meeting state: each job in a line. */
  status(): string[] {
    return this.jobs()
      .filter((j) => j.state !== 'cancelled')
      .map((j) => {
        const secs = Math.round((Date.now() - Date.parse(j.at.requested)) / 1000);
        const what =
          j.state === 'queued'
            ? `waiting its turn, ${secs} s`
            : j.state === 'running'
              ? `Claude is looking, ${secs} s so far`
              : j.state === 'ready'
                ? `back (${j.result?.topic}), not said yet${j.delivery?.interrupted ? ': they cut it off part-way' : ''}`
                : j.state === 'saying'
                  ? 'being said now'
                  : j.state === 'said'
                    ? `said: "${j.result?.spoken}"`
                    : j.state === 'failed' || j.state === 'lost'
                      ? "Claude couldn't find it; noted for after"
                      : 'filed for after the meeting';
        const holds =
          j.decision && this.parked.get(j.decision) === j.id ? `; holds "${j.decision}"` : '';
        return `${j.id} "${j.question}": ${what}${holds}`;
      });
  }

  /** The newest job still being worked on, or the one named. */
  private pick(id: string | undefined, states: JobRecord['state'][]): JobRecord | undefined {
    const all = this.jobs().filter((j) => states.includes(j.state));
    return id ? all.find((j) => j.id === id) : all.at(-1);
  }

  cancel(id: string | undefined, by: string): JobRecord | null {
    const j = this.pick(id, [...WORKING, 'ready']);
    if (!j) return null;
    const done = this.d.supervisor.cancel(this.book, j.id, by, this.d.trace);
    if (!done) return null;
    this.unpark(j.id);
    this.show(done);
    return done;
  }

  /**
   * "Tell me now" (a tap, or the host's `check_pending` with `now`): a ready answer is said
   * as soon as Claude's voice is free; a running worker is asked for what it has (best effort).
   */
  async tellNow(id: string | undefined, via: 'tap' | 'asked'): Promise<string> {
    const ready = this.pick(id, ['ready']);
    if (ready) {
      // A tap means now: what Claude is saying stops for it (the owner, Nov 10: "it should
      // immediately interrupt"). The host asking in its own reply doesn't cut itself off.
      if (this.delivering) {
        // Another answer is being said: this one is kept as asked for, and follows it.
        this.wanted.add(ready.id);
        if (via === 'tap') this.tapped.add(ready.id);
        return `Claude's answer on ${aboutTopic(ready.question, ready.result?.topic)} is next, after the one being said.`;
      }
      if (via === 'tap') this.d.channel.makeWay?.();
      void this.deliver(ready, via);
      return `Saying Claude's answer on ${aboutTopic(ready.question, ready.result?.topic)} now.`;
    }
    const running = this.pick(id, ['running']);
    if (running) {
      // Asked for either way: a worker that can't be hurried is still said the moment it's back.
      const hurried = this.d.supervisor.expedite(running.id);
      const now = this.book.update(running.id, (r) => ({
        delivery: { ...(r.delivery ?? { attempts: 0 }), offered: true },
      }));
      this.wanted.add(running.id);
      if (via === 'tap') {
        this.tapped.add(running.id);
        this.show(now ?? running, { note: 'Getting what it has so far…' });
      }
      return hurried
        ? "Asked Claude for what it has so far; it'll be said as soon as it's back."
        : "It can't be hurried, but it'll be said as soon as it's back.";
    }
    const queued = this.pick(id, ['queued']);
    if (queued) return 'It is still waiting its turn behind another question.';
    return 'Nothing is with Claude right now.';
  }

  private unpark(jobId: string): string | undefined {
    for (const [k, v] of this.parked)
      if (v === jobId) {
        this.parked.delete(k);
        return k;
      }
    return undefined;
  }

  /** The parked decision `key` or `question` names, if any. */
  private parkedKey(key: string, question?: string): string | undefined {
    for (const k of this.parked.keys())
      if (k === key || sameQuestion(k, key) || (question && sameQuestion(k, question))) return k;
    return undefined;
  }

  /**
   * `ask_decision` for a parked decision: refused while its job is out, unless the person
   * wants to decide now anyway. Undefined: go ahead.
   */
  parkedFor(key: string, anyway: boolean, question?: string): string | undefined {
    const k = this.parkedKey(key, question);
    if (!k) return undefined;
    const id = this.parked.get(k)!;
    const j = this.book.get(id);
    if (!j || !WORKING.includes(j.state)) return undefined;
    if (anyway) {
      // They decide without it: when it comes, it's said as information, and may reopen this.
      this.book.update(id, (r) => ({
        delivery: { ...(r.delivery ?? { attempts: 0 }), decidedBefore: key },
      }));
      this.parked.delete(k);
      return undefined;
    }
    return `Parked: "${k}" waits on Claude's answer (${id}, still looking). Offer them another topic meanwhile. If they want to decide now anyway, call ask_decision again with decide_anyway: true.`;
  }

  /** A decision decided before its answer came, and the answer may change it: asked once more. */
  takeReopen(key: string, question?: string): boolean {
    for (const k of this.reopen)
      if (k === key || sameQuestion(k, key) || (question && sameQuestion(k, question))) {
        this.reopen.delete(k);
        return true;
      }
    return false;
  }

  // ── what the host is told ──────────────────────────────────────────────────────────────────

  /**
   * Before the close's read-back: answers back and not said yet that the host hasn't been
   * stopped for, so it offers them (and asks any decision they hold) before the recap, instead of
   * calling them "still with Claude" (bench with the real worker, 2026-11-02: an answer landing
   * while the host wrote its recap was missed or called still running). Once per answer, and not
   * for one the host was already told about with a turn.
   */
  readyBeforeReadBack(): string | undefined {
    // Only answers the host hasn't been told about: one it already offered and the person let
    // pass isn't pressed again (an eval ran out of lines when it was).
    const ready = this.jobs().filter(
      (j) => j.state === 'ready' && !this.readBack.has(j.id) && !this.told.has(j.id),
    );
    if (!ready.length) return undefined;
    for (const j of ready) this.readBack.add(j.id);
    const held = ready
      .map((j) => (j.decision && this.parked.get(j.decision) === j.id ? j.decision : undefined))
      .filter(Boolean);
    return `Not read back yet: Claude's answer on ${ready.map((j) => `${aboutTopic(j.question, j.result?.topic)} (${j.id})`).join(' and ')} is back and hasn't been said. Offer it in one line first ("Claude's back on ${aboutTopic(ready[0]!.question, ready[0]!.result?.topic)}. Want it now?"), or share_result if they already asked for it${held.length ? `, and ask the decision it holds (${held.map((h) => `"${h}"`).join(', ')}) once it's said` : ''}. Then call request_confirmation again; the recap doesn't call it "still with Claude".`;
  }

  /** Lines for `<meeting-state>`: what's with Claude, and what the app said since last time. */
  stateLines(): string[] {
    const lines: string[] = [];
    const st = this.status().filter((l) => !/: said: |filed for after/.test(l));
    if (st.length) lines.push(`with Claude (background): ${st.join('; ')}`);
    // Said already: an answer they've heard is one of your sources now, and never offered again
    // (bench, 2026-11-02: the host offered answers the app had already said).
    const said = this.jobs().filter((j) => j.state === 'said' && j.result);
    if (said.length)
      lines.push(
        `Claude's answers they've already heard (use them as a source; don't offer or say them again): ${said.map((j) => `${aboutTopic(j.question, j.result?.topic)}: "${j.result!.spoken}"`).join('; ')}`,
      );
    if (this.parked.size)
      lines.push(
        `parked decisions (waiting on Claude; don't ask them until the answer is back): ${[...this.parked.keys()].map((k) => `"${k}"`).join('; ')}`,
      );
    if (this.reopen.size)
      lines.push(
        `decided before Claude's answer came back (you may ask again once, if the answer changes things): ${[...this.reopen].map((k) => `"${k}"`).join('; ')}`,
      );
    if (this.news.length) {
      lines.push(
        ...this.news.map(
          (n) =>
            `the app just said this to them, word for word, and they heard it: ${n}. It isn't waiting to be shared: don't offer it or say it again.`,
        ),
      );
      this.news = [];
    }
    return lines;
  }

  /**
   * With the person's turn: an answer that's back and hasn't been said is a natural point to
   * offer it, once per answer.
   */
  noteForTurn(): string {
    const ready = this.jobs().filter((j) => j.state === 'ready' && !this.told.has(j.id));
    if (!ready.length) return '';
    for (const j of ready) {
      this.told.add(j.id);
      this.book.update(j.id, (r) => ({
        delivery: { ...(r.delivery ?? { attempts: 0 }), offered: true },
      }));
    }
    const list = ready
      .map(
        (j) =>
          `${aboutTopic(j.question, j.result?.topic)} (${j.id}${j.delivery?.interrupted ? ', cut off part-way' : ''})`,
      )
      .join(' and ');
    return ` (Claude's answer on ${list} is back, not said yet. Answer what they just said first. If they asked for it, call share_result now. Otherwise offer it in one line, for example "Claude's back on ${aboutTopic(ready[0]!.question, ready[0]!.result?.topic)}. Want it now?", and say nothing of what it says: only share_result says it.)`;
  }

  // ── saying it ─────────────────────────────────────────────────────────────────────────────

  private kick(): void {
    if (this.closed) return;
    void this.tick();
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), this.d.tickMs ?? 500);
      this.timer.unref?.();
    }
  }

  private floorView(): FloorView | undefined {
    const f = this.d.channel.floor?.();
    if (!f) return undefined;
    return { ...f, hostBusy: this.d.hostBusy() };
  }

  /** Something may be said unasked: an answer, a failure, a slow job's status. */
  async tick(): Promise<void> {
    if (this.closed || this.delivering) return;
    const jobs = this.jobs();
    const pending = jobs.filter(
      (j) =>
        j.state === 'ready' ||
        ((j.state === 'failed' || j.state === 'lost') && !j.delivery?.failureSaid) ||
        (j.state === 'running' &&
          !j.delivery?.stillSaid &&
          Date.now() - Date.parse(j.at.started ?? j.at.requested) >= this.limits.slowMs),
    );
    if (!pending.length) {
      if (!jobs.some((j) => WORKING.includes(j.state))) this.stopTimer();
      return;
    }
    // Asked for ("tell me now") as soon as Claude's voice is free; otherwise only on a clear floor.
    const wanted = pending.find((j) => j.state === 'ready' && this.wanted.has(j.id));
    const floor = this.floorView();
    if (wanted) {
      if (this.tapped.has(wanted.id)) {
        // Tapped for: said now, over whatever Claude is saying, but never over the person.
        if (floor?.personTalking || this.delivering) return;
        // Where Claude's voice can't be stopped from here (a phone meeting), it waits for a
        // clear floor like any asked-for answer: queued behind a long reply, the phone's
        // "played it" would time out (Codex review, #139).
        const clear = !floor || (!floor.speaking && !floor.hostBusy);
        if (!(this.d.channel.makeWay?.() ?? false) && !clear) return;
        await this.deliver(wanted, 'tap');
        return;
      }
      if (!floor || (!floor.speaking && !floor.hostBusy && !floor.personTalking)) {
        await this.deliver(wanted, 'asked');
      }
      return;
    }
    if (!floor || !mayDeliver(floor).ok) return;
    const ready = pickReady(
      pending.filter((j) => j.state === 'ready' && mayDeliver(floor, j).ok),
      { ...this.d.now(), parked: [...this.parked.keys()] },
    );
    if (ready) {
      await this.deliver(ready, 'idle');
      return;
    }
    const failed = pending.find((j) => j.state === 'failed' || j.state === 'lost');
    if (failed) {
      await this.sayFailure(failed);
      return;
    }
    const slow = pending.find((j) => j.state === 'running');
    if (slow) await this.sayStill(slow);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The floor is still clear, checked again right before the first sound (Codex review, 3). */
  private guard(via: string): () => boolean {
    return () => {
      if (via === 'host') return true;
      const f = this.floorView();
      if (!f) return true;
      // Not `speaking`: by now the answer's own sentences are what's queued.
      if (via === 'idle') return !f.personTalking && !f.card && !f.away && !f.hostBusy;
      return !f.personTalking;
    };
  }

  private async speak(lines: string[], via: string, job: string) {
    const ch = this.d.channel;
    if (ch.sayAnswer) return ch.sayAnswer(lines, this.guard(via), job);
    await ch.say(lines.join(' '));
    return { heard: lines.join(' '), complete: true };
  }

  /**
   * Says a ready answer: the app's lead-in, then the worker's words. `host`: the host called
   * share_result in its reply (the words follow whatever it said first).
   */
  async deliver(job: JobRecord, via: 'idle' | 'asked' | 'tap' | 'host'): Promise<boolean> {
    if (this.delivering) return false;
    const saying = this.book.transition(job.id, 'saying', (r) => ({
      delivery: { ...(r.delivery ?? { attempts: 0 }), attempts: (r.delivery?.attempts ?? 0) + 1 },
    }));
    if (!saying) return false;
    this.delivering = true;
    this.wanted.delete(job.id);
    this.tapped.delete(job.id);
    try {
      const { lead, body } = deliveryLines(saying);
      const text = `${lead} ${body}`.trim();
      const resumed = saying.delivery?.interrupted === true;
      this.show(saying, { line: plainSpeech(text) });
      const heard = await this.speak([lead, body].filter(Boolean), via, job.id);
      if (heard.held) {
        const back = this.book.transition(job.id, 'ready', (r) => ({
          delivery: {
            ...(r.delivery ?? { attempts: 1 }),
            attempts: Math.max(0, (r.delivery?.attempts ?? 1) - 1),
          },
        }));
        // Still asked for: held isn't said, so the request stands (Codex review, #139).
        if (via === 'tap' || via === 'asked') this.wanted.add(job.id);
        if (via === 'tap') this.tapped.add(job.id);
        this.d.trace.emit('job.held', { job: job.id, why: 'the person started talking' });
        if (back) this.show(back);
        return false;
      }
      const ready = saying.at.ended ? Date.parse(saying.at.ended) : Date.now();
      if (!heard.complete && (saying.delivery?.attempts ?? 1) >= MAX_ATTEMPTS) {
        // Started twice and never heard to the end (a phone that never says it played it, or
        // cut off again): it's in the chat and the captions, so it's left there, not said a
        // third time.
        const shown = this.book.transition(job.id, 'said', (r) => ({
          at: { ...r.at, delivered: new Date().toISOString() },
          delivery: { ...(r.delivery ?? { attempts: MAX_ATTEMPTS }), how: 'chat' },
        }));
        this.d.trace.emit('job.delivered', {
          job: job.id,
          how: 'chat',
          wait_ms: Date.now() - (saying.at.ended ? Date.parse(saying.at.ended) : Date.now()),
          since_asked_ms: Date.now() - Date.parse(job.at.requested),
          via,
          cut: true,
          ...(resumed && { resumed }),
        });
        if (shown) {
          this.show(shown);
          this.afterSaid(shown, text, via);
        }
        return false;
      }
      if (!heard.complete) {
        // Cut off part-way: kept, and picked up where it was cut next time.
        // What the voice says is plain speech, so the lead-in is matched in that form too.
        const said = [lead, plainSpeech(lead)].find((l) => l && heard.heard.startsWith(l));
        const heardBody = said ? heard.heard.slice(said.length).trim() : '';
        const back = this.book.transition(job.id, 'ready', (r) => ({
          delivery: {
            ...(r.delivery ?? { attempts: 1 }),
            interrupted: true,
            heard: `${r.delivery?.heard ?? ''} ${heardBody}`.trim(),
          },
        }));
        this.told.delete(job.id);
        this.d.trace.emit('job.delivered', {
          job: job.id,
          how: 'spoken',
          wait_ms: Date.now() - ready,
          since_asked_ms: Date.now() - Date.parse(job.at.requested),
          via,
          cut: true,
          ...(resumed && { resumed }),
        });
        if (back) this.show(back);
        return false;
      }
      const said = this.book.transition(job.id, 'said', (r) => ({
        at: { ...r.at, delivered: new Date().toISOString() },
        delivery: {
          ...(r.delivery ?? { attempts: 1 }),
          how: 'spoken',
          ...(resumed && { resumed }),
        },
      }));
      this.d.trace.emit('transcript.line', { line_id: job.id, speaker: 'claude-worker', text });
      this.d.transcript(`Claude (looked into "${job.question}"): ${text}`);
      this.d.trace.emit('job.delivered', {
        job: job.id,
        how: 'spoken',
        wait_ms: Date.now() - ready,
        since_asked_ms: Date.now() - Date.parse(job.at.requested),
        via,
        ...(resumed && { resumed }),
      });
      if (said) this.show(said);
      this.afterSaid(said ?? saying, text, via);
      return true;
    } finally {
      this.delivering = false;
    }
  }

  /** What follows an answer: a parked decision comes back; a late one may reopen. */
  private afterSaid(job: JobRecord, text: string, via: string): void {
    const parkedKey = this.unpark(job.id);
    const decided = job.delivery?.decidedBefore;
    if (decided) this.reopen.add(decided);
    if (via === 'host') return;
    if (parkedKey) {
      this.d.tellHost(
        `Claude's answer on ${aboutTopic(job.question, job.result?.topic)} (${job.id}) was just said to them, word for word: "${text}" Don't repeat it. The decision "${parkedKey}" was parked for it: ask it now with ask_decision (its segment_id if it's a decision in the meeting plan; otherwise the question and 2–4 options).`,
      );
    } else if (decided) {
      this.d.tellHost(
        `Claude's answer on ${aboutTopic(job.question, job.result?.topic)} (${job.id}) came after they decided "${decided}", and was just said: "${text}" Don't repeat it. If it changes things, ask in one line whether they want to revisit that decision (ask_decision may ask it once more); if not, say nothing.`,
      );
    } else {
      this.news.push(
        `Claude's answer on ${aboutTopic(job.question, job.result?.topic)}: "${text}"`,
      );
    }
  }

  private async sayFailure(job: JobRecord): Promise<void> {
    this.delivering = true;
    try {
      const marked = this.book.update(job.id, (r) => ({
        delivery: { ...(r.delivery ?? { attempts: 0 }), failureSaid: true },
      }));
      if (!marked) return;
      const heard = await this.speak([FAILURE_LINE], 'idle', job.id);
      if (heard.held) {
        this.book.update(job.id, (r) => ({
          delivery: { ...(r.delivery ?? { attempts: 0 }), failureSaid: false },
        }));
        return;
      }
      this.d.transcript(`Host: ${FAILURE_LINE}`);
      this.d.trace.emit('job.delivered', {
        job: job.id,
        how: 'failure',
        wait_ms: Date.now() - Date.parse(job.at.ended ?? job.at.requested),
        since_asked_ms: Date.now() - Date.parse(job.at.requested),
        via: 'idle',
      });
      // Noted now, so it can't be lost: an open question for after the meeting.
      fileJob(this.d.store, marked);
      const filed = this.book.transition(job.id, 'filed', (r) => ({
        at: { ...r.at, filed: new Date().toISOString() },
      }));
      if (filed) this.show(filed);
      const key = this.unpark(job.id);
      this.news.push(
        `Claude couldn't find the answer to "${job.question}"; it's noted for after${key ? `, and "${key}" is no longer parked` : ''}`,
      );
    } finally {
      this.delivering = false;
    }
  }

  private async sayStill(job: JobRecord): Promise<void> {
    this.delivering = true;
    try {
      const marked = this.book.update(job.id, (r) => ({
        delivery: { ...(r.delivery ?? { attempts: 0 }), stillSaid: true },
      }));
      if (!marked) return;
      const line = stillLine(job);
      this.show(marked, { note: 'Still looking' });
      const heard = await this.speak([line], 'idle', job.id);
      if (heard.held) {
        this.book.update(job.id, (r) => ({
          delivery: { ...(r.delivery ?? { attempts: 0 }), stillSaid: false },
        }));
        return;
      }
      this.d.transcript(`Host: ${line}`);
      this.d.trace.emit('job.delivered', {
        job: job.id,
        how: 'still',
        wait_ms: 0,
        since_asked_ms: Date.now() - Date.parse(job.at.requested),
        via: 'idle',
      });
    } finally {
      this.delivering = false;
    }
  }

  /** `share_result`: the host says it now, in its reply. What the app said, for the host. */
  async share(
    id: string | undefined,
  ): Promise<{ ok: boolean; text: string; words?: string; asks?: boolean }> {
    const j = this.pick(id, ['ready']);
    if (!j) {
      const running = this.pick(id, WORKING);
      return {
        ok: false,
        text: running
          ? `Not back yet (${running.id}): say so in a few words, without guessing the answer.`
          : 'No answer from Claude is waiting to be said.',
      };
    }
    const { lead, body } = deliveryLines(j);
    const ok = await this.deliver(j, 'host');
    const words = `${lead} ${body}`.trim();
    return ok
      ? {
          ok: true,
          words,
          asks: endsWithQuestion(body),
          text: `Said Claude's answer for you, word for word: "${words}" Don't repeat it, sum it up or add to it.${j.result?.plan_ops?.length ? ` Claude suggests a plan change (${j.result.plan_ops.map((o) => ('text' in o ? o.text : o.op)).join('; ')}): ask if they want it; only their yes applies it, with update_plan.` : ''}${j.decision && this.reopen.has(j.decision) ? ` They decided "${j.decision}" before this came back: if it changes things, ask whether to revisit it (ask_decision may ask it once more).` : j.decision ? ` "${j.decision}" was parked for this: ask it now with ask_decision (its segment_id if it's a decision in the meeting plan; otherwise the question and 2–4 options).` : ' Hand back with at most one short question.'}`,
        }
      : {
          ok: false,
          text: 'It was cut off or held back; it stays ready to say at the next pause.',
        };
  }

  // ── the end ───────────────────────────────────────────────────────────────────────────────

  /**
   * The meeting is over. Answers back but not said are filed now (the meeting's own commit takes
   * them); the rest stay with the supervisor, which files them when they finish.
   */
  close(): { changed: string[]; pending: number } {
    this.closed = true;
    this.stopTimer();
    this.d.supervisor.detach(this.d.meetingId);
    const changed = new Set<string>();
    let pending = 0;
    for (const j of this.jobs()) {
      if (j.state === 'saying') this.book.transition(j.id, 'ready');
      const now = this.book.get(j.id);
      if (!now) continue;
      if (WORKING.includes(now.state)) {
        pending++;
        continue;
      }
      if (now.state !== 'ready' && now.state !== 'failed' && now.state !== 'lost') continue;
      for (const c of fileJob(this.d.store, now).changed) changed.add(c);
      const filed = this.book.transition(now.id, 'filed', (r) => ({
        at: { ...r.at, filed: new Date().toISOString() },
      }));
      if (filed && now.state === 'ready')
        this.d.trace.emit('job.delivered', {
          job: now.id,
          how: 'recap',
          wait_ms: Date.now() - Date.parse(now.at.ended ?? now.at.requested),
          since_asked_ms: Date.now() - Date.parse(now.at.requested),
        });
      if (filed) this.show(filed);
    }
    return { changed: [...changed], pending };
  }
}
