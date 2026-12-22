import { randomBytes } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import type { CharterView, ProjectSummary, UiEvent } from '../app/shared/ipc.js';
import { inloopHome } from '../core/config.js';
import { readFiled } from '../core/moodboard/filing.js';
import { isRole, ROLE_INFO } from '../core/project/role-info.js';
import { openProject } from '../core/project/scaffold.js';
import type { ProjectStore } from '../core/project/store.js';
import { isNaturalVoice, loadNamesIpa } from '../core/voice/kokoro.js';
import type { NamesIpa } from '../core/voice/names-ipa.js';
import { applySayAs, type SayAs, sayAsReader } from '../core/voice/say-as.js';
import { CommandLedger, LEDGER_MAX_AGE_MS } from './ledger.js';
import { PhoneParity, type Route, type Stale } from './parity.js';
import { MeetingBook, PhoneLogSink } from './phone-log.js';
import {
  type BoardSnapshot,
  type CatalogSnapshot,
  envelope,
  type HomeSnapshot,
  type LoopSnapshot,
  type MoodboardFiled,
  type MoodboardsSnapshot,
  PHONE_METHODS,
  type PhoneEnvelope,
  type PhoneEvent,
  PhoneIntro,
  PhoneLogBatch,
  type PhoneMethod,
  type PhoneWelcome,
  PROTOCOL,
  parseEnvelope,
  type SettingsSnapshot,
  type SnapshotName,
  VoiceRating,
  WorkLibrary,
} from './protocol.js';
import { homeSnapshot, loopSnapshot } from './snapshots.js';
import { type StageEvent, StageImages, type StageRenderer } from './stage.js';
import { projectStageRenderer } from './stage-render.js';
import { macPhoneVoice, type PhoneVoice, recordRating } from './voice.js';
import type { WorkViews } from './work-view.js';

/**
 * `PhoneHub`: the one place a phone's requests are handled, whatever carried them (ADR-040).
 * The LAN bridge (`bridge.ts`) and Connect (`cloud.ts`, Firestore) are transports: they move
 * envelopes in and out and leave every decision to this.
 *
 * The whole API, for a transport:
 *
 *   hub.handle(raw, caller?)   a call envelope in (untrusted, any shape), a result envelope out.
 *                              Never throws. Checks the envelope, the method allowlist
 *                              (PHONE_METHODS) and the command ledger: a command id already
 *                              applied returns its first answer with `repeat: true`. `caller`
 *                              is the phone the transport let in; `phone:leave` needs it.
 *   hub.subscribe(fn)          fn gets `events` envelopes (meeting events, coalesced over
 *                              ~250 ms, `seq` +1 per batch, `boot` per service start) and a
 *                              fresh home `snapshot` envelope when loops change. Returns
 *                              unsubscribe.
 *   hub.snapshot(name, proj?)  a `snapshot` envelope: 'home', or 'loop' for one project.
 *   hub.hello()                the `hello` envelope a transport sends first.
 *   hub.stage(key?, part?)     a picture of the stage at phone width (src/phone/stage.ts);
 *                              each `stage` event is followed by a `stage-image` event.
 *   hub.speech(text)           one sentence of Claude's reply in this Mac's voice, as a WAV,
 *                              while a meeting runs on the phone (ADR-070); undefined when the
 *                              Mac can't make it now, and the phone speaks with its own voice.
 *
 * And for the service side: `hub.publish(uiEvent)` with every event the window gets,
 * `hub.onLeave(fn)` for what forgets a phone that unpairs itself, and `hub.close()` on shutdown.
 */

/** What the hub needs from the service. `InLoopService` is one. */
export interface PhoneService {
  call(method: string, args: unknown[]): Promise<unknown>;
  readonly inMeeting: boolean;
  /**
   * A changed rating for the meeting that just ended (the After card stays up after it): taken
   * though no meeting is running. Optional; without it, it's refused like any meeting call.
   */
  takesRatingChange?(answer: unknown): boolean;
  liveMeeting():
    | {
        project: string;
        startedAt: string;
        channel?: string;
        /** The meeting's run trace and meeting ids, once its first trace event is out. */
        runId?: string;
        meetingId?: string;
      }
    | undefined;
  summary(name: string): Promise<ProjectSummary>;
}

/**
 * Which phone sent a call, as its transport knows it: the Wi-Fi pairing whose secret it used
 * (`lan`), or the Connect identity whose mailbox it came through (`connect`).
 */
export interface PhoneCaller {
  lan?: string;
  connect?: string;
}

/** Where snapshots come from; `--demo-home` swaps in fixtures. */
export interface SnapshotSource {
  home(): Promise<HomeSnapshot>;
  loop(project: string): Promise<LoopSnapshot>;
  // ADR-067. A source without them (the demo) answers "this Mac can't show that yet".
  moodboards?(): Promise<MoodboardsSnapshot>;
  board?(key: string | null): Promise<BoardSnapshot>;
  catalog?(): Promise<CatalogSnapshot>;
  settings?(): Promise<SettingsSnapshot>;
}

/** Which snapshot: its name, and the loop or board it's of. */
export type SnapshotRef =
  | { name: 'home' | 'moodboards' | 'catalog' | 'settings' }
  | { name: 'loop'; project: string }
  | { name: 'board'; board: string | null };

