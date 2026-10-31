import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import {
  type Answer,
  type CalendarEvent,
  CLAUDE_VOICES,
  type Notice,
  type ProjectStatus,
  type ProjectSummary,
  type SessionLinkInfo,
  type UiEvent,
  type VoiceSettings,
} from '../app/shared/ipc.js';
import { runBuilder } from '../core/builder/builder.js';
import { COMMIT_PATHS } from '../core/builder/builder-tools.js';
import { closeBrowser, screenshotSite } from '../core/builder/screenshot.js';
import { inviteFor } from '../core/calendar/invite.js';
import { inloopHome, loadConfig } from '../core/config.js';
import {
  type ExportRecord,
  exportToGoogle,
  GOOGLE_APP,
  googleKind,
  latestExports,
  toolsFor,
} from '../core/connectors/google.js';
import { type Connectors, connectorLabel, openConnectors } from '../core/connectors/session.js';
import { promote, rateRun } from '../core/evals/candidates.js';
import type { InLoopLink } from '../core/links.js';
import { parseAnchor } from '../core/meeting/anchor.js';
import { changesSince, stageShots } from '../core/meeting/changes.js';
import { loadPrepared } from '../core/meeting/prepare.js';
import { writeMeetingPlan } from '../core/meeting/presenter.js';
import { runMeeting } from '../core/meeting/session.js';
import type { StageItem } from '../core/meeting/stage.js';
import { LivePreview } from '../core/preview/live.js';
import { ensureHomeBrain, readAboutMe, writeAboutMe } from '../core/project/brain.js';
import { commit, discardChanges } from '../core/project/git.js';
import { listLoops } from '../core/project/loops.js';
import { allTasks } from '../core/project/plan.js';
import { createProject, openProject } from '../core/project/scaffold.js';
import { dueBooking } from '../core/project/store.js';
import type { TraceEvent } from '../core/trace/events.js';
import {
  isRunId,
  listRuns,
  livenessOf,
  loadRun,
  ratingOf,
  runInfo,
  timeline,
  why,
  withLiveness,
} from '../core/trace/explore.js';
import { billingMode, lastPlanUsage } from '../core/usage.js';
import {
  AfplayOut,
  type AudioOut,
  isNaturalVoice,
  KokoroTTS,
  kokoroReady,
  warmKokoro,
} from '../core/voice/kokoro.js';
import {
  findWhisperModel,
  MacSayTTS,
  type SpeechToText,
  type TextToSpeech,
  WhisperCppSTT,
} from '../core/voice/providers.js';
import { listWork } from '../core/work/list.js';
import { AppChannel, prepareLine } from './app-channel.js';
import { buildNotice, NudgeLedger, reminderPlan } from './notices.js';

/**
 * Everything the app does, with no window in it: projects, voice settings, running a meeting
 * and the build after it, the trace viewer's reads, calendar invites and links. A shell drives
 * it with `call(method, args)` and shows the events it emits. Electron calls it in-process
 * (`src/app/main`); any other shell (the SwiftUI spike) talks to it over stdio JSON-RPC
 * (`src/service/stdio.ts`). Every argument arrives untrusted and is checked here, once, for
 * every transport.
 */

export interface ServiceOptions {
  emit: (e: UiEvent) => void;
  /** Speech out. Default: macOS `say` when voice.speak is on. A native shell plays it itself. */
  tts?: (config: ReturnType<typeof loadConfig>) => TextToSpeech | undefined;
  /** Where natural-voice audio plays. Default: `afplay`. The native shell plays it itself. */
  audioOut?: AudioOut;
  /** Promoting a run writes an eval case into the source repo, so only dev builds may. */
  allowPromote: boolean;
  /** The person's connectors through their Claude Code (ADR-022). Tests pass a fake. */
  connectors?: () => Connectors;
}

const CONNECTORS_TTL_MS = 5 * 60_000;

type ConnectorView = { name: string; label: string; status: string; tools: number };

/** Where a calendar invite should open: a file for the OS to open, or a web page. */
export type CalendarTarget = { kind: 'path' | 'url'; value: string };

const MAX_AUDIO_BYTES = 2_000_000; // ~60s of 16 kHz mono PCM16
const MAX_TEXT = 2000;
const MEETING_ID = /^mtg_[0-9a-z_]{6,60}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const iso = (ms: number) => new Date(ms).toISOString();

export class InLoopService {
  private channel: AppChannel | undefined;
  private preview: LivePreview | undefined;
  private stt: SpeechToText | undefined;
  private busy = false;
  /** A voice sample playing in setup or pre-join; a new one, or a meeting, stops it. */
  private previewSpeech: AbortController | undefined;
  private transcribing: Promise<unknown> = Promise.resolve();
  /**
   * Builds (then meeting planning) running in the background, one per project. Joining a
   * project's meeting pauses only that project's job.
   */
  private jobs = new Map<
    string,
    {
      abort: AbortController;
      finished: Promise<void>;
      kind: 'building' | 'planning';
      done: number;
      total: number;
      current?: string;
    }
  >();

