import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { REQUEST_ID } from '../app/shared/chat.js';
import { friendlyError } from '../app/shared/errors.js';
import {
  type Answer,
  type ArchivedLoop,
  type ArchiveResult,
  type BookingChange,
  type BrainView,
  type CalendarEvent,
  type CharterView,
  CLAUDE_VOICES,
  type DeleteFacts,
  type GoRequest,
  type LoopDetail,
  type Notice,
  type OpenLinkInfo,
  type PhoneStatus,
  type ProjectStatus,
  type ProjectSummary,
  type SessionLinkInfo,
  type TakeoverResult,
  type UiEvent,
  type VoiceSettings,
} from '../app/shared/ipc.js';
import { formatWhen } from '../app/shared/when.js';
import { toAppearance } from '../core/appearance.js';
import { readBrainLink } from '../core/brain-link.js';
import { runBuilder, stepTotal } from '../core/builder/builder.js';
import { COMMIT_PATHS } from '../core/builder/builder-tools.js';
import { enqueue, ProjectBusy } from '../core/builder/queue.js';
import { closeBrowser, screenshotSite } from '../core/builder/screenshot.js';
import { cancelBooking, moveBooking } from '../core/calendar/bookings.js';
import { inviteFor } from '../core/calendar/invite.js';
import { ConfigSchema, inloopHome, loadConfig } from '../core/config.js';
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
import { fakeJobs } from '../core/evals/fake-jobs.js';
import { type KeyStore, keychain } from '../core/host-keys.js';
import { isHostModel } from '../core/host-model.js';
import { hostName, isOtherHostKind } from '../core/hosts.js';
import {
  applyHostsChange,
  applyHostUse,
  hostsView,
  parseHostsChange,
  setHostKey,
  testHost,
} from '../core/hosts-settings.js';
import { timeId } from '../core/ids.js';
import type { InLoopLink } from '../core/links.js';
import { parseAnchor } from '../core/meeting/anchor.js';
import { changesSince, stageShots } from '../core/meeting/changes.js';
import { settingsHost } from '../core/meeting/host-provider.js';
import {
  type JobEvent,
  type JobSupervisor,
  sharedSupervisor,
} from '../core/meeting/job-supervisor.js';
import { JobBook, WORKING } from '../core/meeting/jobs.js';
import { kickoffLines, loadPrepared, prepareMeeting } from '../core/meeting/prepare.js';
import { writeMeetingPlan } from '../core/meeting/presenter.js';
import { makeRecap } from '../core/meeting/recap.js';
import { repairInterrupted } from '../core/meeting/repair.js';
import { ScreenAssembler, saveScreen, screenPath } from '../core/meeting/screens.js';
import { runMeeting } from '../core/meeting/session.js';
import type { StageItem } from '../core/meeting/stage.js';
import { saveCutOffWork } from '../core/meeting/unfinished.js';
import { savePhoneItem } from '../core/moodboard/inbox.js';
import { MoodboardKeeper } from '../core/moodboard/keeper.js';
import { claudeModel, type MoodModel } from '../core/moodboard/model.js';
import { OuterLoop, startSuggestedLoop } from '../core/outer/outer-loop.js';
import { FolderStart } from '../core/pastwork/folder-start.js';
import { loopName, PastWork } from '../core/pastwork/past-work.js';
import { type PastWorkPaths, tilde } from '../core/pastwork/scan.js';
import { notePhoneFirst, type PhoneFirst } from '../core/phone-firsts.js';
import { LivePreview } from '../core/preview/live.js';
import {
  archiveLoop,
  busyElsewhere,
  deleteLoop,
  deletePreview,
  goneInvite,
  restoreLoop,
} from '../core/project/archive.js';
import {
  addSharedMemory,
  editSharedMemory,
  ensureHomeBrain,
  forgetSharedMemory,
  homeBrainDir,
  MEMORY_RESTORE_MAX,
  MEMORY_TEXT_MAX,
  readAboutMe,
  refreshLoopIndex,
  setLoopLeftOut,
  sharedMemoryList,
  writeAboutMe,
} from '../core/project/brain.js';
import {
  CHARTER,
  CHARTER_FIELDS,
  CHARTER_GROUPS,
  CHARTER_PARTS,
  type Charter,
  isDraftCharter,
} from '../core/project/charter.js';
import { sharedFolderViews, shareFolder, unshareFolder } from '../core/project/folders.js';
import { commit, discardChanges, setCommitIdentity } from '../core/project/git.js';
import {
  archivedMark,
  isActiveLoop,
  isArchived,
  loopNames,
  loopTitle,
  ownLoopDir,
} from '../core/project/loop-folders.js';
import { listLoops } from '../core/project/loops.js';
import { isMode, modeChip } from '../core/project/modes.js';
import { dropTarget, saveToInbox } from '../core/project/moodboard-inbox-shim.js';
import { noteBetweenMeetings } from '../core/project/notes.js';
import { allTasks } from '../core/project/plan.js';
import {
  INVOLVE_INFO,
  INVOLVES,
  isInvolve,
  isRole,
  isStep,
  ROLE_INFO,
  ROLES,
  resolveRole,
  STEP_INFO,
  STEPS,
} from '../core/project/roles.js';
import {
  createProject,
  openProject,
  projectDir,
  startingRhythm,
} from '../core/project/scaffold.js';
import { DESCRIPTION_MAX, dueBooking } from '../core/project/store.js';
import { macTrash, type Trash } from '../core/project/trash.js';
import type { GitHubPort, TokenStore } from '../core/sharing/github.js';
import { commitIdentityFor } from '../core/sharing/identity.js';
import { pausedView, SharedLoops } from '../core/sharing/manager.js';
import type { MergeModel } from '../core/sharing/merge.js';
import type { ElsewhereCard } from '../core/sharing/shared.js';
import { CATCH_UP_MINUTES } from '../core/sharing/shared.js';
import { startFromReview } from '../core/starting/adopt.js';
import {
  discardReview,
  featuredCards,
  reviewFeatured,
  reviewLink,
} from '../core/starting/review.js';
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
import { billingMode, lastPlanUsage, limitResetAt } from '../core/usage.js';
import { VisualKeeper } from '../core/visual/keeper.js';
import { type Rasterize, rasterize } from '../core/visual/raster.js';
import type { VisualChange } from '../core/visual/shared.js';
import { loopHears } from '../core/voice/hears.js';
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
import {
  checkSayAs,
  readSayAs,
  removeSayAs,
  SaidRight,
  sayAsReader,
  setSayAs,
} from '../core/voice/say-as.js';
import { copyWork } from '../core/work/copy.js';
import { type LibraryResult, workLibrary } from '../core/work/library.js';
import { listWork } from '../core/work/list.js';
import type { WorkKind } from '../core/work/render.js';
import { meetingRecords } from '../phone/snapshots.js';
import { AppChannel, prepareLine } from './app-channel.js';
import { BuildLedger } from './build-ledger.js';
import { buildNotice, elsewhereNotice, jobsNotice, NudgeLedger, reminderPlan } from './notices.js';
import { PacedVoice, parseSampleAction, SampleMeeting } from './sample-meeting.js';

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
  /** No speech recognition (the MCP server and the phone bridge's own service don't listen). */
  noSpeech?: boolean;
  /** Claude for moodboard sorting and summaries (ADR-056); tests pass a stub. */
  moodboardModel?: () => MoodModel;
  /** Finding past work (ADR-064): the cheap model, and where Claude Code keeps its folders. */
  pastWorkModel?: () => MoodModel;
  pastWorkPaths?: PastWorkPaths;
  /** Sorting brain dumps and the set-up interview (ADR-069): the cheap model; tests pass a stub. */
  outerModel?: () => MoodModel;
  /** Drawing each loop's picture (ADR-080), and making the phone's copy; tests pass stubs. */
  visualModel?: () => MoodModel;
  visualRaster?: Rasterize;
  /**
   * Shared loops (ADR-091, a beta): tests pass a stand-in GitHub (bare repos in a folder), the
   * token store and Claude's merge. The app uses the real ones.
   */
  sharing?: { github?: GitHubPort; tokens?: TokenStore; merge?: MergeModel; intervalMs?: number };
  /** Keys for other hosts (ADR-101). Default: the macOS Keychain; tests pass one in memory. */
  hostKeys?: KeyStore;
  /** Where a deleted loop's folder goes (ADR-145). Default: the Mac's Trash; tests pass a folder. */
  trash?: Trash;
  /** For tests: the network, for Settings' Test of another host. */
  hostFetch?: typeof fetch;
}

/**
 * The companion phone, as the service reaches it (src/phone/host.ts). Only the Mac app's own
 * service has one (stdio.ts); without it the `phone:*` and `connect:*` methods refuse.
 */
export interface PhonePort {
  status(): PhoneStatus;
  pair(): Promise<PhoneStatus>;
  cancelPair(): Promise<PhoneStatus>;
  unpair(id: string): Promise<PhoneStatus>;
  /** A short name on this Mac for a paired phone, or '' for its own name again. */
  rename(id: string, name: string): Promise<PhoneStatus>;
  connectView(): PhoneStatus['connect'];
  setConnect(on: boolean): Promise<PhoneStatus>;
  approve(invite: string, phone: string, yes: boolean): Promise<PhoneStatus>;
  /** Renames a phone on this Mac ('' forgets the rename) (ADR-067). */
  rename(id: string, name: string): Promise<PhoneStatus>;
}

/** A paired phone's id (LAN) or `c:` + its Connect uid. */
const PHONE_ID = /^(c:[A-Za-z0-9_-]{1,128}|[0-9a-f]{8})$/;
/** Connect invite ids are 32 random bytes, base64url; uids are Firebase's. */
const INVITE_ID = /^[A-Za-z0-9_-]{16,128}$/;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
/** Events a phone meeting keeps, so the window can take it over mid-meeting. */
const REPLAYED = new Set<UiEvent['type']>([
  'hears',
  'preview',
  'host',
  'you',
  'note',
  'plan',
  'speaking',
  'stage',
  'segment',
  'ask',
  'answered',
  'presence',
  'booked',
  'mode',
  'charter',
  'error',
]);
const MAX_REPLAY = 3000;

const CONNECTORS_TTL_MS = 5 * 60_000;

type ConnectorView = { name: string; label: string; status: string; tools: number };

/** Where a calendar invite should open: a file for the OS to open, or a web page. */
export type CalendarTarget = { kind: 'path' | 'url'; value: string };

const MAX_AUDIO_BYTES = 2_000_000; // ~60s of 16 kHz mono PCM16
const MAX_TEXT = 2000;
const MEETING_ID = /^mtg_[0-9a-z_]{6,60}$/;
const WORK_KINDS: WorkKind[] = ['page', 'slides', 'doc', 'sheet', 'image', 'pdf'];
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const iso = (ms: number) => new Date(ms).toISOString();

/** A project's title as Home shows it, or its folder name. */
function projectTitle(store: ReturnType<typeof openProject>, name: string): string {
  try {
    return store.readPlan().title || name;
  } catch {
    return name;
  }
}

/** The cheap model that reads past work (ADR-064) and picked folders (ADR-146). */
const pastWorkModel = () => {
  const config = loadConfig();
  return claudeModel(config, inloopHome(), { role: 'past_work', model: config.models.pastWork });
};

/** An archived loop still has its folder, so a new one with its name takes the next free name. */
function freeName(name: string): string {
  return isActiveLoop(name) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) || !isArchived(name)
    ? name
    : loopName(name, inloopHome());
}

export class InLoopService {
  private channel: AppChannel | undefined;
  /**
   * The last meeting's channel, once it's over: the After card stays up, and a changed rating
   * still reaches it (it replaces the one given).
   */
  private finished: AppChannel | undefined;
  private preview: LivePreview | undefined;
  private stt: SpeechToText | undefined;
  private busy = false;
  /** The loop the meeting that made this busy is in, from its first moment to its last. */
  private busyLoop: string | undefined;
  /** Loops being archived or deleted right now: nothing starts in them (ADR-145). */
  private leaving = new Set<string>();
  /** Sends the live meeting's words for the recognizer again (B23); unset between meetings. */
  private hearsAgain: (() => void) | undefined;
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
  /** Where each loop's build stands, on disk so it survives a quit (build-ledger.ts). */
  private ledger: { home: string; builds: BuildLedger } | undefined;
  private get builds(): BuildLedger {
    const home = inloopHome();
    if (this.ledger?.home !== home) this.ledger = { home, builds: new BuildLedger(home) };
    return this.ledger.builds;
  }

  /** A build the usage limit stopped, waiting for the reset to try again (B6). */
  private limitTimers = new Map<string, NodeJS.Timeout>();

  constructor(private opts: ServiceOptions) {
    const model = opts.noSpeech ? undefined : findWhisperModel(loadConfig().voice.whisperModel);
    if (model) {
      this.stt = new WhisperCppSTT(model);
      void this.stt.warmUp();
    }
  }

  /**
   * Background jobs for every meeting this service runs (ADR-093). They outlive their meeting:
   * one still running when it ends is filed into the project when it finishes, and the meeting
   * gets one notification once nothing of it is left running.
   */
  private supervisor?: JobSupervisor;
  /** Jobs filed after their meeting ended, by meeting, for that meeting's one notification. */
  private lateFiled = new Map<string, number>();
  private jobsFor(config: ReturnType<typeof loadConfig>): JobSupervisor {
    if (!this.supervisor) {
      // `INLOOP_WORKER=fake:<ms>` (smoke tests, voice-timing): a worker with no model, so a
      // driven meeting can hand off and hear an answer for free. Never set by the app.
      const fake = process.env.INLOOP_WORKER;
      const made = fake?.startsWith('fake:') ? fakeJobs(fake).supervisor : sharedSupervisor(config);
      made.watch((e) => this.jobFiled(e));
      this.supervisor = made;
    }
    return this.supervisor;
  }

