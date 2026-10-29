import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Answer,
  ProjectSummary,
  SessionLinkInfo,
  UiEvent,
  VoiceSettings,
} from '../app/shared/ipc.js';
import { runBuilder } from '../core/builder/builder.js';
import { closeBrowser } from '../core/builder/screenshot.js';
import { inviteFor } from '../core/calendar/invite.js';
import { inloopHome, loadConfig } from '../core/config.js';
import { promote, rateRun } from '../core/evals/candidates.js';
import type { InLoopLink } from '../core/links.js';
import { changesSince, stageShots } from '../core/meeting/changes.js';
import { writeMeetingPlan } from '../core/meeting/presenter.js';
import { runMeeting } from '../core/meeting/session.js';
import type { StageItem } from '../core/meeting/stage.js';
import { LivePreview } from '../core/preview/live.js';
import { allTasks } from '../core/project/plan.js';
import { createProject, openProject } from '../core/project/scaffold.js';
import { dueBooking } from '../core/project/store.js';
import type { TraceEvent } from '../core/trace/events.js';
import {
  isRunId,
  listRuns,
  loadRun,
  ratingOf,
  runInfo,
  timeline,
  why,
} from '../core/trace/explore.js';
import { billingMode, lastPlanUsage } from '../core/usage.js';
import {
  findWhisperModel,
  MacSayTTS,
  type SpeechToText,
  type TextToSpeech,
  WhisperCppSTT,
} from '../core/voice/providers.js';
import { AppChannel } from './app-channel.js';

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
  /** Promoting a run writes an eval case into the source repo, so only dev builds may. */
  allowPromote: boolean;
}

/** Where a calendar invite should open: a file for the OS to open, or a web page. */
export type CalendarTarget = { kind: 'path' | 'url'; value: string };

const MAX_AUDIO_BYTES = 2_000_000; // ~60s of 16 kHz mono PCM16
const MAX_TEXT = 2000;
const MEETING_ID = /^mtg_[0-9a-z_]{6,60}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