  constructor(private opts: ServiceOptions) {
    const model = findWhisperModel(loadConfig().voice.whisperModel);
    if (model) {
      this.stt = new WhisperCppSTT(model);
      void this.stt.warmUp();
    }
  }

  /** The methods a shell may call, by name. The names match the Electron IPC channels. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const [a, b, c, d] = args;
    switch (method) {
      case 'projects:list':
        return this.listProjects();
      case 'projects:create': {
        const n = str(a, 63) ?? '';
        const o = (b ?? {}) as Record<string, unknown>;
        const loop = str(o.loop, 31) ?? str(o.kind, 31);
        const parent = str(o.parent, 63);
        await createProject(n, undefined, { ...(loop && { loop }), ...(parent && { parent }) });
        return this.summary(n);
      }
      case 'work:list': {
        const store = openProject(str(a, 63) ?? '');
        return listWork(join(store.dir, 'site'));
      }
      case 'work:exports': {
        const store = openProject(str(a, 63) ?? '');
        return Object.fromEntries(
          Object.entries(latestExports(store.dir)).map(([k, r]) => [k, googleExport(r)]),
        );
      }
      case 'work:export':
        return this.exportWork(str(a, 63) ?? '', str(b, 500) ?? '');
      case 'connectors:list':
        return this.connectorList(a === true);
      case 'work:preview':
        return this.workPreview(str(a, 63) ?? '', b === true);
      case 'work:note': {
        const store = openProject(str(a, 63) ?? '');
        const text = str(b, MAX_TEXT)?.trim();
        if (!text) throw new Error('Write a note first.');
        return this.leaveNote(store, text, parseAnchor(str(c, 2000)));
      }
      case 'projects:starters':
        return listLoops({
          onProblem: (p, e) => console.warn(`[loops] skipped ${p}: ${e.message}`),
        }).map((l) => {
          const m = (l.defaults.meeting ?? {}) as { lengthMinutes?: number; frequency?: string };
          return {
            id: l.id,
            label: l.label,
            blurb: l.blurb,
            ...(l.author && { author: l.author }),
            source: l.source,
            lengthMinutes: m.lengthMinutes ?? 25,
            frequency: m.frequency ?? 'every 2 days',
          };
        });
      case 'me:get':
        return { name: macUserName() };
      case 'brain:get':
        ensureHomeBrain();
        return readAboutMe();
      case 'brain:set': {
        if (typeof a !== 'string') throw new Error('not text');
        // Refuse rather than quietly cut: the window says so, and nothing is lost.
        if (a.length > 20_000) throw new Error('About me is limited to 20,000 characters.');
        const text = a;
        writeAboutMe(text);
        return undefined;
      }
      case 'projects:calendar': {
        const from = Date.parse(str(a, 40) ?? '');
        const days = Math.min(Math.max(Number(b) || 7, 1), 42);
        if (Number.isNaN(from)) throw new Error('not a date');
        return this.calendar(from, days);
      }
      case 'meeting:speaking': {
        const on = a === true;
        this.saveVoice({ speak: on });
        return this.channel?.setSpeaking(on);
      }
      case 'meeting:play':
        return this.channel?.playLine(str(a, 1200) ?? '');
      case 'voice:get':
        return this.voiceSettings();
      case 'voice:set': {
        const p = (a ?? {}) as Record<string, unknown>;
        const claude = CLAUDE_VOICES.find((v) => v.id === p.claude)?.id;
        if (claude && isNaturalVoice(claude)) void warmKokoro().catch(() => undefined);
        return this.saveVoice({
          ...(p.listening === 'always' || p.listening === 'push-to-talk'
            ? { listening: p.listening }
            : {}),
          ...(typeof p.speak === 'boolean' ? { speak: p.speak } : {}),
          ...(claude && { claude }),
        });
      }
      case 'voice:preview': {
        const id = CLAUDE_VOICES.find((v) => v.id === a)?.id;
        if (!id) throw new Error('not a voice');
        // One preview at a time, and never over a meeting.
        if (this.channel) throw new Error('A meeting is running.');
        this.previewSpeech?.abort();
        const preview = new AbortController();
        this.previewSpeech = preview;
        // A voice that can't load is previewed with the Mac voice, as a meeting would speak.
        if (isNaturalVoice(id)) await warmKokoro().catch(() => undefined);
        if (preview.signal.aborted) return undefined;
        const config = loadConfig();
        const tts = this.speechFor({ ...config, voice: { ...config.voice, claude: id } });
        return tts.speak(
          'Hi, I’m Claude. Between meetings I’ll get the work done, and when we meet I’ll show you what changed.',
          preview.signal,
        );
      }
      case 'meeting:start': {
        const booking = str(b, 64);
        if (booking && !MEETING_ID.test(booking)) throw new Error('not a meeting id');
        return this.startMeeting(str(a, 63) ?? '', booking);
      }
      case 'meeting:say':
        return this.channel?.userTurn(str(a, MAX_TEXT) ?? '', str(b, 2000));
      case 'meeting:audio':
        return this.audio(a, str(b, 2000));
      case 'meeting:answer':
        return this.channel?.answer(a as Answer);
      case 'meeting:leave':
        return this.channel?.leave();
      case 'tts:stop':
        this.previewSpeech?.abort();
        return this.channel?.stopSpeaking();
      case 'trace:runs':
        return {
          groups: listRuns(openProject(str(a, 63) ?? '').dir),
          billing: billingMode(loadConfig()),
        };
      case 'trace:run': {
        const { dir, id } = this.runPath(a, b);
        const events = loadRun(dir, id);
        const rating = ratingOf(dir, id);
        const info = withLiveness(runInfo(events), livenessOf(events));
        return { info: { ...info, ...(rating && { rating }) }, items: timeline(events) };
      }
      case 'trace:why': {
        const r = str(b, 64) ?? '';
        if (!/^(fb_[0-9a-z]+|[0-9a-f]{7,40})$/.test(r))
          throw new Error('not a commit or feedback id');
        return why(openProject(str(a, 63) ?? '').dir, r);
      }
      case 'trace:rate': {
        const r = rateRun(this.runPath(a, b).path, Number(c), str(d, 500) ?? '');
        return { candidate: Boolean(r.candidate) };
      }
      case 'trace:promote': {
        if (!this.opts.allowPromote)
          throw new Error('Eval cases can only be made from a dev build.');
        const n = str(c, 63) ?? '';
        if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(n))
          throw new Error('case names are lowercase-with-dashes');
        return promote(this.runPath(a, b).path, n, 'promoted from the trace viewer');
      }
      case 'calendar:target':
        return this.calendarTarget(a, b, c);
      case 'notices:plan':
        // The reminders the shell should have pending; it replaces whatever else it has.
        return { reminders: reminderPlan(await this.listProjects(), new Date()) };
      case 'join:info': {
        const project = str(a, 63) ?? '';
        const id = str(b, 64);
        if (id && !MEETING_ID.test(id)) throw new Error('not a meeting id');
        return this.joinInfo(project, id);
      }
      default:
        throw new Error(`unknown method ${method}`);
    }
  }

  get inMeeting(): boolean {
    return this.channel !== undefined;
  }

  // ── projects and settings ────────────────────────────────────────────────────────────────

  async summary(name: string): Promise<ProjectSummary> {
    const store = openProject(name);
    const plan = store.readPlan();
    const tasks = allTasks(plan);
    const meetings = store.meetings();
    const held = meetings.filter((m) => m.status === 'held').at(-1);
    const next = meetings
      .filter((m) => m.status === 'scheduled' && m.scheduled_for)
      .sort((x, y) => Date.parse(x.scheduled_for!) - Date.parse(y.scheduled_for!))[0];
    const last = store.lastHeldMeeting();
    const changes = last ? (await changesSince(store.dir, last).catch(() => [])).length : 0;
    const openTasks = tasks.filter((t) => t.status === 'todo' || t.status === 'doing').length;
    const prepared = await loadPrepared(store);
    const now = this.jobs.get(name);
    const status: ProjectStatus =
      this.meetingProject === name
        ? 'in-meeting'
        : now
          ? now.kind
          : !last
            ? 'new'
            : changes > 0
              ? 'ready'
              : openTasks > 0
                ? 'waiting'
                : 'idle';
    const info = store.info();
    return {
      name,
      loop: info.loop,
      ...(info.parent && { parent: info.parent }),
      title: plan.title || name,
      // A new project's plan says "_Not set yet._"; show nothing rather than raw markdown.
      goal: /^_.*_$/.test(plan.goal.trim()) ? '' : plan.goal,
      openTasks,
      doneTasks: tasks.filter((t) => t.status === 'done').length,
      ...(held?.ended_at && { lastMeeting: held.ended_at }),
      ...(next?.scheduled_for && { nextMeeting: next.scheduled_for, nextMeetingId: next.id }),
      status,
      workCount: listWork(join(store.dir, 'site')).length,
      changes,
      openQuestions: store.questions().filter((q) => q.status === 'todo').length,
      ...(now?.kind === 'building' && {
        progress: {
          done: now.done,
          total: now.total,
          ...(now.current && { current: now.current }),
        },
      }),
      ...(prepared && {
        prepared: {
          ...(prepared.script.story && { story: prepared.script.story }),
          segments: prepared.script.segments.length,
          sections: [
            ...new Set(prepared.script.segments.map((x) => x.section).filter(Boolean)),
          ] as string[],
        },
      }),
    };
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return Promise.all(this.projectNames().map((n) => this.summary(n)));
  }

  private projectNames(): string[] {
    const home = inloopHome();
    if (!existsSync(home)) return [];
    return readdirSync(home, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() && !e.name.startsWith('.') && existsSync(join(home, e.name, 'plan.md')),
      )
      .map((e) => e.name);
  }

  /**
   * The home calendar: booked and held meetings, and the stretches Claude spent building, for
   * every project, in [from, from + days).
   */
  calendar(from: number, days: number): CalendarEvent[] {
    const to = from + days * 86_400_000;
    const inRange = (start: number, end: number) => end > from && start < to;
    const events: CalendarEvent[] = [];
    for (const name of this.projectNames()) {
      const store = openProject(name);
      const title = store.readPlan().title || name;
      const minutes = Number(store.preferences()['meeting.lengthMinutes']) || 25;
      for (const m of store.meetings()) {
        if (m.status === 'scheduled' && m.scheduled_for) {
          const start = Date.parse(m.scheduled_for);
          const end = start + minutes * 60_000;
          if (inRange(start, end))
            events.push({
              project: name,
              title,
              kind: 'meeting',
              meetingId: m.id,
              start: iso(start),
              end: iso(end),
            });
        } else if (m.status === 'held' && m.started_at) {
          const start = Date.parse(m.started_at);
          const end = m.ended_at ? Date.parse(m.ended_at) : start + minutes * 60_000;
          if (inRange(start, end))
            events.push({
              project: name,
              title,
              kind: 'held',
              meetingId: m.id,
              start: iso(start),
              end: iso(end),
            });
        }
      }
      for (const g of listRuns(store.dir)) {
        for (const r of [g.run, ...g.children]) {
          if (r.role !== 'builder') continue;
          const start = Date.parse(r.startedAt);
          const end = start + (r.durationMs ?? Date.now() - start);
          if (inRange(start, end))
            events.push({ project: name, title, kind: 'build', start: iso(start), end: iso(end) });
        }
      }
    }
    return events.sort((x, y) => x.start.localeCompare(y.start));
  }