  private jobFiled(e: JobEvent & { meetingId: string; projectDir: string }): void {
    if (e.type !== 'filed') return;
    // An archived loop keeps the answer, and says nothing about it (ADR-145).
    if (isArchived(basename(e.projectDir))) return;
    const n = (this.lateFiled.get(e.meetingId) ?? 0) + 1;
    this.lateFiled.set(e.meetingId, n);
    if (new JobBook(e.projectDir).forMeeting(e.meetingId).some((j) => WORKING.includes(j.state)))
      return;
    this.lateFiled.delete(e.meetingId);
    const project = basename(e.projectDir);
    let title = project;
    try {
      title = projectTitle(openProject(project), project);
    } catch {
      // A loop that moved or went: the name will do.
    }
    console.log(
      `${new Date().toISOString()} [jobs] ${project}: ${n} filed after meeting ${e.meetingId}`,
    );
    this.opts.emit({
      type: 'jobs-filed',
      project,
      meetingId: e.meetingId,
      count: n,
      notice: jobsNotice(project, title, n),
    });
  }

  /** Moodboards (ADR-056): the window's methods, inbox filing and summaries. */
  private keeper?: MoodboardKeeper;
  private get moodboards(): MoodboardKeeper {
    this.keeper ??= new MoodboardKeeper({
      onChange: () => this.opts.emit({ type: 'moodboard-changed' }),
      onFiled: (r) =>
        this.opts.emit({
          type: 'moodboard-filed',
          id: r.id,
          board: r.board,
          boardTitle: r.boardTitle,
          by: r.by,
          reason: r.reason,
          from: r.from === 'share' ? 'share' : 'phone',
        }),
      model: this.opts.moodboardModel ?? (() => claudeModel()),
      log: (l) => console.error(l),
    });
    return this.keeper;
  }

  /** Finding past work with Claude (ADR-064): what this window's run found, by id. */
  private pastWorkRun?: PastWork;
  private get pastWork(): PastWork {
    this.pastWorkRun ??= new PastWork({
      ...(this.opts.pastWorkPaths && { paths: this.opts.pastWorkPaths }),
      model: this.opts.pastWorkModel ?? pastWorkModel,
      billed: () => (loadConfig().auth.mode === 'inherit-local-cli' ? 'plan' : 'api'),
    });
    return this.pastWorkRun;
  }

  /** Starting a loop from a folder (ADR-146): the folders picked in this run, by id. */
  private folderStartRun?: FolderStart;
  private get folderStart(): FolderStart {
    this.folderStartRun ??= new FolderStart({
      ...(this.opts.pastWorkPaths && { paths: this.opts.pastWorkPaths }),
      model: this.opts.pastWorkModel ?? pastWorkModel,
      billed: () => (loadConfig().auth.mode === 'inherit-local-cli' ? 'plan' : 'api'),
      onProgress: (p) => this.opts.emit({ type: 'folder-start', ...p }),
    });
    return this.folderStartRun;
  }

  /** The Outer Loop (ADR-069): brain dumps, the set-up interview, and what Claude sorted. */
  private outerRun?: OuterLoop;
  private get outer(): OuterLoop {
    this.outerRun ??= new OuterLoop({
      model:
        this.opts.outerModel ??
        (() => {
          const config = loadConfig();
          return claudeModel(config, inloopHome(), {
            role: 'outer_loop',
            model: config.models.outerLoop,
          });
        }),
      ports: {
        // A kept pin goes the way the window's own add does: the board refreshes, Claude reads it.
        pin: (board, item) => {
          this.moodboards.pin(board, item);
        },
        // A kept note goes the way "Tell Claude" does, so it may start a build when Claude is free.
        note: async (loop, text) => {
          await this.leaveNote(openProject(loop), text, undefined);
        },
        createLoop: async (s) => {
          const name = await startSuggestedLoop(s);
          this.opts.emit({ type: 'projects-changed' });
          return name;
        },
      },
      onChange: () => this.opts.emit({ type: 'outer-changed' }),
      log: (l) => console.error(l),
    });
    return this.outerRun;
  }

  /** Each loop's picture (ADR-080). Claude draws only once `startVisuals()` has been called. */
  private visualKeeper?: VisualKeeper;
  private visualsOn = false;
  private get visuals(): VisualKeeper {
    this.visualKeeper ??= new VisualKeeper({
      model:
        this.opts.visualModel ??
        (() => {
          const config = loadConfig();
          return claudeModel(config, inloopHome(), { role: 'visual', model: config.models.visual });
        }),
      raster: this.opts.visualRaster ?? rasterize,
      open: (n) => openProject(n),
      onChange: () => this.opts.emit({ type: 'projects-changed' }),
      log: (l) => console.error(l),
    });
    return this.visualKeeper;
  }

  /**
   * The app's own service: Claude draws loop pictures as loops start and grow (ADR-080). Off in
   * tests and the CLI, so nothing calls Claude unasked there.
   */
  startVisuals(): void {
    this.visualsOn = true;
  }

  /** Draws a loop's picture if it's due (store.ts `drawDue`). */
  private kickVisual(name: string, onlyFirst = false): void {
    if (this.visualsOn) this.visuals.kick(name, onlyFirst);
  }

  /** The app's own service: watch the save inbox and file it, and keep summaries current. */
  startMoodboards(): void {
    this.moodboards.start();
  }

  // ── shared loops (ADR-091, a beta: off unless Settings › Beta turns it on) ───────────────

  /** Shared loops while the beta is on; undefined when it's off, so nothing of it runs. */
  private shared?: SharedLoops;
  /** The app's own service syncs shared loops; tests and the CLI only when they ask. */
  private sharingAllowed = false;

  private get sharedLoopsOn(): boolean {
    return loadConfig().beta.sharedLoops;
  }

  /**
   * The app's own service: shared loops sync while the beta is on. With it off this does
   * nothing: no timers, no network, no files.
   */
  /**
   * Closes out meetings a hard quit left `in_progress` (B13), in every loop. Called once at
   * start, before any meeting of this service's own can begin.
   */
  repairInterrupted(): string[] {
    const repaired: string[] = [];
    const saving: Promise<void>[] = [];
    for (const n of this.projectNames()) {
      try {
        const store = openProject(n);
        const ids = repairInterrupted(store);
        repaired.push(...ids);
        // Marked in the same write that closed the meeting, so a quit before its notes are saved
        // (now, or on an earlier start) leaves it to be done here.
        const unsaved = store.meetings().filter((m) => m.notes_unsaved);
        if (unsaved.length) {
          const cut = unsaved.map((m) => ({ id: m.id, again: !ids.includes(m.id) }));
          saving.push(this.oweBuildFor(n, store, cut));
        }
      } catch {}
    }
    this.repairing = Promise.all(saving).then(() => undefined);
    return repaired;
  }

  /** Set at start while cut-off meetings' notes are being saved; `resumeBuilds` waits for it. */
  private repairing: Promise<void> = Promise.resolve();

  /**
   * What was agreed before the app was force-quit is built, not left for the next meeting (#302).
   * `paused` is the ledger's word for a build that should be running and isn't.
   */
  private async oweBuildFor(
    name: string,
    store: ReturnType<typeof openProject>,
    cut: { id: string; again: boolean }[],
  ): Promise<void> {
    try {
      let left = false;
      for (const { id, again } of cut) {
        left = (await saveCutOffWork(store, id)) || left;
        // An earlier try may have saved the notes and quit before the build was written down.
        if (again && !store.kickoffPending())
          left ||= allTasks(store.readPlan()).some((t) => t.status === 'todo');
      }
      if (left) this.builds.set(name, 'paused');
      for (const { id } of cut) {
        const m = store.meetings().find((x) => x.id === id);
        if (m) store.upsertMeeting({ ...m, notes_unsaved: undefined });
      }
    } catch (err) {
      console.warn(`[repair] ${name}: ${(err as Error).message}`);
    }
  }

  startSharing(): void {
    this.sharingAllowed = true;
    if (this.sharedLoopsOn) this.sharingOn();
  }

  private sharingOn(): SharedLoops {
    if (!this.shared) {
      const config = loadConfig();
      const o = this.opts.sharing ?? {};
      this.shared = new SharedLoops({
        home: inloopHome(),
        ...(o.github && { github: o.github }),
        ...(o.tokens && { tokens: o.tokens }),
        ...(o.merge && { merge: o.merge }),
        ...(o.intervalMs && { intervalMs: o.intervalMs }),
        clientId: process.env.INLOOP_GITHUB_CLIENT_ID || config.sharing.githubClientId,
        onChange: (project, card) => void this.sharedChanged(project, card),
        startBuild: (project) => {
          if (this.busy || this.channel || this.jobs.has(project)) return;
          this.buildInBackground(project, openProject(project), loadConfig());
        },
        isBuilding: (project) => this.jobs.has(project),
        inMeeting: (project) => this.inMeetingFor === project,
        log: (l) => console.error(l),
      });
    }
    // Commits in shared loops say who made them, from any shell, while the beta is on.
    setCommitIdentity(commitIdentityFor);
    if (this.sharingAllowed) this.shared.start();
    return this.shared;
  }

  private sharingOff(): void {
    this.shared?.stop();
    this.shared = undefined;
  }

  /** The shared loops, or a plain refusal while the beta is off. */
  private sharing(): SharedLoops {
    if (!this.sharedLoopsOn)
      throw new Error('Shared loops are off. Turn them on in Settings › Beta.');
    return this.shared ?? this.sharingOn();
  }

  /** Is this loop shared, with the beta on (so the builder rule applies)? */
  private sharedActive(project: string): boolean {
    return Boolean(this.sharedLoopsOn && this.sharing().isShared(project));
  }

  /** Work came in from another Mac, or its state changed: the window reloads, maybe a notice. */
  private async sharedChanged(project: string, card?: ElsewhereCard): Promise<void> {
    let notice: Notice | undefined;
    if (card?.finished) {
      const ledger = new NudgeLedger(inloopHome());
      const d = elsewhereNotice(
        await this.summary(project),
        card,
        new Date(),
        ledger.last(project),
      );
      if (d.notice) {
        ledger.record(project, d.day);
        notice = d.notice;
      }
    }
    this.opts.emit({ type: 'shared', project, ...(notice && { notice }) });
    this.opts.emit({ type: 'projects-changed' });
  }

  private async sharingCall(method: string, a: unknown, b: unknown): Promise<unknown> {
    const sh = this.sharing();
    const project = () => {
      const n = str(a, 63) ?? '';
      openProject(n);
      return n;
    };
    switch (method) {
      case 'sharing:account':
        return sh.account();
      case 'sharing:signin': {
        const how = a === 'gh' ? 'gh' : 'device';
        return sh.signIn(how, (r) => {
          this.opts.emit({ type: 'sharing-signin', ...r });
          if (r.status === 'done') this.opts.emit({ type: 'projects-changed' });
        });
      }
      case 'sharing:signin-cancel':
        sh.cancelSignIn();
        return null;
      case 'sharing:signout':
        return sh.signOut();
      case 'sharing:share': {
        const n = project();
        const login = str(b, 60) ?? '';
        await sh.share(n, login, projectTitle(openProject(n), n));
        return (await this.summary(n)).shared;
      }
      case 'sharing:invite': {
        const n = project();
        await sh.invite(n, str(b, 60) ?? '');
        return (await this.summary(n)).shared;
      }
      case 'sharing:joinable':
        return sh.joinable();
      case 'sharing:join': {
        const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        const invitation = str(o.invitation, 30);
        const repo = str(o.repo, 150);
        const link = str(o.link, 400);
        if (invitation && !/^\d{1,20}$/.test(invitation)) throw new Error('not an invitation');
        const name = await sh.join({
          ...(invitation && { invitation }),
          ...(repo && { repo }),
          ...(link && { link }),
        });
        this.opts.emit({ type: 'projects-changed' });
        this.kickVisual(name, true);
        return this.summary(name);
      }
      case 'sharing:takeover': {
        const n = project();
        if (b === true) await sh.takeOver(n);
        return (await this.summary(n)).shared;
      }
      case 'sharing:seen':
        await sh.seen(project());
        return null;
      case 'sharing:sync': {
        const n = project();
        await sh.syncNow(n);
        return (await this.summary(n)).shared;
      }
      default:
        throw new Error(`unknown method ${method}`);
    }
  }

  /** A save reached the moodboard inbox: the window updates, and filing runs (ADR-056). */
  private moodboardSaved(): void {
    this.moodboards.saved();
  }