export class InLoopService {
  private channel: AppChannel | undefined;
  private preview: LivePreview | undefined;
  private stt: SpeechToText | undefined;
  private busy = false;
  private transcribing: Promise<unknown> = Promise.resolve();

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
        await createProject(n);
        return this.summary(n);
      }
      case 'voice:get':
        return this.voiceSettings();
      case 'voice:set': {
        const p = (a ?? {}) as Record<string, unknown>;
        return this.saveVoice({
          ...(p.listening === 'always' || p.listening === 'push-to-talk'
            ? { listening: p.listening }
            : {}),
          ...(typeof p.speak === 'boolean' ? { speak: p.speak } : {}),
        });
      }
      case 'meeting:start': {
        const booking = str(b, 64);
        if (booking && !MEETING_ID.test(booking)) throw new Error('not a meeting id');
        return this.startMeeting(str(a, 63) ?? '', booking);
      }
      case 'meeting:say':
        return this.channel?.userTurn(str(a, MAX_TEXT) ?? '', str(b, 200));
      case 'meeting:audio':
        return this.audio(a, str(b, 200));
      case 'meeting:answer':
        return this.channel?.answer(a as Answer);
      case 'meeting:leave':
        return this.channel?.leave();
      case 'tts:stop':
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
        return { info: { ...runInfo(events), ...(rating && { rating }) }, items: timeline(events) };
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

  summary(name: string): ProjectSummary {
    const store = openProject(name);
    const plan = store.readPlan();
    const tasks = allTasks(plan);
    const meetings = store.meetings();
    const held = meetings.filter((m) => m.status === 'held').at(-1);
    const next = meetings
      .filter((m) => m.status === 'scheduled' && m.scheduled_for)
      .sort((x, y) => Date.parse(x.scheduled_for!) - Date.parse(y.scheduled_for!))[0];
    return {
      name,
      title: plan.title || name,
      // A new project's plan says "_Not set yet._"; show nothing rather than raw markdown.
      goal: /^_.*_$/.test(plan.goal.trim()) ? '' : plan.goal,
      openTasks: tasks.filter((t) => t.status === 'todo' || t.status === 'doing').length,
      doneTasks: tasks.filter((t) => t.status === 'done').length,
      ...(held?.ended_at && { lastMeeting: held.ended_at }),
      ...(next?.scheduled_for && { nextMeeting: next.scheduled_for, nextMeetingId: next.id }),
    };
  }

  listProjects(): ProjectSummary[] {
    const home = inloopHome();
    if (!existsSync(home)) return [];
    return readdirSync(home, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() && !e.name.startsWith('.') && existsSync(join(home, e.name, 'plan.md')),
      )
      .map((e) => this.summary(e.name));
  }

  voiceSettings(): VoiceSettings {
    const v = loadConfig().voice;
    return { listening: v.listening, speak: v.speak, sttReady: Boolean(this.stt) };
  }

  private saveVoice(patch: Partial<Pick<VoiceSettings, 'listening' | 'speak'>>): VoiceSettings {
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
  private async warmShots(store: ReturnType<typeof openProject>): Promise<void> {
    const last = store.lastHeldMeeting();
    if (!last) return;
    for (const ch of (await changesSince(store.dir, last)).slice(0, 8)) {
      await stageShots(store.dir, {
        kind: 'before_after',
        page: ch.page,
        before: `${ch.sha}^`,
        after: ch.sha,
      });
    }
  }

  private async startMeeting(name: string, bookingId?: string): Promise<void> {
    if (this.busy) throw new Error('A meeting or build is already running.');
    this.busy = true;
    const emit = this.opts.emit;
    let config: ReturnType<typeof loadConfig>;
    let store: ReturnType<typeof openProject>;
    let preview: LivePreview;
    try {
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
    const tts = this.opts.tts
      ? this.opts.tts(config)
      : config.voice.speak
        ? new MacSayTTS(config.voice.ttsVoice)
        : undefined;
    const channel = new AppChannel(emit, preview, tts, (item) => this.stageImages(store, item));
    this.channel = channel;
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
      try {
        const m = await runMeeting(store, config, channel, {
          liveEdits: config.meeting.liveEdits,
          onEvent,
          ...(bookingId && { bookingId }),
        });
        emit({ type: 'meeting-ended', meetingId: m.meetingId, endedIn: m.endedIn });
        this.channel = undefined;
        // Between meetings: build while the app is open.
        emit({
          type: 'build',
          status: 'started',
          text: 'Working through the plan until your next meeting.',
        });
        const b = await runBuilder(store, config, {
          kind: 'build',
          parentRunId: m.runId,
          meetingId: m.meetingId,
          onEvent: (e) => {
            if (e.type === 'git.commit') {
              emit({
                type: 'build',
                status: 'progress',
                text: (e.data as { message: string }).message.split('\n')[0] ?? '',
              });
            } else if (e.type === 'question.queued') {
              emit({
                type: 'build',
                status: 'progress',
                text: `Question for next time: ${(e.data as { text: string }).text}`,
              });
            } else if (e.type === 'usage.plan') {
              emit(this.usageEvent());
            }
          },
        });
        await this.warmShots(store).catch((err) =>
          console.warn(`[shots] ${(err as Error).message}`),
        );
        await closeBrowser();
        // Then plan the next meeting: the story, the words, and a path for every decision.
        emit({ type: 'build', status: 'progress', text: 'Planning the next meeting.' });
        const prep = await writeMeetingPlan(store, config, { parentRunId: b.runId }).catch(
          (err: Error) => ({ errors: [err.message], script: undefined }),
        );
        if (!prep.script && prep.errors.length)
          console.warn(`[prep] using the fixed script: ${prep.errors.join('; ')}`);
        emit({
          type: 'build',
          status: b.outcome.isError ? 'failed' : 'done',
          text: `${b.state.commits.length} change${b.state.commits.length === 1 ? '' : 's'} committed, ${b.state.questions.length} question${b.state.questions.length === 1 ? '' : 's'} for next time.`,
        });
        emit(this.usageEvent());
      } catch (err) {
        emit({ type: 'error', message: (err as Error).message });
      } finally {
        this.channel = undefined;
        this.busy = false;
        await preview.stop();
      }
    })();
  }

  /** Leaving the app mid-meeting: end it cleanly. */
  shutdown(): void {
    this.channel?.leave();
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
    return {
      project: this.summary(project),
      meetingId: '',
      status: 'now',
      agenda: [],
      changes: last ? (await changesSince(store.dir, last)).length : 0,
    };
  }

  async resolveLink(link: InLoopLink): Promise<SessionLinkInfo> {
    const store = openProject(link.project);
    const meetings = store.meetings();
    const booking = meetings.find((m) => m.id === link.meetingId && m.status === 'scheduled');
    const held = meetings.find(
      (m) => m.status === 'held' && (m.id === link.meetingId || m.scheduled_id === link.meetingId),
    );
    const last = store.lastHeldMeeting();
    return {
      project: this.summary(link.project),
      meetingId: link.meetingId,
      status: booking ? 'booked' : held ? 'held' : 'missing',
      ...(booking?.scheduled_for && { when: booking.scheduled_for }),
      agenda: booking?.agenda ?? [],
      changes: last ? (await changesSince(store.dir, last)).length : 0,
    };
  }
}