  voiceSettings(): VoiceSettings {
    const v = loadConfig().voice;
    return {
      listening: v.listening,
      speak: v.speak,
      sttReady: Boolean(this.stt),
      claude: v.claude,
      naturalReady: kokoroReady(),
    };
  }

  private get meetingProject(): string | undefined {
    return this.channel ? this.inMeetingFor : undefined;
  }
  private inMeetingFor: string | undefined;

  private saveVoice(
    patch: Partial<Pick<VoiceSettings, 'listening' | 'speak' | 'claude'>>,
  ): VoiceSettings {
    const file = join(inloopHome(), 'config.json');
    const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    raw.voice = { ...(raw.voice ?? {}), ...patch };
    writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
    return this.voiceSettings();
  }

  private usageEvent(estUsd?: number): UiEvent {
    const config = loadConfig();
    const u = lastPlanUsage();
    return {
      type: 'usage',
      billing: billingMode(config),
      ...(u?.fiveHour && { fiveHour: u.fiveHour.utilization }),
      ...(u?.week && { week: u.week.utilization }),
      ...(estUsd !== undefined && { estUsd }),
    };
  }

  // ── voice in ─────────────────────────────────────────────────────────────────────────────

  private async audio(wav: unknown, target: string | undefined): Promise<string> {
    if (!this.stt)
      throw new Error('Speech recognition is not set up. Run `inloop doctor --install`.');
    if (!(wav instanceof ArrayBuffer) || wav.byteLength > MAX_AUDIO_BYTES)
      throw new Error('audio too long');
    // One transcription at a time: each one runs whisper.cpp.
    const job = this.transcribing.then(() => this.stt!.transcribe(Buffer.from(wav)));
    this.transcribing = job.catch(() => undefined);
    const text = await job;
    if (text) this.channel?.userTurn(text, target);
    return text;
  }