export interface HubOptions {
  service: PhoneService;
  ledger?: CommandLedger;
  snapshots?: SnapshotSource;
  /** The Mac's name as the phone shows it. */
  mac?: string;
  /** Makes the stage's pictures; by default from the live meeting's project. */
  stage?: StageRenderer;
  /** The work viewer's pictures (`work:view`); by default rendered from each loop's site. */
  views?: WorkViews;
  /** Claude's voice for a meeting on the phone (ADR-070); by default this Mac's Kokoro. */
  voice?: PhoneVoice;
  /**
   * The Mac voice's names layer for the phone's own voice (ADR-143), loaded when a meeting moves
   * to the phone. By default from Kokoro's dictionaries, with this Mac's own voice; none when a
   * `voice` is given without it (tests never download dictionaries).
   */
  names?: () => Promise<NamesIpa>;
  /** Where the phone's own log goes (`log:append`, ADR-086); by default phone.log in `logDir()`. */
  phoneLog?: PhoneLogSink;
  /** How long meeting events are gathered into one batch. */
  coalesceMs?: number;
  /** How long after a change a fresh home snapshot goes out (changes come in bursts). */
  snapshotDelayMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/** Calls that change something: applied once per command id, and remembered. */
const COMMANDS = new Set<PhoneMethod>([
  'work:note',
  'questions:answer',
  'meeting:start',
  'meeting:say',
  'meeting:answer',
  'meeting:next',
  'meeting:leave',
  'meeting:speaking',
  'meeting:go',
  'meeting:away',
  'meeting:screen',
  'meeting:sharing',
  'meeting:cut',
  // ADR-095: Tell me and Cancel happen once per tap, however often a retry carries them.
  'meeting:job',
  'moodboard:save',
  // ADR-067
  'projects:create',
  'starting:review',
  'starting:start',
  'starting:cancel',
  'charter:set',
  'moodboard:add',
  'moodboard:change',
  'moodboard:read',
  'brain:set',
  'brain:change',
  'voice:set',
  'voice:rate',
  'work:export',
  'build:retry',
  // ADR-069
  'outer:dump',
  'outer:decide',
  'outer:retry',
  // ADR-080
  'visual:set',
  // ADR-091
  'sharing:seen',
]);
/**
 * Commands that only make sense now (ADR-067): one that waited longer than this (in Connect's
 * mailbox for a Mac that was asleep, or a retry much later) is refused rather than done late. A
 * loop appearing hours after the phone gave up on it would be a surprise.
 */
const LIVE_ONLY = new Set<PhoneMethod>([
  'projects:create',
  'starting:review',
  'starting:start',
  'starting:cancel',
  'moodboard:read',
  'work:export',
  'build:retry',
  // A screenshot for the meeting on now (ADR-081): shown late, it would be about nothing.
  'meeting:screen',
  // A live screen share starting or stopping, for the meeting on now.
  'meeting:sharing',
  // A Keep can start a loop; a brain dump itself may wait for the Mac (it's kept, then sorted).
  'outer:decide',
  'outer:retry',
]);
export const LIVE_ONLY_MS = 2 * 60_000;
/**
 * Reads that only make sense now: the work viewer's pictures (phase C). One that waited in
 * Connect's mailbox for a Mac that was asleep is refused rather than rendered for nobody.
 */
const LIVE_READS = new Set<PhoneMethod>(['work:view', 'work:point']);
/** How long a read through Connect waits for its document to be written. */
const PUBLISH_WAIT_MS = 8000;
/** Calls that only make sense during a meeting. */
const IN_MEETING = new Set<string>([
  'meeting:say',
  'meeting:answer',
  'meeting:next',
  'meeting:leave',
  'meeting:speaking',
  'meeting:go',
  'meeting:away',
  'meeting:screen',
  'meeting:sharing',
  'meeting:cut',
  'meeting:job',
  'meeting:floor',
]);
/**
 * UiEvents that stay on the Mac: the mic meter, the Mac's own audio devices and voices, and the
 * Phone pane's own state (pairing codes and approvals never go to a phone).
 */
const MAC_ONLY = new Set<string>([
  'mic',
  'audio',
  'voices-changed',
  'phone-status',
  'phone-meeting',
  // The window's loopback preview address (ADR-088).
  'preview',
  // ADR-067: they only tell the hub which snapshot to send again.
  'settings-changed',
  'loop-changed',
  // The New loop sheet's own progress (ADR-146).
  'folder-start',
]);
/** Events after which Today is out of date. */
const HOME_CHANGES = new Set<string>([
  'projects-changed',
  'booked',
  'meeting-ended',
  'build',
  // Today carries the last day's filings, for a phone that wasn't listening (Connect).
  'moodboard-filed',
]);
/** The capabilities a phone can count on from this Mac (the hello, and Today's `mac`). */
export const CAPABILITIES = [
  'meetings',
  'questions',
  'next',
  // A tap on a section in the phone's agenda jumps there (`meeting:go`).
  'jump',
  'snapshots',
  'stage-images',
  'moodboard',
  // ADR-067
  'moodboards',
  'new-loop',
  'charter',
  'loop-detail',
  'settings',
  'nickname',
  // Phase C: the work at phone width outside a meeting (`work:view`, `work:point`).
  'work-view',
  // ADR-069: brain dumps and their review (`outer:*`).
  'outer',
  // ADR-070: Claude's voice made on the Mac for a meeting on the phone (`GET /v2/speech`).
  'phone-voice',
  // ADR-073: the phone's Voice lab: `GET /v2/speech?voice=` outside a meeting, and `voice:rate`.
  'voice-lab',
  // ADR-081: a screenshot of the phone's screen into the live meeting (`meeting:screen`).
  'screen',
  // Live frames from a ReplayKit share into the meeting (`meeting:screen` from 'live',
  // `meeting:sharing`, and the `screen-wanted` event). The phone offers live sharing only then.
  'screen-live',
  // ADR-080: each loop's picture, and `visual:get` / `visual:set` to change it.
  'visual',
  // ADR-084: the work library and its search, one loop or all (`work:library`).
  'work-search',
  // ADR-086: the phone sends its own log here (`log:append`), for debugging its meetings.
  'logs',
  // ADR-091: shared loops: `shared` on each loop, the catch-up meeting, and `sharing:seen`.
  'shared',
  // ADR-095: background jobs in a meeting: `job` events (resent until `meeting:job` seen),
  // `meeting:job`, `meeting:jobs` after a reconnect, and `meeting:floor`.
  'jobs',
];
/** How often an unacknowledged `job` event is sent again, and how many times (ADR-095). */
export const JOB_RESEND_MS = 4000;
export const JOB_RESENDS = 5;
const MAX_BATCH = 200;

type Outcome = { ok: true; result: unknown } | { ok: false; error: string };

export class PhoneHub {
  /** Random per service start, so a phone can tell a restart from a gap. */
  readonly boot = randomBytes(6).toString('hex');
  private seq = 0;
  private rev = 0;
  private subscribers = new Set<(env: PhoneEnvelope) => void>();
  private batch: PhoneEvent[] = [];
  private flushTimer?: NodeJS.Timeout;
  private homeTimer?: NodeJS.Timeout;
  private inflight = new Map<string, Promise<Outcome>>();
  private ledger: CommandLedger;
  private snapshots: SnapshotSource;
  private stages: StageImages;
  private now: () => number;
  private leaver?: (caller: PhoneCaller) => Promise<void>;
  private greeter?: (caller: PhoneCaller, intro: PhoneIntro, ts: number) => Promise<PhoneWelcome>;
  private parity: PhoneParity;
  private publisher?: (ref: SnapshotRef) => Promise<void>;
  private staleTimer?: NodeJS.Timeout;
  private stale = new Map<string, SnapshotRef>();
  private voice: PhoneVoice | undefined;
  private logSink: PhoneLogSink | undefined;
  /** The meetings run here, so a phone's log line finds its run id (ADR-086). */
  private meetings = new MeetingBook();
  private phoneNamer?: (caller: PhoneCaller) => string | undefined;
  /**
   * `job` events a phone hasn't acknowledged yet (ADR-095), by job: the latest revision, sent
   * again every `JOB_RESEND_MS` until a phone says it showed it, at most `JOB_RESENDS` times.
   */
  private unacked = new Map<string, { event: PhoneEvent; rev: number; tries: number }>();
  private resendTimer?: NodeJS.Timeout;