  /** The methods a shell may call, by name. The names match the Electron IPC channels. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const [a, b, c, d] = args;
    switch (method) {
      case 'projects:list':
        return this.listProjects();
      case 'projects:create': {
        const n = freeName(str(a, 63) ?? '');
        const o = (b ?? {}) as Record<string, unknown>;
        const title = str(o.title, 80)?.trim();
        const loop = str(o.loop, 31) ?? str(o.kind, 31);
        const parent = str(o.parent, 63);
        const description = str(o.description, DESCRIPTION_MAX)?.trim();
        const length = typeof o.lengthMinutes === 'number' ? o.lengthMinutes : undefined;
        const frequency = str(o.frequency, 40)?.trim();
        await createProject(n, undefined, {
          ...(title && { title }),
          ...(loop && { loop }),
          ...(parent && { parent }),
          ...(description && { description }),
          ...(length !== undefined && { lengthMinutes: length }),
          ...(frequency && { frequency }),
        }).catch((e: Error) => {
          // A new Mac has no git until Apple's command line tools are installed; say that, not
          // "xcrun: error: invalid active developer path".
          if (/xcrun|xcode-select|developer path|spawn git ENOENT/i.test(e.message))
            throw new Error(
              'This Mac needs a free tool from Apple before a loop can start. Use Install at the top of Home.',
            );
          throw e;
        });
        this.kickVisual(n);
        return this.summary(n);
      }
      case 'projects:archive':
        return this.archive(str(a, 63) ?? '');
      case 'projects:restore':
        return this.restore(str(a, 63) ?? '');
      case 'projects:archived':
        return this.archivedLoops();
      case 'projects:before-delete':
        return this.beforeDelete(str(a, 63) ?? '');
      case 'projects:delete':
        return this.deleteLoop(str(a, 63) ?? '');
      case 'booking:move':
        return this.changeBooking(a, b, (s, id) => moveBooking(s, id, str(c, 40) ?? ''));
      case 'booking:cancel':
        return this.changeBooking(a, b, cancelBooking);
      case 'loop:detail':
        return this.loopDetail(str(a, 63) ?? '');
      case 'work:list': {
        const store = openProject(str(a, 63) ?? '');
        return listWork(join(store.dir, 'site'));
      }
      case 'work:library':
        return this.workLibrary(a);
      case 'work:exports': {
        const store = openProject(str(a, 63) ?? '');
        return Object.fromEntries(
          Object.entries(latestExports(store.dir)).map(([k, r]) => [k, googleExport(r)]),
        );
      }
      case 'work:export':
        return this.exportWork(str(a, 63) ?? '', str(b, 500) ?? '');
      case 'work:copy': {
        // A copy that opens anywhere (ADR-150); the shell shares or saves the file it names.
        const store = openProject(str(a, 63) ?? '');
        const title = projectTitle(store, basename(store.dir)) || basename(store.dir);
        return copyWork(store.dir, str(b, 500) ?? '', title);
      }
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
      case 'moodboard:home':
        return this.moodboards.overview();
      case 'moodboard:view':
        return this.moodboards.view(a);
      case 'moodboard:image':
        return this.moodboards.image(a, b, c);
      case 'moodboard:add':
        return this.moodboards.add(a, b);
      case 'moodboard:change':
        return this.moodboards.change(a, b);
      case 'moodboard:read':
        return this.moodboards.readNow(a);
      case 'moodboard:save': {
        // A phone's save (ADR-056): into the inbox once (the hub's ledger), then filed.
        const entry = savePhoneItem(a);
        this.moodboardSaved();
        this.phoneFirst(entry.from === 'share' ? 'share' : 'save');
        return { id: entry.id, saved: true };
      }
      case 'projects:starters':
        // Includes the open loop: the sheet uses its rhythm when nothing is picked. Each rhythm is
        // what a new project would really use, preferences learned everywhere included.
        return listLoops({
          onProblem: (p, e) => console.warn(`[loops] skipped ${p}: ${e.message}`),
        }).map((l) => ({
          id: l.id,
          label: l.label,
          blurb: l.blurb,
          ...(l.author && { author: l.author }),
          source: l.source,
          ...startingRhythm(l),
          // The role this kind of loop starts with, if it suggests one (ADR-055).
          ...((l.defaults.role || l.defaults.mode) && {
            role: (() => {
              const r = resolveRole({}, l.defaults);
              return { id: r.role, label: ROLE_INFO[r.role].label, step: STEP_INFO[r.step].label };
            })(),
          }),
          ...(l.firstMeeting.deliverable && { deliverable: l.firstMeeting.deliverable }),
          ...(l.card?.promise && { promise: l.card.promise }),
          ...(l.card?.after && { after: l.card.after }),
        }));
      case 'starting:featured':
        return featuredCards();
      case 'starting:review': {
        // A featured id, or a link as pasted: checked and fetched in core, GitHub only (ADR-065).
        const o = (a ?? {}) as Record<string, unknown>;
        const deps = { summarize: this.opts.moodboardModel?.() ?? claudeModel() };
        const featured = str(o.featured, 41);
        if (featured) return reviewFeatured(featured, deps);
        return reviewLink(str(o.link, 300) ?? '', deps);
      }
      case 'starting:start': {
        const id = str(a, 40) ?? '';
        const o = (b ?? {}) as Record<string, unknown>;
        const n = freeName(str(o.name, 63) ?? '');
        const title = str(o.title, 80)?.trim();
        await startFromReview(id, { name: n, ...(title && { title }) });
        this.opts.emit({ type: 'projects-changed' });
        return this.summary(n);
      }
      case 'starting:cancel':
        discardReview(str(a, 40) ?? '');
        return undefined;
      // Folders of existing work a loop's Claude may read (ADR-110). `folders:add` is reached
      // only through the Mac shell's folder picker (never from the phone: not in PHONE_METHODS).
      case 'folders:list':
        return sharedFolderViews(openProject(str(a, 63) ?? '').dir);
      case 'folders:add': {
        const name = str(a, 63) ?? '';
        const store = openProject(name);
        const v = shareFolder(
          store.dir,
          str(b, 4096) ?? '',
          c === 'meeting' ? 'meeting' : 'picker',
          {
            inloopHome: inloopHome(),
          },
        );
        if (v.ok) this.opts.emit({ type: 'loop-changed', project: name });
        return {
          folders: sharedFolderViews(store.dir),
          ...(v.ok ? { added: v.path } : { refused: v.reason }),
        };
      }
      case 'folders:remove': {
        const name = str(a, 63) ?? '';
        const store = openProject(name);
        if (unshareFolder(store.dir, str(b, 4096) ?? ''))
          this.opts.emit({ type: 'loop-changed', project: name });
        return sharedFolderViews(store.dir);
      }
      // Starting from a folder (ADR-146). `folderstart:pick` is reached only through the Mac
      // shell's folder window, like `folders:add`; everything after it goes by id.
      case 'folderstart:pick':
        return this.folderStart.pick(str(a, 4096) ?? '');
      case 'folderstart:look':
        return this.folderStart.look(a);
      case 'folderstart:read':
        return this.folderStart.read(a);
      case 'folderstart:cancel':
        this.folderStart.cancel(a);
        return undefined;
      case 'folderstart:start': {
        const r = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
        const name = await this.folderStart.start(a, {
          title: str(r.title, 200) ?? '',
          ...(r.parts && typeof r.parts === 'object' ? { parts: r.parts as Charter } : {}),
          ...(Array.isArray(r.agenda) && { agenda: r.agenda.slice(0, 20) as string[] }),
        });
        this.opts.emit({ type: 'projects-changed' });
        return this.summary(name);
      }
      case 'pastwork:available':
        return { available: this.pastWork.available() };
      case 'pastwork:list':
        return this.pastWork.list();
      case 'pastwork:read':
        return this.pastWork.read(a);
      case 'pastwork:sources':
        return this.pastWork.sources();
      case 'pastwork:ideas': {
        const r = (a ?? {}) as Record<string, unknown>;
        return this.pastWork.ideas({
          aboutMe: r.aboutMe === true,
          memory: r.memory === true,
          claudeMd: r.claudeMd === true,
          folderNotes: r.folderNotes === true,
          ...(typeof r.pasted === 'string' && { pasted: r.pasted.slice(0, 100_000) }),
          keepInAboutMe: r.keepInAboutMe === true,
        });
      }
      case 'pastwork:add': {
        const o = (b ?? {}) as Record<string, unknown>;
        const name = await this.pastWork.add(a, { pinNotes: o.pinNotes === true });
        this.opts.emit({ type: 'projects-changed' });
        return this.summary(name);
      }
      case 'pastwork:log':
        return this.pastWork.readLog();
      case 'charter:get':
        return this.charterView(str(a, 63) ?? '');
      case 'charter:set': {
        const name = str(a, 63) ?? '';
        const store = openProject(name);
        const p = (b ?? {}) as Record<string, unknown>;
        const parts = (p.parts ?? {}) as Record<string, unknown>;
        const patch: Charter = {};
        for (const f of CHARTER_FIELDS) {
          const v = parts[f];
          if (typeof v === 'string') patch[f] = v.slice(0, 2000);
        }
        // Saving the sheet, even unchanged, checks a draft from a starting point, past work or an
        // idea: the charter is rewritten with the usual line, and stops saying "check it". The
        // sheet always sends `parts`; a role-only change (a new loop's role, from the phone)
        // leaves the draft to check.
        if (
          Object.keys(patch).length ||
          (p.parts !== undefined && isDraftCharter(store.read(CHARTER)))
        )
          store.saveCharter(patch, { by: 'person' });
        const role = isRole(p.role) ? p.role : undefined;
        const step = isStep(p.step) ? p.step : undefined;
        const involve = isInvolve(p.involve) ? p.involve : undefined;
        if (role || step || involve)
          store.setRole({
            ...(role && { role }),
            ...(step && { step }),
            ...(involve && { involve }),
            quote: 'changed by hand in the loop charter',
            via: 'app',
          });
        this.opts.emit({ type: 'projects-changed' });
        this.opts.emit({ type: 'loop-changed', project: name });
        return this.charterView(name);
      }
      case 'charter:drop': {
        const name = str(a, 63) ?? '';
        const store = openProject(name);
        const d = (b ?? {}) as Record<string, unknown>;
        const kind = d.kind === 'image' || d.kind === 'link' || d.kind === 'text' ? d.kind : null;
        if (!kind) throw new Error('Drop a picture, a link or some words.');
        // Refused rather than cut: a cut base64 picture would still pass the type check.
        if (typeof d.image === 'string' && d.image.length > 2_200_000)
          throw new Error('That picture is over 1.5 MB.');
        const image = str(d.image, 2_200_000)?.replace(/^data:image\/[a-z]+;base64,/, '');
        if (image && !/^[A-Za-z0-9+/=\s]+$/.test(image))
          throw new Error('That picture couldn’t be read.');
        const url = str(d.url, 2000);
        const title = str(d.title, 300);
        const text = str(d.text, 5000);
        const item = saveToInbox({
          from: 'mac',
          target: dropTarget(name, store.info().parent),
          kind,
          ...(url && { url }),
          ...(title && { title }),
          ...(text && { text }),
          ...(image && { bytes: Buffer.from(image, 'base64') }),
        });
        return { id: item.id };
      }
      case 'visual:get':
        return this.visuals.view(str(a, 63) ?? '');
      case 'visual:set':
        return this.visuals.change(
          str(a, 63) ?? '',
          visualChange(b),
          c === 'phone' ? 'phone' : 'mac',
        );
      case 'outer:view':
        return this.outer.view();
      case 'outer:dump':
        return this.outer.addDump(a, b === 'phone' ? 'phone' : 'mac');
      case 'outer:interview':
        return this.outer.addInterview(a, b === 'phone' ? 'phone' : 'mac');
      case 'outer:decide':
        return this.outer.decide(a, b, c);
      case 'outer:retry':
        return this.outer.retry(a);
      case 'outer:dismiss':
        return this.outer.dismissOffer(a);
      case 'me:get':
        return { name: macUserName(), appearance: loadConfig().me.appearance };
      case 'me:set': {
        // Only the look, checked field by field; anything else in the patch is ignored.
        const p = (a ?? {}) as Record<string, unknown>;
        const appearance = toAppearance(p.appearance, loadConfig().me.appearance);
        this.writeConfig((raw) => {
          raw.me = { ...(raw.me && typeof raw.me === 'object' ? raw.me : {}), appearance };
        });
        this.opts.emit({ type: 'settings-changed' });
        return { name: macUserName(), appearance };
      }
      case 'brain:get':
        ensureHomeBrain();
        return readAboutMe();
      case 'brain:set': {
        if (typeof a !== 'string') throw new Error('not text');
        // Refuse rather than quietly cut: the window says so, and nothing is lost.
        if (a.length > 20_000) throw new Error('About me is limited to 20,000 characters.');
        const text = a;
        writeAboutMe(text);
        this.opts.emit({ type: 'settings-changed' });
        return undefined;
      }
      case 'brain:view':
        ensureHomeBrain();
        return this.brainView();
      case 'brain:change':
        this.changeBrain(a);
        this.opts.emit({ type: 'settings-changed' });
        return this.brainView();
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
        // A phone's copy of the voice settings is out of date now (ADR-067).
        queueMicrotask(() => this.opts.emit({ type: 'settings-changed' }));
        return this.saveVoice({
          ...(p.listening === 'always' || p.listening === 'push-to-talk'
            ? { listening: p.listening }
            : {}),
          ...(typeof p.speak === 'boolean' ? { speak: p.speak } : {}),
          ...(typeof p.talk === 'boolean' ? { talk: p.talk } : {}),
          ...(claude && { claude }),
          ...(p.presenter === 'classic' || p.presenter === 'orb' ? { presenter: p.presenter } : {}),
          ...(isHostModel(p.host) && { host: p.host }),
          // The phone may pick the host already set up on the Mac (ADR-101), never a new one.
          ...(isOtherHostKind(p.host) && { otherHost: p.host }),
        });
      }
      // ── More hosts (ADR-101): Settings › Who hosts, on the Mac only (never the phone) ──────
      case 'hosts:get':
        return hostsView(loadConfig(), this.hostKeys);
      case 'hosts:set': {
        const change = parseHostsChange(a);
        this.writeConfig((raw) => applyHostsChange(raw, change));
        queueMicrotask(() => this.opts.emit({ type: 'settings-changed' }));
        return hostsView(loadConfig(), this.hostKeys);
      }
      case 'hosts:use': {
        const p = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        const kind = p.kind === 'claude' || isOtherHostKind(p.kind) ? p.kind : undefined;
        if (!kind) throw new Error('not a host');
        const change = kind === 'claude' ? undefined : parseHostsChange(a);
        this.writeConfig((raw) => {
          if (change) applyHostsChange(raw, change);
          applyHostUse(raw, kind, p.consent === true);
        });
        queueMicrotask(() => this.opts.emit({ type: 'settings-changed' }));
        return hostsView(loadConfig(), this.hostKeys);
      }
      case 'hosts:key':
        await setHostKey(this.hostKeys, loadConfig(), a);
        queueMicrotask(() => this.opts.emit({ type: 'settings-changed' }));
        return hostsView(loadConfig(), this.hostKeys);
      case 'hosts:test':
        return testHost(this.hostKeys, loadConfig(), a, {
          ...(this.opts.hostFetch && { fetch: this.opts.hostFetch }),
        });
      // How Claude says a word (ADR-111): the list in Settings, and hearing one.
      case 'says:list':
        return readSayAs(inloopHome());
      case 'says:set': {
        const v = setSayAs(inloopHome(), a, b);
        if (!v.ok) throw new Error(v.reason);
        // The phone's own voice reads the list from its Settings snapshot (B22).
        queueMicrotask(() => {
          this.opts.emit({ type: 'settings-changed' });
          this.hearsAgain?.();
        });
        return readSayAs(inloopHome());
      }
      case 'says:remove':
        if (removeSayAs(inloopHome(), a))
          queueMicrotask(() => {
            this.opts.emit({ type: 'settings-changed' });
            this.hearsAgain?.();
          });
        return readSayAs(inloopHome());
      case 'says:hear': {
        // The word said as typed (`like`), or as saved; never over a meeting.
        const word = str(a, 60) ?? '';
        const saved = readSayAs(inloopHome()).find(
          (e) => e.word.toLowerCase() === word.trim().toLowerCase(),
        );
        const v = b === undefined || b === null ? undefined : checkSayAs(word, b);
        if (v && !v.ok) throw new Error(v.reason);
        const entry = v?.ok ? v.entry : saved;
        if (!entry) throw new Error('Write how it sounds first.');
        if (this.channel) throw new Error('A meeting is running.');
        this.previewSpeech?.abort();
        const preview = new AbortController();
        this.previewSpeech = preview;
        const config = loadConfig();
        if (isNaturalVoice(config.voice.claude)) await warmKokoro().catch(() => undefined);
        if (preview.signal.aborted) return undefined;
        // This one correction alone, on the bare voice: what's heard is what saving it gives.
        const tts = new SaidRight(this.voiceFor(config), () => [entry]);
        await tts.speak(`${entry.word}.`, preview.signal);
        return undefined;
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
        // It says so (`fellBack`), so nobody picks "Heart" on the strength of the Mac voice.
        let fellBack = false;
        if (isNaturalVoice(id))
          await warmKokoro().catch(() => {
            fellBack = true;
          });
        if (preview.signal.aborted) return undefined;
        const config = loadConfig();
        const tts = this.speechFor({ ...config, voice: { ...config.voice, claude: id } });
        await tts.speak(
          'Hi, I’m Claude. Between meetings I’ll get the work done, and when we meet I’ll show you what changed.',
          preview.signal,
        );
        return { fellBack };
      }
      case 'meeting:start': {
        // (project, booking?, options?), or (project, options) when there's no booking.
        const booking = str(b, 64);
        if (booking && !MEETING_ID.test(booking)) throw new Error('not a meeting id');
        const o = [b, c].find((v) => v && typeof v === 'object' && !Array.isArray(v)) as
          | Record<string, unknown>
          | undefined;
        const opt = [b, c, d].find((v) => v && typeof v === 'object' && !Array.isArray(v)) as
          | Record<string, unknown>
          | undefined;
        return this.startMeeting(str(a, 63) ?? '', booking, {
          ...((o ?? opt)?.channel === 'phone' && { channel: 'phone' as const }),
          ...(opt?.kind === 'catch-up' && { kind: 'catch-up' as const }),
        });
      }
      case 'meeting:say': {
        // A typed message is acknowledged only when a meeting took it, so the window can offer
        // Retry instead of showing it as sent (Codex 06).
        if (!this.channel) throw new Error("The meeting isn't running.");
        const id = str(c, 32);
        return this.channel.userTurn(
          str(a, MAX_TEXT) ?? '',
          str(b, 2000),
          id && REQUEST_ID.test(id) ? id : undefined,
        );
      }
      case 'meeting:screen': {
        // A screenshot from the phone (ADR-081), in one part or several (Connect's 64 KB).
        if (!this.channel || !this.inMeetingFor) throw new Error("The meeting isn't running.");
        const r = this.screens.add(a);
        const sent = a as { id: string; part: number };
        if (r.complete) {
          const s = r.screen;
          const path = saveScreen(openProject(this.inMeetingFor).dir, s);
          this.channel.screen({
            id: s.id,
            path,
            ...(s.width && { width: s.width }),
            ...(s.height && { height: s.height }),
            ...(s.note && { note: s.note }),
            from: s.from,
            // A frame from a live share: why the phone picked it, and whether it waits for a line.
            ...(s.why && { why: s.why }),
            ...(s.hold && { hold: true }),
            ...(s.ask && { ask: s.ask }),
          });
        }
        return { id: sent.id, part: sent.part, complete: r.complete || Boolean(r.repeat) };
      }
      case 'meeting:sharing': {
        // ([{ on }]): the phone started or stopped sharing its screen live. A stop that comes
        // after the meeting ended has nothing left to stop.
        const o = (a ?? {}) as Record<string, unknown>;
        if (typeof o.on !== 'boolean') throw new Error('not a sharing state');
        return this.channel?.sharing(o.on) ?? { ok: true };
      }
      case 'meeting:job': {
        // A background job's chip (ADR-093): Tell me, Cancel; and from a phone, that it showed
        // a revision (`seen`) or played the answer (`heard`), ADR-095.
        const o = (a ?? {}) as Record<string, unknown>;
        const id = str(o.id, 40) ?? '';
        const action = o.action;
        if (!/^job_[0-9a-z]{4,30}$/.test(id)) throw new Error('not a job id');
        if (action !== 'tell' && action !== 'cancel' && action !== 'seen' && action !== 'heard')
          throw new Error('not a job action');
        if (!this.channel) return { ok: true };
        return this.channel.jobCall({
          id,
          action,
          ...(typeof o.rev === 'number' && { rev: o.rev }),
        });
      }
      case 'meeting:jobs':
        // Every job of the meeting on now, for a screen that reconnects (ADR-095).
        return this.channel?.jobs() ?? { jobs: [] };
      case 'meeting:floor': {
        const f = ((a ?? {}) as Record<string, unknown>).floor;
        if (
          f !== 'idle' &&
          f !== 'listening' &&
          f !== 'hearing' &&
          f !== 'thinking' &&
          f !== 'speaking'
        )
          throw new Error('not a floor');
        // `hold`: the window says the person is muted or typing, so no nudge (ADR-102).
        const hold = ((a ?? {}) as Record<string, unknown>).hold;
        return (
          this.channel?.setFloor(f, typeof hold === 'boolean' ? hold : undefined) ?? { ok: true }
        );
      }
      case 'meeting:next':
        // The phone's Next: the plan's next section, as the window's Next does with meeting:go.
        if (!this.channel) throw new Error('No meeting is running.');
        return this.channel.next();
      case 'meeting:cut': {
        // The phone cut Claude off in a meeting it voices (ADR-078): where, so the host knows
        // and every screen marks the line.
        const c = (a ?? {}) as Record<string, unknown>;
        const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 4000) : '');
        this.channel?.cutOnPhone({
          said: s(c.said),
          unsaid: s(c.unsaid),
          ...(s(c.text) && { text: s(c.text) }),
        });
        return { ok: true };
      }
      case 'questions:answer':
        return this.answerQuestion(a, b, c);
      case 'meeting:takeover':
        // (talk?): the native shell reads whether to start the mic; nothing else is taken.
        return this.takeover();
      case 'phone:list':
        return this.phonePort().status();
      case 'phone:pair':
        // ('start' | 'cancel'), start by default.
        if (a !== undefined && a !== null && a !== 'start' && a !== 'cancel')
          throw new Error('not a pairing action');
        return a === 'cancel' ? this.phonePort().cancelPair() : this.phonePort().pair();
      case 'phone:unpair': {
        const id = str(a, 140) ?? '';
        if (!PHONE_ID.test(id)) throw new Error('not a phone id');
        return this.phonePort().unpair(id);
      }
      case 'phone:rename': {
        // The Mac's own name for a phone, from Settings › Your phone; it wins on this Mac.
        const id = str(a, 140) ?? '';
        if (!PHONE_ID.test(id)) throw new Error('not a phone id');
        if (typeof b !== 'string' || b.length > 200) throw new Error('not a name');
        return this.phonePort().rename(id, b);
      }
      case 'connect:status':
        return this.phonePort().connectView();
      case 'connect:set':
        if (typeof a !== 'boolean') throw new Error('on or off');
        return this.phonePort().setConnect(a);
      case 'connect:approve': {
        const invite = str(a, 128) ?? '';
        const phone = str(b, 128) ?? '';
        if (!INVITE_ID.test(invite)) throw new Error('not an invite id');
        if (!UID.test(phone)) throw new Error('not a phone id');
        if (typeof c !== 'boolean') throw new Error('approve or deny');
        return this.phonePort().approve(invite, phone, c);
      }
      case 'meeting:audio':
        return this.audio(a, str(b, 2000));
      case 'meeting:answer':
        if (!this.channel && this.finished?.takesRatingChange(a))
          return this.finished.answer(a as Answer);
        return this.channel?.answer(a as Answer);
      case 'build:retry':
        return this.retryBuild(str(a, 63) ?? '');
      case 'meeting:leave':
        return this.channel?.leave();
      case 'sample:start':
        return this.startSample();
      case 'sample:leave':
        return this.sample?.end();
      case 'sample:do':
        return this.sample?.act(parseSampleAction(a));
      case 'sample:work':
        return this.sample?.work() ?? [];
      case 'meeting:away':
        // The phone app left the foreground (true) or the person pressed Resume (false): ADR-083.
        if (typeof a !== 'boolean') throw new Error('away or back');
        return this.channel?.away(a);
      case 'tts:stop':
        this.previewSpeech?.abort();
        return this.channel?.stopSpeaking();
      case 'meeting:go':
        return this.channel?.go(goRequest(a));
      case 'meeting:page': {
        // The same shape the window accepts from the preview (look.ts).
        const page = str(a, 130);
        if (page && /^[A-Za-z0-9._/-]{1,120}(#\d{1,3})?$/.test(page))
          this.channel?.showingPage(page);
        return;
      }
      case 'meeting:put-back': {
        const c = (a ?? {}) as Record<string, unknown>;
        const rev = (v: unknown) => (typeof v === 'string' && v.length <= 64 ? v : '');
        return (
          this.channel?.putBack({ before: rev(c.before), after: rev(c.after) }) ?? {
            ok: false,
            why: 'unknown',
            message: 'There is no meeting.',
          }
        );
      }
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
      case 'recap:make':
        // The end screen's recap picture (B31): the shell asks where to save a copy.
        return makeRecap(openProject(str(a, 63) ?? ''));
      case 'notices:plan':
        // The reminders the shell should have pending; it replaces whatever else it has.
        return { reminders: reminderPlan(await this.listProjects(), new Date()) };
      case 'join:info': {
        const project = str(a, 63) ?? '';
        const id = str(b, 64);
        if (id && !MEETING_ID.test(id)) throw new Error('not a meeting id');
        if (c === 'catch-up') return this.catchUpInfo(project);
        return this.joinInfo(project, id);
      }
      case 'brainapp:get':
        return { ...readBrainLink(), search: loadConfig().brainApp.search };
      case 'brainapp:set': {
        // Brain, the notes app (ADR-108): only In the Loop's own switch lives here.
        const p = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        if (typeof p.search === 'boolean') {
          const on = p.search;
          this.writeConfig((raw) => {
            raw.brainApp = { ...(raw.brainApp ?? {}), search: on };
          });
        }
        return { ...readBrainLink(), search: loadConfig().brainApp.search };
      }
      case 'beta:get':
        return { sharedLoops: this.sharedLoopsOn };
      case 'beta:set': {
        const p = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        if (typeof p.sharedLoops === 'boolean') {
          const on = p.sharedLoops;
          this.writeConfig((raw) => {
            raw.beta = { ...(raw.beta ?? {}), sharedLoops: on };
          });
          // Off: sync pauses; shared loops keep their files and remote, untouched. On: resumes.
          if (on && this.sharingAllowed) this.sharingOn();
          if (!on) this.sharingOff();
          this.opts.emit({ type: 'projects-changed' });
        }
        return { sharedLoops: this.sharedLoopsOn };
      }
      case 'sharing:account':
      case 'sharing:signin':
      case 'sharing:signin-cancel':
      case 'sharing:signout':
      case 'sharing:share':
      case 'sharing:invite':
      case 'sharing:joinable':
      case 'sharing:join':
      case 'sharing:takeover':
      case 'sharing:seen':
      case 'sharing:sync':
        return this.sharingCall(method, a, b);
      default:
        throw new Error(`unknown method ${method}`);
    }
  }

  /**
   * A loop's page (ADR-087): its plan and its last meetings as minutes, read the way the
   * iPhone's loop page reads them (snapshots.ts), without the transcript lines.
   */
  private async loopDetail(name: string): Promise<LoopDetail> {
    const store = openProject(name);
    const plan = store.readPlan();
    const meetings = await meetingRecords(store);
    return {
      plan: {
        phases: plan.phases.slice(0, 30).map((p) => ({
          title: p.title,
          tasks: p.tasks.slice(0, 100).map((t) => ({ id: t.id, text: t.text, status: t.status })),
        })),
      },
      meetings: meetings.slice(0, 5).map(({ excerpt: _excerpt, ...m }) => m),
    };
  }