  // ── meetings and the build after them ────────────────────────────────────────────────────

  /** Screenshots for the stage, as data URLs (the window can't read the project's files). */
  private async stageImages(
    store: ReturnType<typeof openProject>,
    item: StageItem,
  ): Promise<Record<string, string>> {
    const paths = await stageShots(store.dir, item, store.lastHeldMeeting()?.base_commit);
    return Object.fromEntries(
      Object.entries(paths).map(([k, p]) => [
        k,
        `data:image/png;base64,${readFileSync(p).toString('base64')}`,
      ]),
    );
  }

  /**
   * Renders before/after screenshots for everything built since the last meeting, so the
   * opening shows them without a wait. Runs after a build and alongside the host's first turn.
   */
  private async warmShots(
    store: ReturnType<typeof openProject>,
    signal?: AbortSignal,
  ): Promise<void> {
    const last = store.lastHeldMeeting();
    if (!last) return;
    for (const ch of (await changesSince(store.dir, last)).slice(0, 8)) {
      // Joining a meeting shouldn't wait for screenshots nobody asked for yet.
      if (signal?.aborted) return;
      await stageShots(store.dir, {
        kind: 'before_after',
        page: ch.page,
        before: `${ch.sha}^`,
        after: ch.sha,
      });
    }
  }