  constructor(private opts: HubOptions) {
    this.ledger = opts.ledger ?? new CommandLedger();
    this.now = opts.now ?? Date.now;
    this.parity = new PhoneParity(opts.service, {
      ...(opts.log && { log: opts.log }),
      onStale: (refs) => this.markStale(refs),
      ...(opts.views && { views: opts.views }),
    });
    this.snapshots =
      opts.snapshots ?? storeSnapshots(opts.service, () => this.macName, undefined, this.parity);
    this.stages = new StageImages(
      opts.stage ?? projectStageRenderer(() => opts.service.liveMeeting()?.project),
      (e) => this.queue({ ...e }),
      opts.log,
    );
  }

  private get macName(): string {
    return this.opts.mac ?? hostname().replace(/\.local$/, '');
  }

  hello(): PhoneEnvelope {
    return envelope(
      'mac',
      {
        kind: 'hello',
        mac: this.macName.slice(0, 80),
        protocol: PROTOCOL,
        capabilities: CAPABILITIES,
      },
      this.now(),
    );
  }

  /** What forgets a phone that unpairs itself (`phone:leave`): `PhoneHost.leave` in the app. */
  onLeave(fn: (caller: PhoneCaller) => Promise<void>): void {
    this.leaver = fn;
  }

  /**
   * What writes a snapshot to Connect now (`ConnectMac`, while it relays), so a `phone:*` read
   * through Connect can answer once its document is there. Undefined: none.
   */
  onPublish(fn: ((ref: SnapshotRef) => Promise<void>) | undefined): void {
    this.publisher = fn;
  }

  /** What keeps a phone's nickname (`phone:hello`, ADR-067): `PhoneHost.hello` in the app. */
  onHello(fn: (caller: PhoneCaller, intro: PhoneIntro, ts: number) => Promise<PhoneWelcome>): void {
    this.greeter = fn;
  }

  // ── calls ──────────────────────────────────────────────────────────────────────────────

  async handle(raw: unknown, caller?: PhoneCaller): Promise<PhoneEnvelope> {
    const forId = idOf(raw);
    const env = parseEnvelope(raw);
    if (!env) {
      const method = methodOf(raw);
      return this.result(
        forId,
        method && !(PHONE_METHODS as readonly string[]).includes(method)
          ? { ok: false, error: `The phone can't do ${method}.` }
          : { ok: false, error: 'The Mac couldn’t read that request.' },
      );
    }
    if (env.from !== 'phone' || env.body.kind !== 'call')
      return this.result(env.id, { ok: false, error: 'Only calls from a phone are answered.' });
    const { method, args } = env.body;

    if (method === 'phone:leave') return this.result(env.id, this.leave(caller));
    if (method === 'log:append') return this.result(env.id, this.appendLog(caller, args[0]));
    if (method === 'phone:hello')
      return this.result(env.id, await this.greet(caller, args[0], env.ts));
    const route: Route = caller?.connect ? 'connect' : 'lan';
    if (LIVE_READS.has(method) && env.ts < this.now() - LIVE_ONLY_MS)
      return this.result(env.id, {
        ok: false,
        error: 'That waited too long for your Mac. Open it again now.',
      });
    if (!COMMANDS.has(method)) return this.result(env.id, await this.run(method, args, route));

    const seen = this.ledger.get(env.id);
    if (seen) {
      if (seen.state === 'done')
        return this.result(
          env.id,
          seen.ok
            ? { ok: true, result: seen.result ?? null }
            : { ok: false, error: seen.error ?? '' },
          true,
        );
      const running = this.inflight.get(env.id);
      if (running) return this.result(env.id, await running, true);
      return this.result(
        env.id,
        {
          ok: false,
          error:
            'Your Mac stopped while doing this, so it may not have happened. Check, then send it again.',
        },
        true,
      );
    }
    // Past the ledger's memory, a retry couldn't be recognized: refuse it rather than risk twice.
    if (env.ts < this.now() - LEDGER_MAX_AGE_MS + 86_400_000 || this.ledger.forgotten(env.ts))
      return this.result(env.id, { ok: false, error: 'That request is too old to send now.' });
    if (LIVE_ONLY.has(method) && env.ts < this.now() - LIVE_ONLY_MS)
      return this.result(env.id, {
        ok: false,
        error: 'That waited too long for your Mac, so it wasn’t done. Try again now.',
      });

    try {
      // Written before anything happens: a command that can't be remembered isn't run.
      this.ledger.begin(env.id, method, env.ts);
    } catch (err) {
      this.opts.log?.(`[phone] ledger: ${(err as Error).message}`);
      return this.result(env.id, { ok: false, error: 'The Mac couldn’t save that request.' });
    }
    const running = this.run(method, args, route);
    this.inflight.set(env.id, running);
    try {
      const outcome = await running;
      try {
        this.ledger.finish(env.id, outcome);
      } catch (err) {
        this.opts.log?.(`[phone] ledger: ${(err as Error).message}`);
      }
      return this.result(env.id, outcome);
    } finally {
      this.inflight.delete(env.id);
    }
  }