  /** The loop charter as the window shows it (ADR-055). */
  private charterView(name: string): CharterView {
    const store = openProject(name);
    const c = store.charter();
    const r = store.role();
    const group = new Map(CHARTER_GROUPS.flatMap((g) => g.fields.map((f) => [f, g.title])));
    // Where it came from (a starting point, past work or an idea) and whether the charter is
    // still that draft: one mark, the charter's "Drafted from …" line (ADR-064, ADR-065).
    const from = store.origin();
    const draft = isDraftCharter(store.read(CHARTER));
    return {
      ...(from?.kind === 'starting-point' && {
        startedFrom: {
          kind: 'starting-point' as const,
          repo: from.repo,
          sha: from.sha,
          tier: from.tier,
          ...(from.name && { name: from.name }),
          draft,
        },
      }),
      ...(from?.kind === 'past-work' && {
        startedFrom: {
          kind: 'past-work' as const,
          ...(from.folder && { folder: tilde(from.folder) }),
          ...(from.name && { name: from.name }),
          draft,
        },
      }),
      ...(from?.kind === 'idea' && { startedFrom: { kind: 'idea' as const, draft } }),
      project: name,
      role: r.role,
      step: r.step,
      involve: r.involve,
      roleChosen: r.source === 'set' || r.source === 'mode',
      parts: CHARTER_FIELDS.map((f) => ({
        field: f,
        heading: CHARTER_PARTS[f].heading,
        hint: CHARTER_PARTS[f].hint,
        group: group.get(f) ?? '',
        text: c[f] ?? '',
      })),
      choices: {
        roles: ROLES.map((id) => ({
          id,
          label: ROLE_INFO[id].label,
          line: ROLE_INFO[id].line,
          step: ROLE_INFO[id].step,
          involve: ROLE_INFO[id].involve,
        })),
        steps: STEPS.map((id) => ({ id, label: STEP_INFO[id].label, line: STEP_INFO[id].line })),
        involves: INVOLVES.map((id) => ({
          id,
          label: INVOLVE_INFO[id].label,
          line: INVOLVE_INFO[id].line,
        })),
      },
    };
  }