  private async startMeeting(name: string, bookingId?: string): Promise<void> {
    if (this.busy) throw new Error('A meeting is already running.');
    this.busy = true;
    this.previewSpeech?.abort();
    const emit = this.opts.emit;
    let config: ReturnType<typeof loadConfig>;
    let store: ReturnType<typeof openProject>;
    let preview: LivePreview;
    try {
      // Joining while Claude is still building this project pauses its build (the person chose
      // to meet now). Other projects keep building.
      await this.pauseBuild(name);
      config = loadConfig();
      store = openProject(name);
      preview = new LivePreview(store.dir);
      this.preview = preview;
      await preview.start();
    } catch (err) {
      // Failing to start mustn't leave the app thinking a meeting is running.
      this.busy = false;
      await this.preview?.stop();
      throw err;
    }
    // Speech is always available, so a line can be played on request with the voice off.
    const tts = this.speechFor(config);
    const channel = new AppChannel(
      emit,
      preview,
      tts,
      (item) => this.stageImages(store, item),
      config.voice.speak,
    );
    this.channel = channel;
    this.inMeetingFor = name;
    emit({ type: 'projects-changed' });
    emit({ type: 'speaking', on: config.voice.speak });
    void this.warmShots(store).catch((err) => console.warn(`[shots] ${(err as Error).message}`));
    emit({
      type: 'stage',
      item: { kind: 'site', caption: 'The site as it stands' },
      url: preview.url(),
    });
    emit(this.usageEvent());

    const onEvent = (e: TraceEvent) => {
      if (e.type === 'phase.transition' && (e.data as { accepted: boolean }).accepted) {
        emit({ type: 'phase', phase: (e.data as { to: string }).to });
      } else if (e.type === 'meeting.scheduled') {
        const data = e.data as { meeting_id: string; when: string };
        emit({ type: 'booked', meetingId: data.meeting_id, when: data.when });
      } else if (e.type === 'usage.plan' || e.type === 'turn.end') {
        emit(
          this.usageEvent(
            e.type === 'turn.end'
              ? (e.data as { total_cost_usd: number }).total_cost_usd
              : undefined,
          ),
        );
      }
    };

    // Run in the background; the shell drives it through calls.
    void (async () => {
      let meetingRun: { runId: string; meetingId: string } | undefined;
      try {
        const m = await runMeeting(store, config, channel, {
          liveEdits: config.meeting.liveEdits,
          onEvent,
          onScript: (script) =>
            emit({
              type: 'plan',
              author: script.author ?? 'code',
              ...(script.story && { story: script.story }),
              segments: script.segments.map((x) => ({
                id: x.id,
                title: x.title,
                kind: x.stage.kind,
                ...(x.section && { section: x.section }),
                ...(x.script && { script: x.script }),
              })),
            }),
          ...(bookingId && { bookingId }),
          sayPreparedOpening: true,
        });
        meetingRun = { runId: m.runId, meetingId: m.meetingId };
        emit({ type: 'meeting-ended', meetingId: m.meetingId, endedIn: m.endedIn });
      } catch (err) {
        emit({ type: 'error', message: (err as Error).message });
      } finally {
        this.channel = undefined;
        this.inMeetingFor = undefined;
        await preview.stop().catch(() => undefined);
      }
      // The build is registered before another meeting may start, so joining again pauses it
      // rather than racing it (Codex review, PR 27).
      if (meetingRun)
        this.buildInBackground(name, store, config, meetingRun.runId, meetingRun.meetingId);
      else emit({ type: 'projects-changed' });
      this.busy = false;
    })();
  }