  private async run(method: PhoneMethod, args: unknown[], route: Route = 'lan'): Promise<Outcome> {
    try {
      if (
        IN_MEETING.has(method) &&
        !this.opts.service.inMeeting &&
        !(method === 'meeting:answer' && this.opts.service.takesRatingChange?.(args[0]))
      )
        throw new Error('No meeting is running on your Mac.');
      switch (method) {
        case 'phone:home':
          return { ok: true, result: await this.snapshots.home() };
        case 'phone:loop':
          return { ok: true, result: await this.snapshots.loop(projectArg(args[0])) };
        case 'phone:moodboards':
        case 'phone:board':
        case 'phone:catalog':
        case 'phone:settings': {
          const ref = refFor(method, args[0]);
          // Through Connect a big answer can't fit a receipt (64 KB): the phone reads the
          // snapshot's own document, which this publishes now, and gets a pointer here.
          if (route === 'connect') {
            // Written before the answer, so the pointer leads to a fresh document (bounded:
            // a slow relay still gets the pointer, and the document follows).
            if (this.publisher)
              await Promise.race([
                this.publisher(ref).catch((err: Error) =>
                  this.opts.log?.(`[phone] publish ${ref.name}: ${err.message}`),
                ),
                new Promise((r) => setTimeout(r, PUBLISH_WAIT_MS)),
              ]);
            else this.markStale([ref], 0);
            return { ok: true, result: { snapshot: ref } };
          }
          return { ok: true, result: await this.snapshotData(ref) };
        }
        case 'meeting:job': {
          // ADR-095: a `seen` stops this Mac resending that revision; the rest goes to the meeting.
          const o = (args[0] ?? {}) as { id?: unknown; action?: unknown; rev?: unknown };
          if (o.action === 'seen' && typeof o.id === 'string' && typeof o.rev === 'number')
            this.jobSeen(o.id, o.rev);
          return { ok: true, result: (await this.opts.service.call(method, args)) ?? null };
        }
        case 'voice:rate':
          // ADR-073: kept on this Mac, one line per score, for whoever judges the voices.
          recordRating(VoiceRating.parse(args[0]));
          return { ok: true, result: { recorded: true } };
        case 'work:library':
          // ADR-084: sized for a phone and for Connect's receipts (≤ 40 pieces, short snippets).
          return {
            ok: true,
            result: phoneWorkLibrary(await this.opts.service.call('work:library', args)),
          };
        case 'stage:point':
          // Answered from the picture the phone was shown; nothing reaches the service.
          return { ok: true, result: this.stages.point(args[0], args[1], args[2], args[3]) };
        case 'meeting:start': {
          // A meeting the phone starts is the phone's: Claude's voice off on the Mac.
          const booking = typeof args[1] === 'string' ? args[1] : undefined;
          // A catch-up meeting about work done on another Mac (ADR-091); anything else is regular.
          const o =
            args[2] && typeof args[2] === 'object' ? (args[2] as Record<string, unknown>) : {};
          const result = await this.opts.service.call('meeting:start', [
            args[0],
            booking,
            { channel: 'phone', ...(o.kind === 'catch-up' && { kind: 'catch-up' }) },
          ]);
          return { ok: true, result: result ?? null };
        }
        default: {
          const parity = await this.parity.run(method, args, route);
          if (parity) {
            this.markStale(parity.stale);
            return { ok: true, result: parity.result ?? null };
          }
          return { ok: true, result: (await this.opts.service.call(method, args)) ?? null };
        }
      }
    } catch (err) {
      return { ok: false, error: privateMessage(phoneError(err)) };
    }
  }

  /** `phone:hello`: the phone's nickname, kept by the host; not a command (the last one wins). */
  private async greet(caller: PhoneCaller | undefined, raw: unknown, ts: number): Promise<Outcome> {
    const intro = PhoneIntro.safeParse(raw);
    if (!intro.success) return { ok: false, error: 'That isn’t a name this Mac can keep.' };
    if (!caller?.lan && !caller?.connect)
      return { ok: false, error: 'Only a paired phone can say hello.' };
    if (!this.greeter) return { ok: false, error: 'This Mac can’t keep phone names from here.' };
    try {
      return { ok: true, result: await this.greeter(caller, intro.data, ts) };
    } catch (err) {
      return { ok: false, error: privateMessage((err as Error).message) };
    }
  }

  /** What a phone is called here, for its lines in phone.log: `PhoneHost` in the app. */
  onPhoneName(fn: (caller: PhoneCaller) => string | undefined): void {
    this.phoneNamer = fn;
  }

  /**
   * `log:append` (ADR-086): the phone's new log lines into phone.log. Not a command in the
   * ledger: lines carry their own seq, so a resend keeps nothing twice, and it's answered with
   * the last seq kept, which is how the phone knows what it can let go.
   */
  private appendLog(caller: PhoneCaller | undefined, raw: unknown): Outcome {
    if (!caller?.lan && !caller?.connect)
      return { ok: false, error: 'Only a paired phone can send its log.' };
    const batch = PhoneLogBatch.safeParse(raw);
    if (!batch.success) return { ok: false, error: phoneError(batch.error) };
    try {
      this.noteLive();
      this.logSink ??= this.opts.phoneLog ?? new PhoneLogSink();
      const device = this.phoneNamer?.(caller);
      const ack = this.logSink.append(batch.data, {
        ...(device && { device }),
        meeting: (t, loop) => this.meetings.find(t, loop),
      });
      return { ok: true, result: ack };
    } catch (err) {
      this.opts.log?.(`[phone] log: ${(err as Error).message}`);
      return { ok: false, error: 'The Mac couldn’t keep the phone’s log.' };
    }
  }

  /** The meeting on now, into the book that matches log lines to runs. */
  private noteLive(): void {
    const live = this.opts.service.liveMeeting();
    if (live) this.meetings.live(live);
  }

  /**
   * A phone unpairing itself. Its answer goes out first and the phone is forgotten just after:
   * the secret or membership being removed is what carries the answer back, and over the Wi-Fi
   * forgetting the last phone stops the bridge, which waits for open requests like this one.
   * Leaving twice is the same as once, so it isn't in the command ledger.
   */
  private leave(caller: PhoneCaller | undefined): Outcome {
    const leaver = this.leaver;
    if (!caller?.lan && !caller?.connect)
      return { ok: false, error: 'Only a paired phone can leave this Mac.' };
    if (!leaver) return { ok: false, error: 'This Mac can’t forget phones from here.' };
    setTimeout(() => {
      leaver(caller).catch((err: Error) => this.opts.log?.(`[phone] leave: ${err.message}`));
    }, 0);
    return { ok: true, result: { left: true } };
  }

  private result(forId: string, o: Outcome, repeat = false): PhoneEnvelope {
    return envelope(
      'mac',
      {
        kind: 'result',
        for: forId,
        ok: o.ok,
        ...(o.ok ? { result: o.result } : { error: { message: o.error.slice(0, 500) } }),
        ...(repeat && { repeat: true }),
      },
      this.now(),
    );
  }