  get inMeeting(): boolean {
    return this.channel !== undefined;
  }

  /** A change to the rating of the meeting that just ended: taken with no meeting running. */
  takesRatingChange(answer: unknown): boolean {
    return !this.channel && this.finished?.takesRatingChange(answer) === true;
  }

  /** The meeting running now, for the phone's Today: which project, since when, from where. */
  liveMeeting():
    | {
        project: string;
        startedAt: string;
        channel: 'mac' | 'phone';
        title?: string;
        runId?: string;
        meetingId?: string;
      }
    | undefined {
    return this.channel && this.inMeetingFor && this.live
      ? { project: this.inMeetingFor, ...this.live }
      : undefined;
  }
  private live:
    | {
        startedAt: string;
        channel: 'mac' | 'phone';
        title?: string;
        /** From the meeting's first trace event: the phone's log lines carry them (ADR-086). */
        runId?: string;
        meetingId?: string;
      }
    | undefined;
  /** A phone meeting's events so far, for a window that takes it over (`meeting:takeover`). */
  private meetingLog: UiEvent[] | undefined;
  private phone: PhonePort | undefined;

  /** The companion phone, once the Mac app's service has made it (stdio.ts). */
  setPhone(phone: PhonePort): void {
    this.phone = phone;
  }

  /**
   * The phone did something for the first time (ADR-066): noted, and the window hears through a
   * fresh `phone-status`, so its tips stop suggesting it and the iPhone guide ticks it off.
   */
  private phoneFirst(what: PhoneFirst): void {
    try {
      if (!notePhoneFirst(what)) return;
    } catch (err) {
      console.warn(`[phone] couldn't note the first ${what}: ${(err as Error).message}`);
      return;
    }
    if (this.phone) this.opts.emit({ type: 'phone-status', status: this.phone.status() });
  }

  private phonePort(): PhonePort {
    if (!this.phone) throw new Error('The phone isn’t available in this version of the app.');
    return this.phone;
  }

  /**
   * Take over: a meeting running from the phone moves to the Mac. Claude's voice comes back as
   * the person has it set (for this meeting; nothing is saved), the phone becomes a follower
   * (Today shows the meeting on the Mac), and the window gets the meeting so far to replay into
   * the room. The native shell starts the mic when this succeeds.
   */
  private async takeover(): Promise<TakeoverResult> {
    const name = this.inMeetingFor;
    if (!this.channel || !name || this.live?.channel !== 'phone')
      throw new Error('There’s no meeting on your phone to take over.');
    const project = await this.summary(name);
    // Checked again: the meeting may have ended while the summary was read.
    if (!this.channel || this.inMeetingFor !== name || this.live?.channel !== 'phone')
      throw new Error('That meeting has ended.');
    this.live = { ...this.live, channel: 'mac' };
    // In the replay too, so the room starts with the voice as it now is.
    this.channel.setVoicedOnPhone(false);
    this.channel.setSpeaking(loadConfig().voice.speak);
    const note: UiEvent = {
      type: 'note',
      text: 'You took this meeting over on the Mac. Your phone follows along.',
    };
    this.meetingLog?.push(note);
    this.opts.emit(note);
    const events = this.meetingLog ?? [];
    this.meetingLog = undefined;
    this.opts.emit({ type: 'phone-meeting' });
    this.opts.emit({ type: 'projects-changed' });
    return { project, events };
  }

  /**
   * An open question answered between meetings (from the phone): the person's own words go into
   * questions.md as the answer, so the next build and the meeting plan read them.
   */
  private async answerQuestion(
    project: unknown,
    id: unknown,
    text: unknown,
  ): Promise<{ id: string; answered: true }> {
    const store = openProject(str(project, 63) ?? '');
    const qid = str(id, 64) ?? '';
    if (!/^q_[0-9a-z]+$/.test(qid)) throw new Error('not a question id');
    const answer = str(text, MAX_TEXT)?.trim();
    if (!answer) throw new Error('Write an answer first.');
    const q = store.questions().find((x) => x.id === qid);
    if (!q) throw new Error('That question is no longer there.');
    if (q.status !== 'todo') throw new Error('That question was already answered.');
    store.answerQuestion(qid, answer, 'phone');
    try {
      // Committed at once: pausing a build discards uncommitted changes to questions.md, and the
      // phone has been told it's saved (Codex review).
      await commit(
        store.dir,
        `Answer from the phone: ${answer.slice(0, 60)}`,
        { 'InLoop-Event': 'answer', 'InLoop-Question': qid },
        ['questions.md'],
      );
    } catch (err) {
      store.reopenQuestion(qid);
      throw err;
    }
    this.opts.emit({ type: 'projects-changed' });
    return { id: qid, answered: true };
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
          : store.kickoffPending()
            ? 'new'
            : changes > 0
              ? 'ready'
              : openTasks > 0
                ? 'waiting'
                : 'idle';
    const info = store.info();
    const { mode } = store.mode();
    const started = store.startedFrom();
    const origin = store.origin();
    let visual: ProjectSummary['visual'];
    try {
      visual = this.visuals.summary(name);
    } catch {}
    // A shared loop (ADR-091): its people and states with the beta on; one quiet line with it off.
    const shared = this.sharedLoopsOn
      ? await this.sharing()
          .view(name)
          .catch(() => undefined)
      : pausedView(store.dir);
    return {
      name,
      ...(visual && { visual }),
      ...(shared && { shared }),
      loop: info.loop,
      mode,
      modeChip: roleChip(store, mode, info.loop),
      role: store.role().role,
      // A loop inside an archived or deleted one shows on its own (ADR-145).
      ...(info.parent && isActiveLoop(info.parent) && { parent: info.parent }),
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
      ...(started && {
        startedFrom: { repo: started.repo, ...(started.name && { name: started.name }) },
      }),
      ...(origin?.kind === 'past-work' &&
        origin.via === 'folder' && {
          startedFolder: {
            name: origin.name ?? '',
            read: Boolean(store.charter().what),
            agenda: origin.agenda ?? [],
          },
        }),
      ...(!now && this.builds.last(name) && { lastBuild: this.builds.last(name) }),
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

  /**
   * The work library (ADR-084): one loop's work or every loop's, newest first, with what's new
   * since each loop's last meeting, searched by title, kind, loop and the words inside. Args
   * `{ query?, project?, kinds?, limit? }`, each checked.
   */
  private async workLibrary(raw: unknown): Promise<LibraryResult> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const project = str(o.project, 63);
    const kinds = Array.isArray(o.kinds)
      ? o.kinds.filter(
          (k): k is WorkKind => typeof k === 'string' && WORK_KINDS.includes(k as WorkKind),
        )
      : undefined;
    const limit = typeof o.limit === 'number' && Number.isFinite(o.limit) ? o.limit : undefined;
    const names = this.projectNames().filter((n) => !project || n === project);
    const loops = await Promise.all(
      names.map(async (n) => {
        const s = await this.summary(n);
        return {
          name: n,
          title: s.title,
          dir: openProject(n).dir,
          ...(s.lastMeeting && { lastMeeting: s.lastMeeting }),
        };
      }),
    );
    const query = str(o.query, 200);
    return workLibrary(loops, {
      ...(query && { query }),
      ...(project && { project }),
      ...(kinds?.length && { kinds }),
      ...(limit !== undefined && { limit }),
    });
  }

  async listProjects(): Promise<ProjectSummary[]> {
    // Home refreshes on every change, so the person's copy of the index stays current (ADR-032).
    if (existsSync(homeBrainDir())) refreshLoopIndex();
    const names = this.projectNames();
    // A loop with no picture yet (an older one, or one made elsewhere) gets Claude's first.
    for (const n of names) {
      try {
        this.kickVisual(n, true);
      } catch {}
    }
    // One loop whose files can't be read (a corrupt sessions.json, say) mustn't blank Home for
    // every other loop: it shows as that one loop, unreadable.
    return Promise.all(names.map((n) => this.summary(n).catch(() => unreadableSummary(n))));
  }

  /** What Claude remembers across projects, for the About me sheet. */
  private brainView(): BrainView {
    return {
      memories: sharedMemoryList(),
      loops: refreshLoopIndex().map((l) => ({
        name: l.name,
        title: l.title,
        goal: l.goal,
        leftOut: l.leftOut,
      })),
    };
  }

  /** Applies one change from the About me sheet. Everything from the window is checked. */
  private changeBrain(raw: unknown): void {
    const c = (raw ?? {}) as Record<string, unknown>;
    const id = (v: unknown) => {
      if (typeof v !== 'string' || !/^mem_[0-9a-z]{1,20}$/.test(v)) throw new Error('not a memory');
      return v;
    };
    const words = (v: unknown, max = MEMORY_TEXT_MAX) => {
      if (typeof v !== 'string' || !v.trim()) throw new Error('A memory needs some words.');
      if (v.length > max) throw new Error(`A memory is limited to ${max} characters.`);
      return v;
    };
    switch (c.op) {
      case 'edit':
        if (!editSharedMemory(id(c.id), words(c.text))) throw new Error('That memory is gone.');
        return;
      case 'forget':
        forgetSharedMemory(id(c.id));
        return;
      case 'restore': {
        const m = (c.memory ?? {}) as Record<string, unknown>;
        const from = typeof m.from === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(m.from);
        const pref =
          typeof m.key === 'string' &&
          /^[a-zA-Z][\w.]{0,60}$/.test(m.key) &&
          typeof m.value === 'string' &&
          m.value.length <= 60;
        const position = Number.isInteger(m.position) ? (m.position as number) : undefined;
        addSharedMemory({
          id: id(m.id),
          ...(position !== undefined && position >= 0 && { position }),
          kind: m.kind === 'dont' ? 'dont' : 'do',
          text: words(m.text, MEMORY_RESTORE_MAX),
          evidence: 'put back by you',
          project: from ? (m.from as string) : 'you',
          ...(pref && { key: m.key as string, value: m.value as string }),
        });
        return;
      }
      case 'leave-out': {
        if (typeof c.name !== 'string') throw new Error('not a project');
        setLoopLeftOut(c.name, c.leftOut === true);
        return;
      }
      default:
        throw new Error('unknown change');
    }
  }

  private projectNames(): string[] {
    const home = inloopHome();
    return loopNames(home);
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
      talk: v.talk,
      sttReady: Boolean(this.stt),
      claude: v.claude,
      naturalReady: kokoroReady(),
      presenter: loadConfig().meeting.presenter,
      host: loadConfig().models.host,
      ...this.otherHostNow(),
    };
  }

  private get hostKeys(): KeyStore {
    return this.opts.hostKeys ?? keychain;
  }

  /** The host set up in Settings › More hosts that runs the next meeting, if any (ADR-101). */
  private otherHostNow(): Pick<VoiceSettings, 'otherHost' | 'otherHosts'> {
    const config = loadConfig();
    // Every host set up and agreed to, whether or not it's the one in use: the phone can pick
    // one again after going back to Claude (Codex on #118).
    const ready = (['gemini', 'openai-compatible'] as const).flatMap((kind) => {
      const s = settingsHost({ hosts: { ...config.hosts, use: kind } });
      return s && !('problem' in s)
        ? [{ kind, name: hostName(kind, s.baseUrl), model: s.model }]
        : [];
    });
    const current = ready.find((h) => h.kind === config.hosts.use);
    return {
      ...(current && { otherHost: current }),
      ...(ready.length && { otherHosts: ready }),
    };
  }