  /**
   * Between meetings: build while the app is open, then plan the next meeting. Runs in the
   * background so the person can go back home; joining a meeting pauses it.
   */
  private buildInBackground(
    project: string,
    store: ReturnType<typeof openProject>,
    config: ReturnType<typeof loadConfig>,
    parentRunId?: string,
    meetingId?: string,
  ): void {
    const emit = this.opts.emit;
    const abort = new AbortController();
    const open = allTasks(store.readPlan()).filter(
      (t) => t.status === 'todo' || t.status === 'doing',
    );
    const job = {
      abort,
      finished: Promise.resolve(),
      kind: 'building' as 'building' | 'planning',
      done: 0,
      total: open.length,
      current: undefined as string | undefined,
    };
    this.jobs.set(project, job);
    emit({ type: 'projects-changed' });
    const done = (async () => {
      try {
        emit({
          type: 'build',
          project,
          status: 'started',
          text: 'Working through the plan until your next meeting.',
        });
        const b = await runBuilder(store, config, {
          kind: 'build',
          ...(parentRunId && { parentRunId }),
          ...(meetingId && { meetingId }),
          abortController: abort,
          onEvent: (e) => {
            if (e.type === 'git.commit') {
              job.done++;
              emit({
                type: 'build',
                project,
                status: 'progress',
                text: (e.data as { message: string }).message.split('\n')[0] ?? '',
              });
              emit({ type: 'projects-changed' });
            } else if (e.type === 'task.status') {
              const d = e.data as { task_id: string; to: string };
              if (d.to === 'doing') {
                const task = allTasks(store.readPlan()).find((t) => t.id === d.task_id);
                if (task) job.current = task.text;
                emit({ type: 'projects-changed' });
              }
            } else if (e.type === 'question.queued') {
              emit({
                type: 'build',
                project,
                status: 'progress',
                text: `Question for next time: ${(e.data as { text: string }).text}`,
              });
            } else if (e.type === 'usage.plan') {
              emit(this.usageEvent());
            }
          },
        });
        if (abort.signal.aborted) {
          // Paused mid-task: drop the half-done change and any task or feedback marked done but
          // not committed with it; the task picks up again next build.
          await discardChanges(store.dir, COMMIT_PATHS).catch(() => undefined);
          emit({
            type: 'build',
            project,
            status: 'paused',
            text: `Paused for your meeting after ${b.state.commits.length} change${b.state.commits.length === 1 ? '' : 's'}. It picks up again afterwards.`,
          });
          return;
        }
        await this.warmShots(store, abort.signal).catch((err) =>
          console.warn(`[shots] ${(err as Error).message}`),
        );
        await closeBrowser();
        // The build finished; a meeting joined now uses the code-built script.
        if (abort.signal.aborted) return;
        // Then plan the next meeting: the story, the words, and a path for every decision.
        job.kind = 'planning';
        emit({ type: 'projects-changed' });
        emit({ type: 'build', project, status: 'progress', text: 'Planning the next meeting.' });
        const prep = await writeMeetingPlan(store, config, {
          parentRunId: b.runId,
          abortController: abort,
        }).catch((err: Error) => ({ errors: [err.message], script: undefined }));
        if (abort.signal.aborted) return;
        if (!prep.script && prep.errors.length)
          console.warn(`[prep] using the fixed script: ${prep.errors.join('; ')}`);
        const n = b.state.commits.length;
        const q = b.state.questions.length;
        const status = b.outcome.isError ? 'failed' : 'done';
        const notice = await this.buildNotice(project, status, n, q).catch(() => undefined);
        emit({
          type: 'build',
          project,
          status,
          text: `Claude is ready: ${n} change${n === 1 ? '' : 's'} to show${q ? `, ${q} question${q === 1 ? '' : 's'} for you` : ''}. You can meet before the booked time.`,
          ...(notice && { notice }),
        });
        emit(this.usageEvent());
      } catch (err) {
        const notice = await this.buildNotice(project, 'failed', 0, 0).catch(() => undefined);
        emit({
          type: 'build',
          project,
          status: 'failed',
          text: (err as Error).message,
          ...(notice && { notice }),
        });
      } finally {
        if (this.jobs.get(project) === job) this.jobs.delete(project);
        emit({ type: 'projects-changed' });
      }
    })();
    job.finished = done;
  }

  /** The notification a finished build earns, within the nudge limit (notices.ts). */
  private async buildNotice(
    project: string,
    status: 'done' | 'failed',
    changes: number,
    questions: number,
  ): Promise<Notice | undefined> {
    const ledger = new NudgeLedger(inloopHome());
    const now = new Date();
    const d = buildNotice(
      { project: await this.summary(project), status, changes, questions },
      now,
      ledger.last(project),
    );
    if (!d.notice) return undefined;
    ledger.record(project, d.day);
    return d.notice;
  }

  /** Stops a project's background build or planning and waits for it to wind down. */
  private async pauseBuild(project: string): Promise<void> {
    const job = this.jobs.get(project);
    if (!job) return;
    job.abort.abort();
    await job.finished;
  }

  /**
   * On the pre-join screen: make the speech for the prepared opening now (ADR-016), so it
   * starts the moment the person joins rather than after the host's first turn and synthesis.
   */
  private prepareOpening(project: string): void {
    if (this.channel) return;
    const config = loadConfig();
    if (!config.voice.speak || !isNaturalVoice(config.voice.claude)) return;
    void (async () => {
      const store = openProject(project);
      // The first meeting follows the loop's own opening, which has no prepared words.
      if (!store.lastHeldMeeting()) return;
      const words = (await loadPrepared(store))?.script.segments
        .find((s) => s.id === 'opening')
        ?.script?.trim();
      if (!words) return;
      await warmKokoro();
      if (!this.channel) prepareLine(this.speechFor(config), words);
    })().catch((err: Error) =>
      console.warn(`[voice] couldn't prepare the opening: ${err.message}`),
    );
  }