  // ── snapshots ──────────────────────────────────────────────────────────────────────────

  /** A snapshot envelope: by name (home, loop with its project), or by `SnapshotRef`. */
  async snapshot(name: SnapshotName | SnapshotRef, project?: string): Promise<PhoneEnvelope> {
    const ref: SnapshotRef =
      typeof name === 'object'
        ? name
        : name === 'loop'
          ? { name, project: project ?? '' }
          : name === 'board'
            ? { name, board: project ?? null }
            : { name };
    const rev = this.nextRev();
    const now = this.now();
    switch (ref.name) {
      case 'home':
        return envelope(
          'mac',
          { kind: 'snapshot', name: 'home', rev, data: await this.snapshots.home() },
          now,
        );
      case 'loop': {
        const p = projectArg(ref.project);
        return envelope(
          'mac',
          { kind: 'snapshot', name: 'loop', rev, project: p, data: await this.snapshots.loop(p) },
          now,
        );
      }
      case 'board': {
        const data = (await this.snapshotData(ref)) as BoardSnapshot;
        return envelope(
          'mac',
          { kind: 'snapshot', name: 'board', rev, board: data.key, data },
          now,
        );
      }
      case 'moodboards':
        return envelope(
          'mac',
          {
            kind: 'snapshot',
            name: 'moodboards',
            rev,
            data: (await this.snapshotData(ref)) as MoodboardsSnapshot,
          },
          now,
        );
      case 'catalog':
        return envelope(
          'mac',
          {
            kind: 'snapshot',
            name: 'catalog',
            rev,
            data: (await this.snapshotData(ref)) as CatalogSnapshot,
          },
          now,
        );
      case 'settings':
        return envelope(
          'mac',
          {
            kind: 'snapshot',
            name: 'settings',
            rev,
            data: (await this.snapshotData(ref)) as SettingsSnapshot,
          },
          now,
        );
    }
  }

  /** A snapshot's data, from the source (the ADR-067 ones are optional there). */
  private async snapshotData(ref: SnapshotRef): Promise<unknown> {
    const s = this.snapshots;
    const missing = () => new Error('Your Mac needs an update to show this.');
    switch (ref.name) {
      case 'home':
        return s.home();
      case 'loop':
        return s.loop(projectArg(ref.project));
      case 'moodboards':
        if (!s.moodboards) throw missing();
        return s.moodboards();
      case 'board':
        if (!s.board) throw missing();
        return s.board(boardArg(ref.board));
      case 'catalog':
        if (!s.catalog) throw missing();
        return s.catalog();
      case 'settings':
        if (!s.settings) throw missing();
        return s.settings();
    }
  }

  /**
   * Snapshots a change made stale (a phone's write, or the Mac's own): fresh ones go to every
   * subscriber soon (the Wi-Fi streams, and Connect, which writes them to the relay).
   */
  markStale(refs: (Stale | SnapshotRef)[], delayMs = this.opts.snapshotDelayMs ?? 1000): void {
    for (const r of refs) this.stale.set(refKey(r as SnapshotRef), r as SnapshotRef);
    if (!this.stale.size || this.staleTimer) return;
    this.staleTimer = setTimeout(() => {
      this.staleTimer = undefined;
      const due = [...this.stale.values()];
      this.stale.clear();
      if (!this.subscribers.size) return;
      for (const ref of due)
        void this.snapshot(ref)
          .then((env) => this.send(env))
          .catch((err: Error) => this.opts.log?.(`[phone] ${ref.name} snapshot: ${err.message}`));
    }, delayMs);
  }

  /** Increases across restarts too (it starts from the clock), so newer is always bigger. */
  private nextRev(): number {
    this.rev = Math.max(this.rev + 1, this.now());
    return this.rev;
  }

  // ── the stage, as a picture ───────────────────────────────────────────────────────────

  /** A picture of the stage by key and part; without a key, the current one. */
  stage(key?: string, part?: string) {
    return this.stages.get(key, part);
  }

  // ── Claude's voice, for a meeting on the phone (ADR-070) ──────────────────────────────

  /** Made lazily: a hub that never runs a phone meeting never loads the voice settings. */
  private get speaker(): PhoneVoice {
    this.voice ??= this.opts.voice ?? macPhoneVoice();
    return this.voice;
  }

  /** The corrections list (ADR-111), read again only when its file changed. */
  private says: (() => SayAs[]) | undefined;
  /** What this meeting's phone was last sent, as JSON; cleared when a meeting ends or moves. */
  private saysSent: string | undefined;
  /** The list to send the phone now, or undefined when it already has this one. */
  private saysToSend(): { word: string; like: string }[] | undefined {
    this.says ??= sayAsReader(inloopHome());
    const list = this.says().map((e) => ({ word: e.word, like: e.like }));
    const json = JSON.stringify(list);
    if (json === this.saysSent) return undefined;
    this.saysSent = json;
    return list;
  }

  /**
   * The names layer (ADR-143): loading, loaded, or failed. A failure (offline on first use) is
   * tried again when the next meeting moves to the phone, not on every reply.
   */
  private namesLoad: Promise<unknown> | undefined;
  private namesFailed = false;
  private namesIpa: NamesIpa | undefined;
  /** Replies said while the names were loading: their names go as soon as they're in. */
  private namesWaiting: string[] = [];
  private loadNames(retry = false): void {
    if (this.namesLoad || (this.namesFailed && !retry)) return;
    const load = this.opts.names ?? (this.opts.voice ? undefined : loadNamesIpa);
    if (!load) return;
    const started = this.now();
    this.namesFailed = false;
    this.namesLoad = load().then(
      (n) => {
        this.namesIpa = n;
        this.opts.log?.(
          `[phone] names for the phone's voice: ${n.size} in ${this.now() - started} ms`,
        );
        const waiting = this.namesWaiting.join(' ');
        this.namesWaiting = [];
        if (waiting && this.meetingOnPhone && this.subscribers.size) {
          this.sendNames(waiting);
          this.flush();
        }
      },
      (err: Error) => {
        this.opts.log?.(`[phone] names for the phone's voice: ${err.message}`);
        this.namesLoad = undefined;
        this.namesFailed = true;
        this.namesWaiting = [];
      },
    );
  }