  private get meetingProject(): string | undefined {
    return this.channel ? this.inMeetingFor : undefined;
  }
  private inMeetingFor: string | undefined;
  /** Screenshots from the phone, put together part by part (ADR-081). */
  private screens = new ScreenAssembler();

  private saveVoice(
    patch: Partial<
      Pick<VoiceSettings, 'listening' | 'speak' | 'claude' | 'talk' | 'presenter' | 'host'> & {
        otherHost: 'gemini' | 'openai-compatible';
      }
    >,
  ): VoiceSettings {
    this.writeConfig((raw) => {
      const { presenter, host, otherHost, ...voice } = patch;
      raw.voice = { ...(raw.voice ?? {}), ...voice };
      // Which model hosts: read when a meeting starts, so it applies from the next one (ADR-076).
      // Choosing a Claude is choosing Claude to host, over any other host (ADR-101).
      if (host) {
        raw.models = { ...(raw.models ?? {}), host };
        applyHostUse(raw, 'claude', false);
      }
      // Back to the other host already set up and agreed to: nothing new is agreed here.
      if (otherHost) {
        const hosts = { ...((raw.hosts as Record<string, unknown> | undefined) ?? {}) };
        hosts.use = otherHost;
        const next = { ...raw, hosts };
        const ok = settingsHost(ConfigSchema.parse(next));
        if (!ok || 'problem' in ok) throw new Error('Set that host up on the Mac first.');
        raw.hosts = hosts;
      }
      if (presenter) {
        // A meeting's style, not the voice's; it applies to a meeting in progress at once.
        raw.meeting = { ...(raw.meeting ?? {}), presenter };
        this.channel?.setPresenter(presenter);
      }
    });
    return this.voiceSettings();
  }

  /** Changes `~/InTheLoop/config.json` in place, keeping whatever else is in it. */
  private writeConfig(change: (raw: Record<string, Record<string, unknown> | undefined>) => void) {
    const file = join(inloopHome(), 'config.json');
    // loadConfig first: it sets a damaged file aside, so this never throws on one.
    loadConfig();
    const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    change(raw);
    // Whole file or nothing (a rename): a write cut off halfway left a file nothing could read.
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
    renameSync(tmp, file);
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
      throw new Error(
        'Claude can’t hear you on this Mac yet. Allow Speech Recognition for In the Loop in System Settings, under Privacy & Security, or type instead.',
      );
    if (!(wav instanceof ArrayBuffer) || wav.byteLength > MAX_AUDIO_BYTES)
      throw new Error('audio too long');
    // One transcription at a time: each one runs whisper.cpp.
    const job = this.transcribing.then(() => this.stt!.transcribe(Buffer.from(wav)));
    this.transcribing = job.catch(() => undefined);
    const text = await job;
    // Words that arrive after the meeting ended have nowhere to go; that isn't a mishearing.
    if (text) {
      try {
        this.channel?.userTurn(text, target);
      } catch {
        return '';
      }
    }
    return text;
  }

  // ── meetings and the build after them ────────────────────────────────────────────────────