  /**
   * Claude's voice: a natural Kokoro voice through the shell's audio engine (or `afplay`), with
   * the Mac voice speaking until the model is ready; or the Mac voice alone.
   */
  private speechFor(config: ReturnType<typeof loadConfig>): TextToSpeech {
    const mac = this.opts.tts ? this.opts.tts(config) : new MacSayTTS(config.voice.ttsVoice);
    const fallback = mac ?? new MacSayTTS(config.voice.ttsVoice);
    if (!isNaturalVoice(config.voice.claude)) return fallback;
    return new KokoroTTS(config.voice.claude, this.opts.audioOut ?? new AfplayOut(), fallback);
  }

  /**
   * Looking at the work between meetings: a preview server for one project (the meeting's own,
   * while a meeting is on). Off stops it.
   */
  private browse: { project: string; preview: LivePreview } | undefined;
  /** Opens and closes run one at a time, so a preview can't be orphaned (Codex review). */
  private browseQueue: Promise<unknown> = Promise.resolve();
  private workPreview(project: string, on: boolean): Promise<{ origin: string } | null> {
    const next = this.browseQueue.then(() => this.workPreviewNow(project, on));
    this.browseQueue = next.catch(() => undefined);
    return next;
  }
  private async workPreviewNow(project: string, on: boolean): Promise<{ origin: string } | null> {
    if (!on) {
      await this.browse?.preview.stop();
      this.browse = undefined;
      return null;
    }
    if (this.channel && this.inMeetingFor === project && this.preview)
      return { origin: this.preview.origin };
    if (this.browse?.project === project) return { origin: this.browse.preview.origin };
    await this.browse?.preview.stop();
    const store = openProject(project);
    const preview = new LivePreview(store.dir);
    await preview.start();
    this.browse = { project, preview };
    return { origin: preview.origin };
  }

  /**
   * A note on the work between meetings, with what it's about (a pin) and a screenshot of it. It
   * becomes feedback, so the next build or meeting picks it up (ADR-019).
   */
  private connectorCache: { at: number; list: ConnectorView[] } | undefined;

  private openConnectors(): Connectors {
    return (this.opts.connectors ?? openConnectors)();
  }

  /** The person's connectors, from their own Claude Code; asked at most every few minutes. */
  private async connectorList(refresh: boolean): Promise<ConnectorView[]> {
    const cached = this.connectorCache;
    if (cached && !refresh && Date.now() - cached.at < CONNECTORS_TTL_MS) return cached.list;
    const c = this.openConnectors();
    try {
      const list = (await c.servers()).map((s) => ({
        name: s.name,
        label: connectorLabel(s.name),
        status: s.status,
        tools: s.tools.length,
      }));
      this.connectorCache = { at: Date.now(), list };
      return list;
    } finally {
      c.close();
    }
  }

  /**
   * A Google copy of one piece of work, made through the person's own connectors. Only paths
   * on the Work shelf, so the window can't name any other file.
   */
  private async exportWork(project: string, path: string) {
    const store = openProject(project);
    const item = listWork(join(store.dir, 'site')).find((i) => i.path === path);
    const kind = item && googleKind(item.path);
    if (!kind) throw new Error('Only documents, sheets and slide decks go to Google.');
    const c = this.openConnectors();
    try {
      const have = new Set((await c.servers()).flatMap((s) => s.tools));
      if (!toolsFor(kind).every((t) => have.has(t))) throw new Error(CONNECT_GOOGLE);
      return googleExport(await exportToGoogle(c, store.dir, path));
    } finally {
      c.close();
    }
  }

  private async leaveNote(
    store: ReturnType<typeof openProject>,
    text: string,
    anchor: ReturnType<typeof parseAnchor>,
  ): Promise<{ id: string; building: boolean }> {
    let shot: string | undefined;
    if (anchor?.pinned && anchor.selector) {
      const label = `note-${Date.now().toString(36)}`;
      shot = await screenshotSite({
        projectDir: store.dir,
        page: anchor.page,
        selector: anchor.selector,
        viewports: ['desktop'],
        outDir: store.path('feedback/shots'),
        label,
      })
        .then(() => `feedback/shots/${label}-desktop.png`)
        .catch(() => undefined);
    }
    const fb = store.addFeedback({
      text,
      ...(anchor?.selector && { target: anchor.selector }),
      ...(anchor && { page: anchor.page }),
      ...(shot && { shot }),
      meetingId: 'between-meetings',
    });
    // The note becomes a task linked to it, so the builder does it; the next meeting shows it.
    const task = store.updatePlan(
      [{ op: 'add_task', phase: 'Notes between meetings', text, feedback_ids: [fb.id] }],
      `note ${fb.id}`,
    ).added[0]!;
    try {
      // Only the note's own files: a build may be mid-change in site/ (Codex review).
      await commit(
        store.dir,
        `Note between meetings: ${text.slice(0, 60)}`,
        { 'InLoop-Event': 'note', 'InLoop-Feedback': fb.id },
        ['feedback.md', 'plan.md', ...(shot ? [shot] : [])],
      );
    } catch (err) {
      // Undo, so sending the note again doesn't leave a duplicate task behind.
      store.setTaskStatus(task, 'dropped', 'note not saved');
      store.setFeedbackStatus(fb.id, 'dropped');
      throw err;
    }
    // Acted on right away when Claude is free (the owner's choice for small notes); otherwise
    // it waits for the next build.
    const project = basename(store.dir);
    // Not while a meeting is starting or running (busy covers the gap before the channel exists).
    const now = !this.busy && !this.channel && !this.jobs.has(project);
    if (now) this.buildInBackground(project, store, loadConfig());
    this.opts.emit({ type: 'projects-changed' });
    return { id: fb.id, building: now };
  }