  /** A reply's names (ADR-143), found in it as the voice gets it: corrections swapped in. */
  private sendNames(text: string): void {
    const names = this.namesIpa?.inText(applySayAs(text, this.says?.() ?? [])).slice(0, 40);
    if (names?.length) this.queue({ type: 'names', names } as PhoneEvent);
  }

  private get meetingOnPhone(): boolean {
    return this.opts.service.liveMeeting()?.channel === 'phone';
  }

  /**
   * One sentence in this Mac's voice, as a WAV. Only while a meeting runs on the phone (the
   * Mac's own voice is off then, so the model is free); undefined otherwise, or when it can't.
   */
  speech(text: string): Promise<Buffer | undefined> | undefined {
    if (!this.meetingOnPhone) return undefined;
    return this.speaker.sentence(text);
  }

  /**
   * One line in a given voice for the phone's Voice lab (ADR-073), made fresh. `busy` while a
   * meeting runs on this Mac: its voice is speaking there, and the lab would queue behind it.
   */
  labSpeech(text: string, voice: string): Promise<Buffer | undefined> | 'busy' | 'unknown-voice' {
    if (!isNaturalVoice(voice)) return 'unknown-voice';
    if (this.opts.service.liveMeeting()?.channel === 'mac') return 'busy';
    return this.speaker.sample(text, voice);
  }

  // ── events ─────────────────────────────────────────────────────────────────────────────