  /** Screenshots for the stage, as data URLs (the window can't read the project's files). */
  private async stageImages(
    store: ReturnType<typeof openProject>,
    item: StageItem,
  ): Promise<Record<string, string>> {
    if (item.kind === 'screen') {
      // A screenshot from the phone (ADR-081), whatever Claude is pointing at in it.
      const jpeg = readFileSync(screenPath(store.dir, item.id)).toString('base64');
      return { screen: `data:image/jpeg;base64,${jpeg}` };
    }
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

  /**
   * `channel: 'phone'`: the meeting is taken from the companion phone. Claude's voice is off for
   * this meeting only (the saved setting is untouched), and the Mac's microphone stays closed:
   * the native shell opens it only when its own window starts a meeting.
   */
  private async startMeeting(
    name: string,
    bookingId?: string,
    opts: { channel?: 'phone'; kind?: 'catch-up' } = {},
  ): Promise<void> {
    if (this.busy) throw new Error('A meeting is already running.');
    if (this.leaving.has(name)) throw new Error('This loop is being put away.');
    // A real meeting (from the phone, say) always wins over the sample.
    this.sample?.end();
    openProject(name);
    this.busy = true;
    this.busyLoop = name;
    // How long each step of the start took, for one line in the shell log once Claude speaks.
    const started = Date.now();
    const marks: [string, number][] = [];
    const mark = (what: string) => marks.push([what, Date.now()]);
    this.previewSpeech?.abort();
    const fromPhone = opts.channel === 'phone';
    this.meetingLog = fromPhone ? [] : undefined;
    // A phone meeting's room events are kept, so the window can take it over mid-meeting.
    const emit = (e: UiEvent) => {
      const log = this.meetingLog;
      if (log && REPLAYED.has(e.type)) {
        log.push(e);
        if (log.length > MAX_REPLAY) log.splice(0, log.length - MAX_REPLAY);
      }
      this.opts.emit(e);
    };
    let config: ReturnType<typeof loadConfig>;
    let store: ReturnType<typeof openProject>;
    let preview: LivePreview;
    // A shared loop (ADR-091, beta on): pull first, claim the builder, say this Mac is meeting.
    const shared = this.sharedActive(name);
    const meetingId = timeId('mtg');
    let sharedNotes: string[] = [];
    // This meeting paused the loop's build, so the build is owed again if the meeting fails.
    let pausedBuild = false;
    let catchUpScript: Awaited<ReturnType<SharedLoops['catchUp']>> | undefined;
    try {
      if (opts.kind === 'catch-up') {
        if (!shared) throw new Error('A catch-up is for a shared loop.');
        catchUpScript = await this.sharing().catchUp(name);
        if (!catchUpScript) throw new Error('Nothing new from the other Mac to catch up on.');
      }
    } catch (err) {
      this.busy = false;
      throw err;
    }
    try {
      // Joining while Claude is still building this project pauses its build (the person chose
      // to meet now). Other projects keep building.
      await this.pauseBuild(name);
      mark('build paused');
      pausedBuild = this.builds.get(name)?.state === 'paused';
      // With this Mac's own build paused, so a pull never lands under it.
      if (shared) {
        sharedNotes = await this.sharing()
          .beforeMeeting(name, meetingId)
          .catch((err: Error) => {
            console.warn(`[sharing] ${name}: ${err.message}`);
            return [];
          });
        mark('shared loop pulled');
      }
      config = loadConfig();
      store = openProject(name);
      preview = new LivePreview(store.dir);
      this.preview = preview;
      await preview.start();
      mark('preview');
    } catch (err) {
      // Failing to start mustn't leave the app thinking a meeting is running.
      this.busy = false;
      this.meetingLog = undefined;
      await this.preview?.stop();
      // Nor leave the build it paused for this meeting stopped for good.
      if (pausedBuild) this.buildInBackground(name, openProject(name), loadConfig());
      throw err;
    }
    // Speech is always available, so a line can be played on request with the voice off.
    const tts = this.speechFor(config);
    const speak = fromPhone ? false : config.voice.speak;
    const channel = new AppChannel(
      emit,
      preview,
      tts,
      (item) => this.stageImages(store, item),
      speak,
      config.meeting.presenter,
      fromPhone,
    );
    channel.setBridge(config.meeting.bridge);
    this.channel = channel;
    this.finished = undefined;
    this.inMeetingFor = name;
    const title = fromPhone ? projectTitle(store, name) : undefined;
    this.live = {
      startedAt: new Date().toISOString(),
      channel: fromPhone ? 'phone' : 'mac',
      ...(title && { title }),
    };
    emit({ type: 'projects-changed' });
    // The window says so, with Take over (it isn't in this meeting's room).
    if (fromPhone) {
      this.opts.emit({ type: 'phone-meeting', project: name, ...(title && { title }) });
      this.phoneFirst('meeting');
    }
    emit({ type: 'speaking', on: speak });
    // The recognizer listens for this loop's words (B23); again once the script is made, and when
    // the charter or a pronunciation changes mid-meeting.
    let heardScript: Parameters<typeof loopHears>[0]['segments'];
    let heardStory: string | undefined;
    const sendHears = () => {
      try {
        const plan = store.readPlan();
        emit({
          type: 'hears',
          words: loopHears({
            loop: name,
            planTitle: plan.title,
            planGoal: plan.goal,
            charter: store.charter(),
            phases: plan.phases,
            segments: heardScript,
            story: heardStory,
            says: this.saidLike(),
          }),
        });
      } catch (err) {
        console.warn(`[hears] ${(err as Error).message}`);
      }
    };
    sendHears();
    this.hearsAgain = sendHears;
    if (fromPhone)
      emit({
        type: 'note',
        text: 'This meeting is on your phone. Claude’s voice is off on the Mac.',
      });
    void this.warmShots(store).catch((err) => console.warn(`[shots] ${(err as Error).message}`));
    // Nothing goes on stage yet: the meeting opens on its opening segment (the agenda, what
    // changed, the charter) as soon as its plan is ready, and the window shows the plan
    // meanwhile. Opening on the site showed a new loop's placeholder page, then the agenda
    // seconds later (the owner, Nov 1). The window still learns where the work is served, for
    // the stage's Work menu.
    emit({ type: 'preview', url: preview.url() });
    emit(this.usageEvent());

    const onEvent = (e: TraceEvent) => {
      if (e.type === 'run.start') mark('plan');
      else if (e.type === 'session.init' && !marks.some(([w]) => w === 'Claude ready'))
        mark('Claude ready');
      else if (e.type === 'stage.show' && !marks.some(([w]) => w === 'stage')) mark('stage');
      else if (e.type === 'assistant.text' && !marks.some(([w]) => w === 'first words')) {
        mark('first words');
        let at = started;
        const steps = marks.map(([w, t]) => {
          const d = `${w} +${((t - at) / 1000).toFixed(1)} s`;
          at = t;
          return d;
        });
        console.log(
          `${new Date().toISOString()} [meeting] start ${fromPhone ? 'on the phone' : 'on the Mac'}: ${steps.join(' · ')} (${((Date.now() - started) / 1000).toFixed(1)} s to Claude's first words)`,
        );
      }
      if (this.live && !this.live.runId && e.run_id)
        this.live = {
          ...this.live,
          runId: e.run_id,
          ...(e.meeting_id && { meetingId: e.meeting_id }),
        };
      if (e.type === 'phase.transition' && (e.data as { accepted: boolean }).accepted) {
        emit({ type: 'phase', phase: (e.data as { to: string }).to });
      } else if (e.type === 'mode.set' || e.type === 'role.set') {
        const to = store.mode().mode;
        if (isMode(to))
          emit({ type: 'mode', mode: to, chip: roleChip(store, to, store.info().loop) });
        if (e.type === 'role.set') {
          emit({ type: 'charter', charter: this.charterView(name) });
          sendHears();
        }
      } else if (e.type === 'charter.saved') {
        emit({ type: 'charter', charter: this.charterView(name) });
        sendHears();
      } else if (e.type === 'voice.corrected') {
        sendHears();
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
      // Why it stopped early, and whether it left work behind (#302).
      let stoppedBy: string | undefined;
      const planBefore = store.planRevision();
      try {
        const m = await runMeeting(store, config, channel, {
          liveEdits: config.meeting.liveEdits,
          jobs: this.jobsFor(config),
          ...(shared && { meetingId, sharedNotes }),
          ...(catchUpScript && { script: catchUpScript.script }),
          onEvent,
          onScript: (script) => {
            heardScript = script.segments;
            heardStory = script.story;
            sendHears();
            channel.setPlan(
              script.segments.map((x) => ({
                id: x.id,
                title: x.title,
                stage: x.stage,
                ...(x.beats?.length && { beats: x.beats }),
              })),
            );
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
            });
          },
          ...(bookingId && { bookingId }),
          sayPreparedOpening: true,
        });
        // The host stopped answering: say so, instead of "That's a wrap" and a build that would
        // hit the same wall. What was said is kept, and is built below when Claude can be reached.
        // It still goes out as the meeting's end, so every screen (a phone over Connect too)
        // closes the meeting; `failed` is what the Mac's stage shows instead of the wrap-up.
        if (!m.hostFailed) meetingRun = { runId: m.runId, meetingId: m.meetingId };
        else stoppedBy = m.hostFailed;
        emit({
          type: 'meeting-ended',
          meetingId: m.meetingId,
          endedIn: m.endedIn,
          ...(m.hostFailed && { failed: m.hostFailed }),
        });
      } catch (err) {
        emit({ type: 'error', message: (err as Error).message });
      } finally {
        const onPhone = this.live?.channel === 'phone';
        this.finished = channel;
        this.channel = undefined;
        this.inMeetingFor = undefined;
        this.live = undefined;
        this.meetingLog = undefined;
        // A meeting that failed sends no meeting-ended: the recognizers forget its words here.
        this.hearsAgain = undefined;
        emit({ type: 'hears', words: [] });
        if (onPhone) this.opts.emit({ type: 'phone-meeting' });
        await preview.stop().catch(() => undefined);
      }
      // The build is registered before another meeting may start, so joining again pauses it
      // rather than racing it (Codex review, PR 27). Whatever throws here, the next meeting may
      // still start (Codex review, PR 105).
      try {
        // A picture asked for in the meeting ("make it blue"), or a loop the kickoff just defined.
        this.kickVisual(name);
        // A shared loop: this Mac builds only if it holds the builder (it took the meeting, and no
        // other Mac is still working); otherwise its notes are pushed for the Mac that does. The
        // beta may have been turned off during the meeting: then there's no builder rule.
        const mayBuild =
          !shared ||
          !this.sharedLoopsOn ||
          (await Promise.resolve()
            .then(() => this.sharing().afterMeeting(name, meetingId))
            .catch((err: Error) => {
              console.warn(`[sharing] ${name}: ${err.message}`);
              return true;
            }));
        if (meetingRun && mayBuild)
          this.buildInBackground(name, store, config, meetingRun.runId, meetingRun.meetingId);
        // It stopped early, but what was agreed before that still gets built (#302).
        else if (
          stoppedBy !== undefined &&
          mayBuild &&
          (pausedBuild || store.planRevision() !== planBefore)
        )
          await this.buildAfterStop(name, store, config, stoppedBy);
        // The meeting didn't end as one (it failed): the build it paused carries on.
        else if (pausedBuild && mayBuild) this.buildInBackground(name, store, config);
        else emit({ type: 'projects-changed' });
      } catch (err) {
        emit({ type: 'error', message: (err as Error).message });
      } finally {
        this.busy = false;
      }
    })();
  }

  /**
   * The build a meeting owes when Claude dropped out of it. If a build would stop on the same
   * thing (the usage limit, signed out, no credit, offline), it isn't started: Home says why, with
   * Try again, and a plan's limit tries again by itself when it resets (B6). Anything else may
   * have been the host's own trouble, so the build starts.
   */
  private async buildAfterStop(
    name: string,
    store: ReturnType<typeof openProject>,
    config: ReturnType<typeof loadConfig>,
    reason: string,
  ): Promise<void> {
    if (!sameWall(reason)) return this.buildInBackground(name, store, config);
    const retryAt = this.limitRetryAt(reason);
    const text = waitingText(reason, retryAt);
    this.builds.set(name, 'failed', text, retryAt);
    if (retryAt !== undefined) this.scheduleLimitRetry(name, retryAt);
    // This Mac isn't working on it now: a shared loop's claim passes on, as after any build.
    if (this.sharedActive(name)) await this.shared?.afterBuild(name);
    this.opts.emit({ type: 'build', project: name, status: 'failed', text });
    this.opts.emit({ type: 'projects-changed' });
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
    // Archived or on its way out: nothing is built there until it's restored (ADR-145).
    if (this.leaving.has(project) || isArchived(project)) return;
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
      total: stepTotal(open.length, store.role().step),
      current: undefined as string | undefined,
    };
    this.jobs.set(project, job);
    this.builds.set(project, 'building');
    emit({ type: 'projects-changed' });
    const done = (async () => {
      // A shared loop (ADR-091): pull first, and build only if this Mac holds the builder. The
      // other Macs only pull.
      const shared = this.sharedActive(project);
      if (
        shared &&
        !(await this.sharing()
          .beforeBuild(project)
          .catch(() => false))
      ) {
        if (this.jobs.get(project) === job) this.jobs.delete(project);
        // Another Mac holds the builder: nothing is owed here.
        this.builds.set(project, 'done');
        emit({ type: 'projects-changed' });
        return;
      }
      // The pull may have changed the plan or the step: count from what the builder will read.
      if (shared) {
        const pulled = allTasks(store.readPlan()).filter(
          (t) => t.status === 'todo' || t.status === 'doing',
        );
        job.total = stepTotal(pulled.length, store.role().step);
      }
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
              if (shared) {
                // Pushed as it lands; and if another Mac took the work over meanwhile, stop here.
                this.shared?.afterCommit(project);
                if (this.shared && !this.shared.stillBuilder(project)) abort.abort();
              }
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
          const text = `Paused for your meeting after ${b.state.commits.length} change${b.state.commits.length === 1 ? '' : 's'}. It picks up again afterwards.`;
          this.builds.set(project, 'paused', text);
          emit({ type: 'build', project, status: 'paused', text });
          return;
        }
        // The building itself is over; what follows (pictures, the meeting plan) isn't owed again.
        this.builds.set(project, 'done');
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
        // Reaching the turn or spend limit with work to show is how a long build normally ends
        // (it's told to work until its budget runs low): that's ready, with more to do next time.
        const atLimit =
          b.outcome.subtype === 'error_max_turns' || b.outcome.subtype === 'error_max_budget_usd';
        const status = b.outcome.isError && !(atLimit && n > 0) ? 'failed' : 'done';
        const notice = await this.buildNotice(project, status, n, q).catch(() => undefined);
        // "Claude is ready" only for a build that finished (Codex 24).
        const raw = b.outcome.errors.join(' ');
        const retryAt = status === 'failed' ? this.limitRetryAt(raw) : undefined;
        const text =
          status === 'done'
            ? `Claude is ready: ${n} change${n === 1 ? '' : 's'} to show${q ? `, ${q} question${q === 1 ? '' : 's'} for you` : ''}. You can meet before the booked time.`
            : stoppedText(raw, n, retryAt);
        if (status === 'failed') {
          this.builds.set(project, 'failed', text, retryAt);
          if (retryAt !== undefined) this.scheduleLimitRetry(project, retryAt);
        }
        emit({ type: 'build', project, status, text, ...(notice && { notice }) });
        // The work has taken shape (a logo, a clearer goal): the picture may follow it.
        this.kickVisual(project);
        emit(this.usageEvent());
      } catch (err) {
        const notice = await this.buildNotice(project, 'failed', 0, 0).catch(() => undefined);
        const retryAt = this.limitRetryAt((err as Error).message);
        const text = stoppedText((err as Error).message, 0, retryAt);
        this.builds.set(project, 'failed', text, retryAt);
        if (retryAt !== undefined) this.scheduleLimitRetry(project, retryAt);
        emit({
          type: 'build',
          project,
          status: 'failed',
          text,
          ...(notice && { notice }),
        });
      } finally {
        if (this.jobs.get(project) === job) this.jobs.delete(project);
        // The claim passes on (or stays here, done), and everything is pushed. Not when paused
        // for a meeting here: that meeting claims the builder itself.
        if (shared && !abort.signal.aborted) await this.shared?.afterBuild(project);
        emit({ type: 'projects-changed' });
      }
    })();
    job.finished = done;
  }

  /**
   * At launch: builds the last run left unfinished (the app was quit or crashed mid-build, or
   * right after a meeting) start again, one at a time. A build that finished its step, or stopped
   * early and said so, isn't restarted: that one waits for Try again or the next meeting.
   */
  async resumeBuilds(only?: string): Promise<string[]> {
    await this.repairing;
    const resumed: string[] = [];
    let waiting = false;
    for (const name of this.builds.interrupted()) {
      if (only !== undefined && name !== only) continue;
      // An archived loop's build is still owed, once it's restored (ADR-145).
      if (this.leaving.has(name) || isArchived(name)) continue;
      try {
        if (this.jobs.has(name)) continue;
        // A meeting is starting or running: these wait, and are looked at again after it.
        if (this.busy || this.channel) {
          waiting = true;
          continue;
        }
        const store = openProject(name);
        // Cut off mid-task: drop the half-done change, and any task marked done but not committed
        // with it, as pausing does. Otherwise a crash between the two left nothing "open".
        if (this.builds.get(name)?.state === 'building')
          await discardChanges(store.dir, COMMIT_PATHS).catch(() => undefined);
        const open = allTasks(store.readPlan()).some(
          (t) => t.status === 'todo' || t.status === 'doing',
        );
        if (!open || !store.lastHeldMeeting()) {
          this.builds.set(name, 'done');
          continue;
        }
        this.buildInBackground(name, store, loadConfig());
        resumed.push(name);
        await this.jobs.get(name)?.finished;
      } catch {
        // The loop is gone, or unreadable: nothing to resume.
        this.builds.set(name, 'done');
      }
    }
    if (waiting) setTimeout(() => void this.resumeBuilds().catch(() => undefined), 60_000).unref();
    return resumed;
  }

  /**
   * When a build that stopped tries again by itself (B6): only when the plan's usage limit stopped
   * it and the last plan report says when that limit resets.
   */
  private limitRetryAt(raw: string): number | undefined {
    if (friendlyError(raw).kind !== 'limit') return undefined;
    // A key's rate limit has no reset to wait for; a plan's windows do.
    if (billingMode(loadConfig()) !== 'subscription') return undefined;
    return limitResetAt(lastPlanUsage());
  }

  /**
   * One try again, a minute after the limit resets. Nothing happens if the build was started
   * some other way first (Try again, a meeting): the ledger no longer holds this time. A meeting
   * then running holds it off a minute at a time. Kept on disk, so a restart schedules it again.
   */
  private scheduleLimitRetry(project: string, at: number): void {
    clearTimeout(this.limitTimers.get(project));
    const timer = setTimeout(
      () => {
        this.limitTimers.delete(project);
        // Archived meanwhile: restoring it schedules this again (ADR-145).
        if (this.leaving.has(project) || isArchived(project)) return;
        const e = this.builds.get(project);
        if (e?.state !== 'failed' || !e.retryAt || Date.parse(e.retryAt) !== at) return;
        if (this.busy || this.channel || this.jobs.has(project)) {
          // Its time has passed, so this looks again in a minute.
          this.scheduleLimitRetry(project, at);
          return;
        }
        void (async () => {
          const store = openProject(project);
          // Stopped mid-task: drop the half-done change, and a task marked done without its
          // commit, as a restart does, so the build sees that task as open again.
          await discardChanges(store.dir, COMMIT_PATHS).catch(() => undefined);
          if (this.busy || this.channel || this.jobs.has(project)) {
            this.scheduleLimitRetry(project, at);
            return;
          }
          console.error(`[build] trying again after the usage limit reset: ${project}`);
          this.buildInBackground(project, store, loadConfig());
        })().catch(() => {
          // The loop is gone: nothing to retry.
          this.builds.set(project, 'done');
        });
      },
      Math.max(0, at - Date.now()) + 60_000,
    );
    timer.unref?.();
    this.limitTimers.set(project, timer);
  }

  /** At launch: the tries again a quit or restart cut off (B6). */
  scheduleLimitRetries(): string[] {
    const due = this.builds.retries().filter((r) => !isArchived(r.project));
    for (const r of due) this.scheduleLimitRetry(r.project, r.at);
    return due.map((r) => r.project);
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
      // A first meeting's words are known before it (ADR-105): the welcome, and the first card's
      // question after it. Later parts are made while the person answers the one before.
      const lines = store.lastHeldMeeting()
        ? [(await loadPrepared(store))?.script.segments.find((s) => s.id === 'opening')?.script]
        : kickoffLines(await prepareMeeting(store, 'mtg_prejoin'), 2);
      const words = lines.map((w) => w?.trim()).filter((w): w is string => Boolean(w));
      if (!words.length) return;
      await warmKokoro();
      if (this.channel) return;
      const tts = this.speechFor(config);
      for (const w of words) prepareLine(tts, w);
    })().catch((err: Error) =>
      console.warn(`[voice] couldn't prepare the opening: ${err.message}`),
    );
  }

  /**
   * Claude's voice: a natural Kokoro voice through the shell's audio engine (or `afplay`), with
   * the Mac voice speaking until the model is ready; or the Mac voice alone.
   */
  private speechFor(config: ReturnType<typeof loadConfig>): TextToSpeech {
    // Words the person corrected are said their way; what's shown is untouched (ADR-111).
    return new SaidRight(this.voiceFor(config), this.saidLike);
  }
  private saidLike = sayAsReader(inloopHome());
  /** The voice that comes with the Mac: nothing to download, no permission. */
  private macVoice(config: ReturnType<typeof loadConfig>): TextToSpeech {
    return this.opts.tts?.(config) ?? new MacSayTTS(config.voice.ttsVoice);
  }
  /** The voice itself, before any corrections. */
  private voiceFor(config: ReturnType<typeof loadConfig>): TextToSpeech {
    const fallback = this.macVoice(config);
    return isNaturalVoice(config.voice.claude)
      ? new KokoroTTS(config.voice.claude, this.opts.audioOut ?? new AfplayOut(), fallback)
      : fallback;
  }

  /** The sample meeting being shown (ADR-147), apart from `channel`: it isn't a meeting. */
  private sample: SampleMeeting | undefined;
  private async startSample(): Promise<void> {
    if (this.busy) throw new Error('A meeting is already running.');
    this.previewSpeech?.abort();
    this.sample?.end(true);
    const config = loadConfig();
    // Claude's own voice only when it's loaded already, so one voice says all of it and nothing
    // is downloaded for a sample.
    const ready = isNaturalVoice(config.voice.claude) && kokoroReady();
    const sample = new SampleMeeting({
      emit: (e) => this.opts.emit(e),
      tts: new PacedVoice(ready ? this.voiceFor(config) : this.macVoice(config)),
      speak: config.voice.speak,
      presenter: config.meeting.presenter,
    });
    this.sample = sample;
    try {
      await sample.start();
    } catch (err) {
      sample.end(true);
      throw err;
    }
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
    const fb = await noteBetweenMeetings(store, {
      text,
      ...(anchor?.selector && { target: anchor.selector }),
      ...(anchor && { page: anchor.page }),
      ...(shot && { shot }),
    });
    // Acted on right away when Claude is free (the owner's choice for small notes); otherwise
    // it waits for the next build.
    const project = basename(store.dir);
    // Not while a meeting is starting or running (busy covers the gap before the channel exists).
    const now =
      !this.busy && !this.channel && !this.jobs.has(project) && !this.leaving.has(project);
    if (now) this.buildInBackground(project, store, loadConfig());
    this.opts.emit({ type: 'projects-changed' });
    return { id: fb.id, building: now };
  }

  /**
   * Try again after a build stopped: the same build a meeting starts, unless a meeting is starting
   * or running, or this project is already building.
   */
  private retryBuild(project: string): { building: boolean } {
    const store = openProject(project);
    const name = basename(store.dir);
    if (this.busy || this.channel || this.jobs.has(name) || this.leaving.has(name))
      return { building: this.jobs.has(name) };
    this.buildInBackground(name, store, loadConfig());
    return { building: true };
  }

  // ── putting a loop away, and changing its booking (ADR-145) ───────────────────────────────

  /**
   * Runs `fn` with nothing going on in the loop: refused during its meeting or while another copy
   * of the app works in it, and with its build here stopped. Says whether a build was stopped.
   */
  private async withLoopStill<T>(
    name: string,
    doing: 'archive' | 'delete',
    fn: (stopped: boolean) => Promise<T>,
  ): Promise<T> {
    const dir = ownLoopDir(name);
    const title = loopTitle(openProject(name, undefined, { archived: true }));
    const refuse = (why: string) => new Error(`“${title}” ${why}, then ${doing} it.`);
    if (this.leaving.has(name)) throw new Error(`“${title}” is already being put away.`);
    const building = () =>
      refuse('is being worked on by another copy of In the Loop. Let that finish');
    const check = () => {
      if (this.busy && this.busyLoop === name) throw refuse('is in a meeting. End the meeting');
      const other = busyElsewhere(dir);
      if (other === 'meeting') throw refuse('is in a meeting. End the meeting');
      if (other === 'building') throw building();
    };
    check();
    this.leaving.add(name);
    try {
      const wasBuilding = this.jobs.get(name)?.kind === 'building';
      await this.pauseBuild(name);
      check();
      // It may have finished building just before it was told to stop.
      const stopped = wasBuilding && this.builds.get(name)?.state === 'paused';
      if (stopped) {
        this.builds.set(name, 'paused', 'Paused when you put this loop away.');
        // Another person's Mac may be waiting for this one to finish (ADR-091). Briefly: offline
        // mustn't hold up putting a loop away.
        if (this.sharedActive(name))
          await Promise.race([
            this.sharing().afterBuild(name),
            new Promise((r) => setTimeout(r, 8000).unref()),
          ]);
      }
      clearTimeout(this.limitTimers.get(name));
      this.limitTimers.delete(name);
      // The Work view's own server reads the folder.
      if (this.browse?.project === name) await this.workPreview(name, false);
      // The builder's own lock, so no other copy can start a build there until this is done.
      return await enqueue(dir, async () => {
        check();
        return fn(stopped);
      });
    } catch (err) {
      if (err instanceof ProjectBusy) throw building();
      throw err;
    } finally {
      this.leaving.delete(name);
      this.opts.emit({ type: 'projects-changed' });
      this.opts.emit({ type: 'moodboard-changed' });
    }
  }

  private archive(name: string): Promise<ArchiveResult> {
    return this.withLoopStill(name, 'archive', async (stopped) => ({
      name,
      ...archiveLoop(name, inloopHome()),
      ...(stopped && { stopped: true }),
    }));
  }

  private async restore(name: string): Promise<ArchiveResult> {
    if (this.leaving.has(name)) throw new Error('This loop is being put away. Try again shortly.');
    const r = restoreLoop(name, inloopHome());
    this.opts.emit({ type: 'projects-changed' });
    this.opts.emit({ type: 'moodboard-changed' });
    // The build archiving stopped, or one waiting on the plan's usage limit, carries on.
    void this.resumeBuilds(name).catch(() => undefined);
    const retry = this.builds.retries().find((x) => x.project === name);
    if (retry) this.scheduleLimitRetry(name, retry.at);
    return { name, ...r };
  }

  /** The archived loops, latest first. One that can't be read is still listed, by its folder. */
  private archivedLoops(): ArchivedLoop[] {
    const home = inloopHome();
    return loopNames(home, 'only')
      .map((name) => {
        const at = archivedMark(name, home)?.at;
        return {
          name,
          title: loopTitle(openProject(name, home, { archived: true })),
          ...(at && { at }),
        };
      })
      .sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
  }

  private beforeDelete(name: string): DeleteFacts {
    return {
      ...deletePreview(name, inloopHome()),
      building: this.jobs.get(name)?.kind === 'building',
    };
  }

  /** Moves the loop's own folder to the Trash; the question before it was the window's. */
  private async deleteLoop(name: string): Promise<DeleteFacts> {
    const home = inloopHome();
    try {
      return await this.withLoopStill(name, 'delete', async () => {
        const dir = ownLoopDir(name, home);
        const gone = await deleteLoop(name, home, this.opts.trash ?? macTrash);
        // Answers still being looked up for it have nowhere to go now. Not before: if the Trash
        // refuses, the loop still wants them.
        this.supervisor?.abandon(dir);
        this.builds.forget(name);
        new NudgeLedger(home).forget(name);
        return gone;
      });
    } catch (err) {
      // Not deleted after all: a build stopped for it picks up again.
      void this.resumeBuilds(name).catch(() => undefined);
      throw err;
    }
  }

  /** Moves or cancels a booking. In that loop's own meeting, Claude does it. */
  private changeBooking(
    project: unknown,
    meetingId: unknown,
    change: (
      store: ReturnType<typeof openProject>,
      id: string,
    ) => { id: string; scheduled_for?: string },
  ): BookingChange {
    const name = str(project, 63) ?? '';
    const id = str(meetingId, 64) ?? '';
    if (!MEETING_ID.test(id)) throw new Error('not a meeting id');
    if (this.busy && this.busyLoop === name)
      throw new Error('You’re in this loop’s meeting. Ask Claude to change the next one.');
    const m = change(openProject(name), id);
    this.opts.emit({ type: 'projects-changed' });
    return { id: m.id, when: m.scheduled_for ?? '' };
  }

  /** Leaving the app mid-meeting: end it cleanly. */
  shutdown(): void {
    for (const t of this.limitTimers.values()) clearTimeout(t);
    this.limitTimers.clear();
    // Jobs still running are recorded as lost, so the next meeting files them (ADR-093).
    this.supervisor?.shutdown();
    this.keeper?.stop();
    this.shared?.stop();
    this.channel?.leave();
    this.sample?.end();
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
    const name = str(project, 63) ?? '';
    const id = str(meetingId, 64) ?? '';
    const off = where === 'cancelled';
    // A deleted loop's meeting: the invite that takes it out of a calendar is kept outside it. A
    // new loop may have its name by now, and doesn't know that meeting.
    if (
      off &&
      !(
        existsSync(join(projectDir(name), 'plan.md')) &&
        openProject(name, undefined, { archived: true })
          .meetings()
          .some((m) => m.id === id)
      )
    ) {
      const gone = goneInvite(id, inloopHome());
      if (!existsSync(gone)) throw new Error('That meeting is no longer booked.');
      return { kind: 'path', value: gone };
    }
    // Archiving a loop cancels its meeting, so its invite is read from an archived one too.
    const store = openProject(name, undefined, { archived: off });
    const booking = store
      .meetings()
      .find((m) => m.id === id && m.status === (off ? 'cancelled' : 'scheduled'));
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
    if (meetingId) return this.sessionInfo(project, meetingId);
    const store = openProject(project);
    const due = dueBooking(store.meetings());
    if (due) return this.sessionInfo(project, due.id);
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

  /** The pre-join screen for a catch-up meeting (ADR-091): its agenda, who, and how long. */
  private async catchUpInfo(project: string): Promise<SessionLinkInfo> {
    const c = await this.sharing().catchUp(project);
    if (!c) throw new Error('Nothing new from the other Mac to catch up on.');
    return {
      project: await this.summary(project),
      meetingId: '',
      status: 'now',
      kind: 'catch-up',
      agenda: c.agenda,
      changes: c.card.built.length,
      catchUp: { minutes: CATCH_UP_MINUTES, person: c.card.person, mac: c.card.mac },
    };
  }

  async resolveLink(link: InLoopLink): Promise<OpenLinkInfo> {
    // A blog post's starting point: the window opens its review; nothing is fetched yet.
    if (link.kind === 'start') return { start: { from: link.from } };
    // A calendar event or a notification from before its loop was put away (ADR-145).
    if (isArchived(link.project))
      return {
        away: `“${loopTitle(openProject(link.project, undefined, { archived: true }))}” is archived. To meet about it, restore it from Archived below your loops.`,
      };
    if (!existsSync(join(projectDir(link.project), 'plan.md')))
      return {
        away: 'That loop isn’t on this Mac any more. You can take its meeting out of your calendar.',
      };
    // A notification's project link: that project's pre-join, as starting it from home would.
    if (link.kind === 'project') return this.joinInfo(link.project);
    // A stopped build's notification: the loop's own page, where Try again is (B12).
    if (link.kind === 'loop') {
      openProject(link.project);
      return { loop: link.project };
    }
    return this.sessionInfo(link.project, link.meetingId);
  }

  private async sessionInfo(project: string, meetingId: string): Promise<SessionLinkInfo> {
    const link = { project, meetingId };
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

/** A move from the window (#36), checked: the window is trusted, but it's still input. */
function goRequest(a: unknown): GoRequest {
  const r = (a ?? {}) as Record<string, unknown>;
  const how = (['next', 'back', 'jump', 'slide'] as const).find((h) => h === r.how);
  if (!how) throw new Error('not a move');
  const id = (v: unknown) => (typeof v === 'string' && /^[\w.:-]{1,80}$/.test(v) ? v : undefined);
  const to = id(r.to);
  const slide = r.slide as { n?: unknown; total?: unknown } | undefined;
  const n = Number(slide?.n);
  const total = Number(slide?.total);
  const open = Array.isArray(r.open) ? r.open.map(id).filter((x): x is string => !!x) : [];
  return {
    how,
    ...(to && { to }),
    ...(Number.isInteger(n) &&
      Number.isInteger(total) &&
      n >= 1 &&
      n <= total &&
      total < 500 && { slide: { n, total } }),
    ...(open.length && { open: open.slice(0, 20) }),
  };
}

/**
 * The chip's words for a project: its role (ADR-055), or for the advisory panel loop "Your advisory panel". A
 * project from before roles shows its mode's chip, as it always has.
 */
function roleChip(
  store: ReturnType<typeof openProject>,
  mode: Parameters<typeof modeChip>[0],
  loop: string,
): string {
  const r = store.role();
  return r.source === 'set' && !(loop === 'board' && r.role === 'board')
    ? ROLE_INFO[r.role].chip
    : modeChip(mode, loop);
}

/** A picture change as sent by a window or a phone, checked (ADR-080). */
function visualChange(v: unknown): VisualChange {
  const o = (v ?? {}) as Record<string, unknown>;
  switch (o.op) {
    case 'pick':
      return { op: 'pick', id: str(o.id, 4) ?? '' };
    case 'color':
      return { op: 'color', color: str(o.color, 20) ?? '' };
    case 'emoji':
      return { op: 'emoji', emoji: str(o.emoji, 16) ?? '' };
    case 'photo': {
      // Refused rather than cut, as charter:drop does: a cut picture would still pass the type check.
      if (typeof o.image !== 'string' || o.image.length > 2_200_000)
        throw new Error('That picture is over 1.5 MB.');
      return { op: 'photo', image: o.image };
    }
    case 'lock':
      return { op: 'lock', locked: o.locked === true };
    case 'redo': {
      const note = str(o.note, 300)?.trim();
      return { op: 'redo', ...(note && { note }) };
    }
    case 'claude':
      return { op: 'claude' };
    default:
      throw new Error('Unknown change to the picture.');
  }
}

/** Why a build stopped early, in a line a person can act on. */
export function stoppedText(raw: string, changes: number, retryAt?: number): string {
  const after = `after ${changes} change${changes === 1 ? '' : 's'}`;
  const why = friendlyError(raw);
  if (why.kind === 'limit')
    return retryAt === undefined
      ? `Claude reached its usage limit and stopped ${after}. Try again in a little while.`
      : `Claude reached its usage limit and stopped ${after}. It tries again ${formatWhen(retryAt, { midSentence: true })}, when the limit resets.`;
  // A key with no credit passes the key check (B3), so this is often where it's first seen.
  if (['sign-in', 'offline', 'billing', 'outdated'].includes(why.kind))
    return `${why.line} The build stopped ${after}.`;
  return `The build stopped ${after}.`;
}

/** Whether a build would stop on the same thing that just stopped the meeting (#302). */
export function sameWall(reason: string): boolean {
  return ['limit', 'sign-in', 'billing', 'outdated', 'offline'].includes(
    friendlyError(reason).kind,
  );
}

/** What Home says while the work agreed in a meeting that stopped is waiting. */
export function waitingText(reason: string, retryAt?: number): string {
  const why = friendlyError(reason);
  if (why.kind === 'limit')
    return retryAt === undefined
      ? 'Claude reached its usage limit in your meeting. What you agreed is saved. Try again in a little while.'
      : `Claude reached its usage limit in your meeting. What you agreed is saved, and Claude starts on it ${formatWhen(retryAt, { midSentence: true })}, when the limit resets.`;
  return `${why.line} What you agreed in the meeting is saved.`;
}

/** Home's card for a loop whose files couldn't be read: its folder name and that it's unreadable. */
function unreadableSummary(name: string): ProjectSummary {
  return {
    name,
    title: name,
    goal: 'Couldn’t read this loop',
    unreadable: true,
    loop: '',
    openTasks: 0,
    doneTasks: 0,
    status: 'idle',
    workCount: 0,
    changes: 0,
    openQuestions: 0,
  };
}