  /** Leaving the app mid-meeting: end it cleanly. */
  shutdown(): void {
    this.channel?.leave();
    for (const job of this.jobs.values()) job.abort.abort();
    void this.browse?.preview.stop();
  }

  // ── trace, calendar, links ───────────────────────────────────────────────────────────────

  /** Project names and run ids are validated before any path is built. */
  private runPath(project: unknown, runId: unknown) {
    const store = openProject(str(project, 63) ?? '');
    const id = str(runId, 64) ?? '';
    if (!isRunId(id)) throw new Error('not a run id');
    return { dir: store.dir, id, path: join(store.dir, 'runs', `${id}.jsonl`) };
  }

  private calendarTarget(project: unknown, meetingId: unknown, where: unknown): CalendarTarget {
    const store = openProject(str(project, 63) ?? '');
    const booking = store
      .meetings()
      .find((m) => m.id === str(meetingId, 64) && m.status === 'scheduled');
    if (!booking?.scheduled_for) throw new Error('That meeting is no longer booked.');
    if (where === 'google') return { kind: 'url', value: inviteFor(store, booking).googleUrl };
    // Calendar.app (or whatever opens .ics) shows the event and asks which calendar to add it to.
    if (!booking.invite || !/^meetings\/mtg_[0-9a-z_]+\/invite\.ics$/.test(booking.invite))
      throw new Error('This booking has no invite file.');
    return { kind: 'path', value: join(store.dir, booking.invite) };
  }

  /**
   * The pre-join screen's facts for a project: the booking it fulfils (named, or whichever is
   * due), else an unbooked meeting "now".
   */
  async joinInfo(project: string, meetingId?: string): Promise<SessionLinkInfo> {
    if (meetingId) return this.resolveLink({ kind: 'session', project, meetingId });
    const store = openProject(project);
    const due = dueBooking(store.meetings());
    if (due) return this.resolveLink({ kind: 'session', project, meetingId: due.id });
    const last = store.lastHeldMeeting();
    this.prepareOpening(project);
    return {
      project: await this.summary(project),
      meetingId: '',
      status: 'now',
      agenda: [],
      changes: last ? (await changesSince(store.dir, last)).length : 0,
    };
  }

  async resolveLink(link: InLoopLink): Promise<SessionLinkInfo> {
    // A notification's project link: that project's pre-join, as starting it from home would.
    if (link.kind === 'project') return this.joinInfo(link.project);
    const store = openProject(link.project);
    this.prepareOpening(link.project);
    const meetings = store.meetings();
    const booking = meetings.find((m) => m.id === link.meetingId && m.status === 'scheduled');
    const held = meetings.find(
      (m) => m.status === 'held' && (m.id === link.meetingId || m.scheduled_id === link.meetingId),
    );
    const last = store.lastHeldMeeting();
    return {
      project: await this.summary(link.project),
      meetingId: link.meetingId,
      status: booking ? 'booked' : held ? 'held' : 'missing',
      ...(booking?.scheduled_for && { when: booking.scheduled_for }),
      agenda: booking?.agenda ?? [],
      changes: last ? (await changesSince(store.dir, last)).length : 0,
    };
  }
}

const googleExport = (r: ExportRecord) => ({
  path: r.path,
  app: GOOGLE_APP[r.kind],
  url: r.url,
  exportedAt: r.exportedAt,
});

/** What to tell someone whose Google connector isn't there, or isn't reachable. */
export const CONNECT_GOOGLE =
  'Connect Google Drive in Claude first (claude.ai → Settings → Connectors), with Claude Code signed in to the same Claude account.';

/** The Mac account's full name ("Jack Smith"), else the short user name. Never throws. */
function macUserName(): string {
  try {
    const full = execFileSync('id', ['-F'], { encoding: 'utf8', timeout: 2000 }).trim();
    if (full) return full;
  } catch {}
  try {
    return userInfo().username;
  } catch {
    return '';
  }
}