  subscribe(fn: (env: PhoneEnvelope) => void): () => void {
    this.subscribers.add(fn);
    // A phone joining a meeting already on hears the loop's words too (B23): the first list went
    // out before it was listening.
    if (this.hears && this.opts.service.liveMeeting()) this.queue(this.hears as PhoneEvent);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  /** The loop charter while it's on stage in a kickoff, so the phone gets it as text (ADR-055). */
  private charter: { view?: CharterView; stage?: Extract<UiEvent, { type: 'stage' }> } = {};

  /** The live meeting's words for the recognizer (B23), for a phone that joins it later. */
  private hears: Extract<UiEvent, { type: 'hears' }> | undefined;

  /** Every event the window gets. Meeting events go out in batches; Today follows changes. */
  publish(e: UiEvent): void {
    // The sample meeting (ADR-147) is only ever on the Mac's window.
    if (e.type === 'sample') return;
    if (e.type === 'hears') this.hears = e.words.length ? e : undefined;
    if (e.type === 'meeting-ended') this.hears = undefined;
    // Kept whether or not a phone listens: its log may arrive after the meeting (ADR-086).
    if (e.type === 'meeting-ended') {
      this.noteLive();
      this.meetings.ended(this.now(), { ...(e.meetingId && { meeting: e.meetingId }) });
    }
    // A meeting moved to the phone: its names load now (the phone may connect after), so
    // they're ready by the first reply.
    if (e.type === 'phone-meeting') this.loadNames(true);
    if (!this.subscribers.size) return;
    // Claude's reply starts being made in its voice now, before the phone has even heard it.
    if (e.type === 'host' && this.meetingOnPhone) {
      this.speaker.prepare(e.text);
      // The phone's own voice says corrected words their way too (ADR-111): the list goes
      // in the same batch, just ahead of the reply, with the meeting's first reply and again
      // whenever it changed (`say_it_like` mid-meeting), over the Wi-Fi or Connect alike.
      const says = this.saysToSend();
      if (says) this.queue({ type: 'says', says } as PhoneEvent);
      // And the names the Mac's voice takes from CMUdict or its own fixes, as IPA (ADR-143).
      // Still loading: they follow the reply, before the phone's voice would need them.
      this.loadNames();
      if (this.namesIpa) this.sendNames(e.text);
      else if (this.namesLoad) this.namesWaiting = [...this.namesWaiting, e.text].slice(-4);
    }
    // A bridge line (ADR-088): its sound made now, so the phone's fetch finds it ready.
    if (e.type === 'bridge' && this.meetingOnPhone) this.speaker.prepareLine(e.text);
    // Over, or moved on: nothing made ahead waits in the queue for nobody.
    if (e.type === 'meeting-ended' || e.type === 'phone-meeting') {
      this.voice?.discard();
      this.saysSent = undefined;
    }
    if (e.type === 'meeting-ended') this.namesWaiting = [];
    if (HOME_CHANGES.has(e.type)) this.homeChanged();
    // ADR-067: the moodboards list follows any moodboard change (each board says when its pins
    // changed, so a phone, or Connect, reads the boards that did); the phones list is Settings.
    if (e.type === 'moodboard-changed' || e.type === 'moodboard-filed')
      this.markStale([{ name: 'moodboards' }]);
    if (e.type === 'phone-status') this.markStale([{ name: 'settings' }], 5000);
    if (e.type === 'settings-changed') this.markStale([{ name: 'settings' }]);
    if (e.type === 'loop-changed') this.markStale([{ name: 'loop', project: e.project }]);
    if (e.type === 'charter' && e.charter.project)
      this.markStale([{ name: 'loop', project: e.charter.project }]);
    // The phone has no charter card: it gets the charter as a text board, again when it changes.
    if (e.type === 'charter') {
      this.charter.view = e.charter;
      if (this.charter.stage)
        this.queue(charterAsText(this.charter.stage, e.charter) as PhoneEvent);
      return;
    }
    if (e.type === 'stage') {
      if (e.item.kind === 'charter') {
        this.charter.stage = e;
        this.queue(charterAsText(e, this.charter.view) as PhoneEvent);
        return;
      }
      if (e.item.kind !== 'decision') this.charter.stage = undefined;
    }
    if (e.type === 'meeting-ended') this.charter = {};
    const p = phoneEvent(e);
    if (!p) return;
    if (e.type === 'job') this.awaitAck(e.job.id, e.job.rev, p as PhoneEvent);
    if (e.type === 'meeting-ended') this.unacked.clear();
    this.queue(p as PhoneEvent);
    // Its picture follows it (made from the raw event, which still has the page and selector).
    if (e.type === 'stage') void this.stages.update(e as StageEvent);
    if (e.type === 'meeting-ended') this.stages.clear();
  }

  /**
   * The Mac's last word before it goes (ADR-074): going to sleep, or In the Loop quitting. Sent
   * at once, so a phone on the Wi-Fi can say which ("asleep", "closed on your Mac") instead of
   * "not answering". An older phone reads an event it doesn't know as nothing.
   */
  goingAway(why: 'sleep' | 'quit'): void {
    if (!this.subscribers.size) return;
    this.queue({ type: 'mac-away', why });
    this.flush();
  }

  /** A `job` event goes out again until a phone acknowledges its revision (ADR-095). */
  private awaitAck(id: string, rev: number, event: PhoneEvent): void {
    this.unacked.set(id, { event, rev, tries: 0 });
    this.resendTimer ??= setInterval(() => {
      for (const [k, u] of this.unacked) {
        if (!this.subscribers.size || u.tries >= JOB_RESENDS) {
          if (u.tries >= JOB_RESENDS) {
            this.opts.log?.(
              `[phone] job ${k} rev ${u.rev}: no acknowledgement after ${u.tries} resends`,
            );
            this.unacked.delete(k);
          }
          continue;
        }
        u.tries++;
        this.queue(u.event);
      }
      if (!this.unacked.size) {
        clearInterval(this.resendTimer);
        this.resendTimer = undefined;
      }
    }, JOB_RESEND_MS);
    this.resendTimer.unref?.();
  }

  /** A phone showed revision `rev` of a job (or a later one): no more resends of it. */
  jobSeen(id: string, rev: number): void {
    const u = this.unacked.get(id);
    if (u && rev >= u.rev) this.unacked.delete(id);
  }

  private queue(p: PhoneEvent): void {
    this.batch.push(p);
    this.flushTimer ??= setTimeout(() => this.flush(), this.opts.coalesceMs ?? 250);
  }

  /** Sends what's gathered now (also used by tests and on close). */
  flush(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    while (this.batch.length) {
      const events = this.batch.splice(0, MAX_BATCH);
      this.send(
        envelope('mac', { kind: 'events', seq: ++this.seq, boot: this.boot, events }, this.now()),
      );
    }
  }

  private homeChanged(): void {
    if (this.homeTimer) return;
    this.homeTimer = setTimeout(() => {
      this.homeTimer = undefined;
      if (!this.subscribers.size) return;
      void this.snapshot('home')
        .then((env) => this.send(env))
        .catch((err: Error) => this.opts.log?.(`[phone] home snapshot: ${err.message}`));
    }, this.opts.snapshotDelayMs ?? 1000);
  }

  private send(env: PhoneEnvelope): void {
    for (const fn of this.subscribers) {
      try {
        fn(env);
      } catch (err) {
        this.opts.log?.(`[phone] subscriber: ${(err as Error).message}`);
      }
    }
  }

  close(): void {
    this.flush();
    clearTimeout(this.homeTimer);
    this.homeTimer = undefined;
    clearTimeout(this.staleTimer);
    this.staleTimer = undefined;
    clearInterval(this.resendTimer);
    this.resendTimer = undefined;
    this.unacked.clear();
    this.subscribers.clear();
  }
}

// ── shaping ──────────────────────────────────────────────────────────────────────────────

/**
 * The parts each charter focus is about, as the Mac's card highlights them: the kickoff's
 * "Goals" segment covers the goals and when it's done, "The details" everything after the look.
 */
const DETAILS = {
  title: 'The details',
  fields: ['audience', 'constraints', 'dates', 'budget', 'assets'],
};
const GOALS = { title: 'Goals, and when it’s done', fields: ['goals', 'done'] };
const HOW = { title: 'How Claude works with you', fields: [] as string[] };
const CHARTER_FOCUS: Record<string, { title: string; fields: string[] }> = {
  what: { title: 'What it is', fields: ['what'] },
  role: HOW,
  step: HOW,
  goals: GOALS,
  done: GOALS,
  look: { title: 'What you like the look of', fields: ['look'] },
  audience: DETAILS,
  constraints: DETAILS,
  dates: DETAILS,
  budget: DETAILS,
  assets: DETAILS,
};

/**
 * The loop charter as a text board for the phone (ADR-055), which draws text but not the Mac's
 * charter card. The board follows the card's focus (the owner, Nov 1: the agenda moved to "What
 * you like the look of" and the phone still showed the same "Loop charter" note): its title is
 * the part being talked about, its first lines that part (or that it's still open), then how
 * Claude works with you and the rest that's filled in.
 */
export function charterAsText(
  e: Extract<UiEvent, { type: 'stage' }>,
  view: CharterView | undefined,
): UiEvent {
  const focus = e.item.kind === 'charter' && e.item.focus ? CHARTER_FOCUS[e.item.focus] : undefined;
  const focused = focus?.fields ?? [];
  const lines: string[] = [];
  if (view) {
    for (const f of focused) {
      const p = view.parts.find((x) => x.field === f);
      if (p) lines.push(`${p.heading}: ${p.text || 'not yet'}`);
    }
    // The person's side of the role ("The supervisor"), as the kickoff card named it (Nov 7).
    const role = isRole(view.role)
      ? ROLE_INFO[view.role].you.title
      : view.choices.roles.find((r) => r.id === view.role)?.label;
    const step = view.choices.steps.find((x) => x.id === view.step)?.label;
    if (role && step) lines.push(`Your role: ${role}, ${step.toLowerCase()}`);
    for (const p of view.parts)
      if (p.text && !focused.includes(p.field)) lines.push(`${p.heading}: ${p.text}`);
  }
  return {
    type: 'stage',
    item: {
      kind: 'text',
      title: focus ? `Loop charter · ${focus.title}` : 'Loop charter',
      body: lines.join('\n') || 'Filling in as we talk.',
    },
    ...(e.segment && { segment: e.segment }),
    ...(e.gen !== undefined && { gen: e.gen }),
  } as UiEvent;
}

/**
 * A UiEvent as the phone gets it, or null for one that stays on the Mac. Screenshots, the mic
 * meter and the Mac's own audio state stay; so does anything that points into this Mac (the
 * stage's local preview URL, paths on disk), which the phone couldn't open anyway.
 */
export function phoneEvent(e: UiEvent): UiEvent | null {
  if (MAC_ONLY.has(e.type)) return null;
  // A bridge line made ahead is the Mac's business; only one to say goes to the phone.
  if (e.type === 'bridge' && e.ahead) return null;
  if (e.type === 'stage') {
    const { images: _images, url: _url, ...rest } = e;
    return scrub(rest) as UiEvent;
  }
  return e;
}

/** Loopback URLs (127.0.0.1, localhost, [::1], 0.0.0.0) and absolute paths into this Mac. */
const LOCAL =
  /^(?:(?:https?|wss?):\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)|file:|\/(?:Users|private|var|tmp|Volumes|System|Library|Applications|opt|etc|home)\/)/i;

export function isLocalRef(s: string): boolean {
  return LOCAL.test(s.trim());
}

/** A copy without any string that's a local URL or path (dropped, not blanked). */
function scrub(v: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (typeof v === 'string') return isLocalRef(v) ? undefined : v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1)).filter((x) => x !== undefined);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const s = scrub(x, depth + 1);
      if (s !== undefined) out[k] = s;
    }
    return out;
  }
  return v;
}

/** Error text for the phone, without this Mac's folder names. */
function privateMessage(m: string): string {
  let out = m.split(inloopHome()).join('~/InTheLoop');
  const home = homedir();
  if (home && home !== '/') out = out.split(home).join('~');
  return out;
}

// ── defaults ─────────────────────────────────────────────────────────────────────────────

const PROJECT = /^[a-z0-9][a-z0-9-]{0,62}$/;

function projectArg(v: unknown): string {
  if (typeof v !== 'string' || !PROJECT.test(v)) throw new Error('not a loop name');
  return v;
}

/** A board's key: null (or absent) for the account's, else a loop's name. */
function boardArg(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  return projectArg(v);
}

function refFor(method: string, arg: unknown): SnapshotRef {
  switch (method) {
    case 'phone:board':
      return { name: 'board', board: boardArg(arg) };
    case 'phone:catalog':
      return { name: 'catalog' };
    case 'phone:settings':
      return { name: 'settings' };
    default:
      return { name: 'moodboards' };
  }
}

function refKey(r: SnapshotRef): string {
  if (r.name === 'loop') return `loop:${r.project}`;
  if (r.name === 'board') return `board:${r.board ?? ''}`;
  return r.name;
}

/** A refused argument (zod) in plain words, rather than its JSON. */
function phoneError(err: unknown): string {
  if (err && typeof err === 'object' && 'issues' in err) {
    const first = (err as { issues: { path: (string | number)[]; message: string }[] }).issues[0];
    return first
      ? `That request wasn’t right (${first.path.join('.') || 'it'}: ${first.message}).`
      : 'That request wasn’t right.';
  }
  return (err as Error).message;
}

function idOf(raw: unknown): string {
  const id = (raw as { id?: unknown } | null)?.id;
  return typeof id === 'string' && id.length >= 1 && id.length <= 80 ? id : 'unknown';
}

function methodOf(raw: unknown): string | undefined {
  const m = (raw as { body?: { method?: unknown } } | null)?.body?.method;
  return typeof m === 'string' ? m.slice(0, 60) : undefined;
}

/** Snapshots from the projects on this Mac, through the service and each project's files. */
export function storeSnapshots(
  service: PhoneService,
  mac: () => string,
  open: (name: string) => ProjectStore = (n) => openProject(n),
  parity: PhoneParity = new PhoneParity(service),
): SnapshotSource {
  return {
    async home() {
      const now = new Date();
      // The week from the start of today, so this morning's meeting is still on the strip.
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const [loops, calendar] = await Promise.all([
        service.call('projects:list', []) as Promise<ProjectSummary[]>,
        service.call('projects:calendar', [from.toISOString(), 7]) as Promise<
          Parameters<typeof homeSnapshot>[0]['calendar']
        >,
      ]);
      const live = service.liveMeeting();
      const filed = phoneFilings(now);
      // Awaited: spreading the promise itself once sent a Today with nothing but the filings.
      const snap = await homeSnapshot({
        mac: mac(),
        now,
        loops,
        calendar,
        open,
        ...(live && {
          live: {
            project: live.project,
            startedAt: live.startedAt,
            ...(live.channel && { channel: live.channel }),
          },
        }),
      });
      // Shared loops (ADR-091) are a beta: the phone shows them only when the Mac has them on.
      const beta = (await service.call('beta:get', []).catch(() => undefined)) as
        | { sharedLoops?: boolean }
        | undefined;
      const withCaps = {
        ...snap,
        mac: { ...snap.mac, capabilities: CAPABILITIES },
        ...(beta?.sharedLoops && { sharedLoops: true }),
      };
      return filed.length ? { ...withCaps, moodboardFiled: filed } : withCaps;
    },
    async loop(project) {
      const store = open(project);
      const base = await loopSnapshot(store, await service.summary(project));
      return {
        ...base,
        work: parity.views.withThumbs(project, base.work),
        ...(await parity.loopDetail(store, project)),
      };
    },
    moodboards: () => parity.moodboards(),
    board: (key) => parity.board(key),
    catalog: () => parity.catalog(),
    settings: () => parity.settings(mac()),
  };
}

/** Saves from a phone filed onto a moodboard in the last day, newest first, for Today. */
export function phoneFilings(now: Date, home = inloopHome()): MoodboardFiled[] {
  const since = now.getTime() - 86_400_000;
  return readFiled(home)
    .filter((r) => r.from !== 'mac' && Date.parse(r.at) >= since)
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      board: r.board,
      boardTitle: r.boardTitle.slice(0, 200),
      by: r.by,
      reason: r.reason.slice(0, 300),
      at: r.at,
    }));
}

/** The library's answer for a phone (ADR-084): at most 40 pieces, each clipped to the protocol. */
export function phoneWorkLibrary(raw: unknown): WorkLibrary {
  const r = (raw ?? {}) as { items?: unknown[]; total?: unknown };
  const items = (Array.isArray(r.items) ? r.items : []).slice(0, 40).flatMap((x) => {
    const i = x as Record<string, unknown>;
    if (typeof i.path !== 'string' || typeof i.project !== 'string') return [];
    const clipTo = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
    const snippet = clipTo(i.snippet, 240);
    return [
      {
        path: clipTo(i.path, 300),
        kind: clipTo(i.kind, 20),
        title: clipTo(i.title, 200),
        ...(typeof i.count === 'number' && Number.isInteger(i.count) && { count: i.count }),
        updatedAt: clipTo(i.updatedAt, 40),
        project: clipTo(i.project, 80),
        projectTitle: clipTo(i.projectTitle, 200),
        isNew: i.isNew === true,
        ...(snippet && { snippet }),
      },
    ];
  });
  return WorkLibrary.parse({
    items,
    total: typeof r.total === 'number' ? Math.max(items.length, Math.floor(r.total)) : items.length,
  });
}
