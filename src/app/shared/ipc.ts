/**
 * The contract between the Electron main process (which runs the meeting core) and the window.
 * The renderer never touches the filesystem or the agents; it sends turns and answers, and gets
 * events back.
 */
import type { StageItem } from '../../core/meeting/stage.js';
import type { RunGroup, RunInfo, TimelineItem, Why } from '../../core/trace/explore-types.js';

export type { RunGroup, RunInfo, TimelineItem, Why };

export type Presence = 'idle' | 'listening' | 'thinking' | 'speaking';
export type ListeningMode = 'always' | 'push-to-talk';

/**
 * Where a project stands, for the home screen.
 * - new: no meeting held yet
 * - building / planning: Claude is working on it now (planning = writing the next meeting's plan)
 * - in-meeting: a meeting is open
 * - ready: there's new work to show; you can meet now, before the booked time
 * - waiting: work is planned but nothing new was built (the app needs to stay open)
 * - idle: nothing new and nothing planned
 */
export type ProjectStatus =
  | 'new'
  | 'building'
  | 'planning'
  | 'in-meeting'
  | 'ready'
  | 'waiting'
  | 'idle';

export interface ProjectSummary {
  name: string;
  title: string;
  goal: string;
  openTasks: number;
  doneTasks: number;
  lastMeeting?: string;
  nextMeeting?: string;
  nextMeetingId?: string;
  status: ProjectStatus;
  /** Which loop it was started from (ADR-024), and its parent if a sub-project. */
  loop: string;
  parent?: string;
  /** Pieces of work on the Work shelf (pages, decks, documents, sheets…). */
  workCount: number;
  /** Builder changes since the last meeting: what the next meeting will show. */
  changes: number;
  openQuestions: number;
  /** While building: tasks finished out of those open when it started, and the one in progress. */
  progress?: { done: number; total: number; current?: string };
  /** Claude has written the plan for the next meeting (ADR-016). */
  prepared?: { story?: string; segments: number; sections: string[] };
}

/** A loop you can start a project from, with its suggested defaults (ADR-017, ADR-024). */
export interface Starter {
  id: string;
  label: string;
  blurb: string;
  /** Who wrote it; shipped loops have none. */
  author?: string;
  /** Shipped with the app, or the person's own (`~/InTheLoop/loops/`). */
  source: 'shipped' | 'personal';
  lengthMinutes: number;
  frequency: string;
}

/** Something Claude made, on the Work shelf (a page, deck, document, sheet, image or PDF). */
export interface WorkItem {
  path: string;
  kind: 'page' | 'slides' | 'doc' | 'sheet' | 'image' | 'pdf';
  title: string;
  count?: number;
  updatedAt: string;
}

/** The latest Google copy of a piece of work (ADR-022). */
export interface GoogleExport {
  path: string;
  /** "Google Docs", "Google Sheets" or "Google Slides". */
  app: string;
  url: string;
  exportedAt: string;
}

/** One of the person's own connectors, as their Claude Code reports it (ADR-022). */
export interface Connector {
  name: string;
  /** "Google Drive" for "claude.ai Google Drive". */
  label: string;
  status: string;
  tools: number;
}

/** One block on the home calendar. */
export interface CalendarEvent {
  project: string;
  title: string;
  /** meeting: booked; held: happened; build: Claude worked on it. */
  kind: 'meeting' | 'held' | 'build';
  start: string;
  end: string;
  meetingId?: string;
}

/** The plan for the meeting in progress, for the sidebar. */
export interface MeetingPlanView {
  author: 'code' | 'model';
  story?: string;
  segments: { id: string; title: string; section?: string; kind: string; script?: string }[];
}

/** What an `inloop://session/…` link points at, for the pre-join screen. */
export interface SessionLinkInfo {
  project: ProjectSummary;
  meetingId: string;
  /**
   * booked: join it. held: it already happened. missing: no such booking (cancelled or
   * rebooked). now: an unbooked meeting started from the project list.
   */
  status: 'booked' | 'held' | 'missing' | 'now';
  when?: string;
  agenda: string[];
  /** Builder changes since the last meeting. 0 means the host will offer to reschedule. */
  changes: number;
}

/** Claude's voices: three natural Kokoro voices (ADR-018) and the Mac's own. */
export const CLAUDE_VOICES = [
  { id: 'af_heart', name: 'Heart', blurb: 'Warm, American' },
  { id: 'am_michael', name: 'Michael', blurb: 'Calm, American' },
  { id: 'bf_emma', name: 'Emma', blurb: 'Bright, British' },
  { id: 'mac', name: 'Mac voice', blurb: 'Built into macOS' },
] as const;
export type ClaudeVoiceId = (typeof CLAUDE_VOICES)[number]['id'];

export interface VoiceSettings {
  listening: ListeningMode;
  speak: boolean;
  sttReady: boolean;
  /** Claude's voice. */
  claude: ClaudeVoiceId;
  /** The natural voices have downloaded and loaded (until then, the Mac voice speaks). */
  naturalReady: boolean;
}

export type Ask =
  | {
      id: string;
      kind: 'choice';
      question: string;
      options: { id: string; label: string; detail?: string }[];
    }
  | { id: string; kind: 'confirm'; summary: string }
  | { id: string; kind: 'rate' };

export type UiEvent =
  | { type: 'host'; text: string }
  /** The sentence of Claude's speech whose sound just started: what the caption shows. */
  | { type: 'spoken'; text: string }
  | { type: 'you'; text: string; target?: string }
  | {
      type: 'stage';
      item: StageItem;
      /** The plan segment this is, when the host showed one. */
      segment?: string;
      url?: string;
      /** Screenshots as data URLs: before/after, or one per change sha for the overview. */
      images?: Record<string, string>;
    }
  | { type: 'booked'; meetingId: string; when: string }
  | ({ type: 'plan' } & MeetingPlanView)
  /** Whether Claude's replies are spoken (off: you read them). */
  | { type: 'speaking'; on: boolean }
  /** A project's status changed (a build started, progressed, paused or finished). */
  | { type: 'projects-changed' }
  /** From a shell that captures audio itself (nativeVoice): the level meter. */
  | { type: 'mic'; level: number; hearing: boolean }
  /** The microphone's state, so the window can say plainly what's happening. */
  | ({ type: 'audio' } & AudioStatus)
  | { type: 'open-link'; link: SessionLinkInfo }
  /** A voice was installed or removed in System Settings. */
  | { type: 'voices-changed' }
  | { type: 'ask'; ask: Ask }
  | { type: 'answered'; id: string; text: string }
  | { type: 'phase'; phase: string }
  | { type: 'presence'; presence: Presence }
  | { type: 'note'; text: string }
  | {
      type: 'usage';
      fiveHour?: number;
      week?: number;
      billing: 'subscription' | 'api';
      estUsd?: number;
    }
  | { type: 'meeting-ended'; meetingId: string; endedIn: string }
  | {
      type: 'build';
      status: 'started' | 'progress' | 'done' | 'failed' | 'paused';
      text: string;
      project?: string;
      /** For the native shell: the notification to post, if this one earns one. */
      notice?: Notice;
    }
  /**
   * The Mac app's background service: running, stopped and restarting by itself, or stopped
   * again (lost: the window offers Restart).
   */
  | { type: 'service'; state: ServiceState; detail?: string }
  | { type: 'error'; message: string };

export type ServiceState = 'running' | 'reconnecting' | 'lost';

/** A notification the Mac app posts (src/service/notices.ts decides them). */
export interface Notice {
  /** Stable per project (and booking), so a newer notice replaces an older one. */
  id: string;
  project: string;
  title: string;
  body: string;
  /** Where a click goes: an inloop:// link to that meeting's or that project's pre-join. */
  link: string;
  /** When to deliver it (ISO); absent means now. */
  at?: string;
}

/** Text the window had typed but not sent, keyed by the field it was in. */
export type Draft = { key: string; value: string };

/**
 * What the window gets back after the shell reloaded it to recover: why, whether a meeting was
 * cut short, and the drafts it had stashed.
 */
export interface Recovery {
  reason: 'service' | 'webkit';
  meeting: boolean;
  drafts: Draft[];
}

export interface AudioStatus {
  /** prompt: macOS hasn't asked yet; the window explains before asking (`MediaApi.allowMic`). */
  mic: 'on' | 'off' | 'muted' | 'denied' | 'error' | 'prompt';
  /** Echo cancellation: you can talk while Claude is speaking. */
  echoCancellation: boolean;
  /**
   * Without echo cancellation: still listening while Claude speaks, so speaking up clearly
   * interrupts it. Absent or false: the mic pauses while Claude talks.
   */
  bargeIn?: boolean;
  input?: string;
  output?: string;
}

export interface AudioDevice {
  id: string;
  name: string;
}

export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  /** Selected ids ('' = the system default). */
  input: string;
  output: string;
}

/**
 * Microphone and speaker control from a shell that owns audio (the native app). The window
 * uses it for the pre-join device check and the mute button.
 */
export interface MediaApi {
  devices(): Promise<AudioDevices>;
  select(kind: 'input' | 'output', id: string): Promise<AudioDevices>;
  /** Mic on without a meeting, for the level meter on the pre-join screen. */
  preview(on: boolean): Promise<AudioStatus>;
  testSpeaker(): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  /** Opens System Settings at the microphone or camera privacy pane, or Dictation's switch. */
  openSettings(pane: 'microphone' | 'camera' | 'dictation'): Promise<void>;
  /**
   * Whether the Mac's speech recognizer will take speech: it refuses everything while Siri and
   * Dictation are off. `fallback`: whisper.cpp is set up, so Claude still hears you, more slowly.
   */
  checkSpeech?(): Promise<{ state: 'ok' | 'dictation-off' | 'unavailable'; fallback: boolean }>;
  /** Asks macOS for the microphone (after the window has said why), then starts the preview. */
  allowMic?(): Promise<AudioStatus>;
  voices?(): Promise<VoiceList>;
  selectVoice?(id: string): Promise<VoiceList>;
  /** Speaks a short sample in one voice (onboarding's voice chooser). */
  previewVoice?(id: string): Promise<void>;
  /** System Settings, where the free natural-sounding voices are downloaded. */
  openVoiceSettings?(): Promise<void>;
}

export interface AccountStatus {
  /** api-key: the person's key, in the Keychain. login: their own Claude Code login. */
  mode: 'api-key' | 'login' | 'none';
  /** The key's last four characters, e.g. "…a1b2". */
  keyHint: string;
  /** Claude Code seems to be set up on this Mac (a hint; its credentials are never read). */
  loginLikely: boolean;
  /** The person's own Claude Code is installed, which every mode runs on (ADR-021). */
  claudeCode: boolean;
}

export interface AccountApi {
  status(): Promise<AccountStatus>;
  /** Checks the key with Anthropic, then saves it in the Keychain. Rejects with a reason. */
  setKey(key: string): Promise<AccountStatus>;
  chooseLogin(): Promise<AccountStatus>;
  forgetKey(): Promise<AccountStatus>;
  openKeyPage(): Promise<void>;
}

export interface VoiceList {
  voices: { id: string; name: string; quality: 'premium' | 'enhanced' | 'basic' }[];
  selected: string;
  quality: 'premium' | 'enhanced' | 'basic';
}

export type Answer =
  | { id: string; kind: 'choice'; optionId: string }
  | { id: string; kind: 'confirm'; yes: boolean }
  | { id: string; kind: 'rate'; score: number; note: string };

export interface InLoopApi {
  listProjects(): Promise<ProjectSummary[]>;
  /** `loop`: which loop to start from (`kind` is the older name). */
  createProject(
    name: string,
    opts?: { loop?: string; kind?: string; parent?: string },
  ): Promise<ProjectSummary>;
  /** Everything Claude has made for a project. */
  workList(project: string): Promise<WorkItem[]>;
  /** A preview of a project's work to browse between meetings (off: stop it). */
  workPreview(project: string, on: boolean): Promise<{ origin: string } | null>;
  /** A note on the work between meetings, about what's pinned (anchor JSON), for Claude. */
  workNote(
    project: string,
    text: string,
    anchor?: string,
  ): Promise<{ id: string; building: boolean }>;
  /** The latest Google copy of each piece of work, by path. */
  workExports(project: string): Promise<Record<string, GoogleExport>>;
  /** Makes a Google Doc, Sheet or Slides copy through the person's own connectors. */
  workExport(project: string, path: string): Promise<GoogleExport>;
  /** The connectors the person has in Claude (refresh: ask Claude Code again). */
  connectors(refresh?: boolean): Promise<Connector[]>;
  /** The loops you can start a project from, with their suggested defaults. */
  starters(): Promise<Starter[]>;
  /** The person's own brain: what Claude should know in every project. */
  getAboutMe(): Promise<string>;
  /** The person's name from their Mac account, for their tile when the camera is off. */
  getMe?(): Promise<{ name: string }>;
  setAboutMe(text: string): Promise<void>;
  getVoice(): Promise<VoiceSettings>;
  setVoice(
    v: Partial<Pick<VoiceSettings, 'listening' | 'speak' | 'claude'>>,
  ): Promise<VoiceSettings>;
  /** Plays a short sample in one of Claude's voices (waits for a natural voice to load). */
  previewClaudeVoice(id: ClaudeVoiceId): Promise<void>;
  /** `bookingId`: the booked meeting this is (from a calendar link); default whichever is due. */
  startMeeting(project: string, bookingId?: string): Promise<void>;
  /** Opens a booking's invite in Calendar, or a prefilled event in Google Calendar. */
  addToCalendar(project: string, meetingId: string, where: 'ics' | 'google'): Promise<void>;
  /** A link the app was opened with before the window was ready. */
  pendingLink(): Promise<SessionLinkInfo | null>;
  /** What the pre-join screen shows for a project (and a booking, if one is given or due). */
  joinInfo(project: string, meetingId?: string): Promise<SessionLinkInfo>;
  /** Booked, held and build blocks for every project, from `from` for `days` days. */
  calendar(from: string, days: number): Promise<CalendarEvent[]>;
  say(text: string, target?: string): Promise<void>;
  /** Turns Claude's voice on or off for this and later meetings. */
  setSpeaking(on: boolean): Promise<void>;
  /** Speaks one line now, even with the voice off (the play button on a line). */
  playLine(text: string): Promise<void>;
  audio(wav: ArrayBuffer, target?: string): Promise<string>;
  answer(a: Answer): Promise<void>;
  leave(): Promise<void>;
  stopSpeaking(): Promise<void>;
  onEvent(fn: (e: UiEvent) => void): () => void;
  /** The trace viewer: read-only views over a project's `runs/*.jsonl`. */
  traceRuns(project: string): Promise<{ groups: RunGroup[]; billing: 'subscription' | 'api' }>;
  traceRun(project: string, runId: string): Promise<{ info: RunInfo; items: TimelineItem[] }>;
  traceWhy(project: string, ref: string): Promise<Why>;
  rateRun(
    project: string,
    runId: string,
    score: number,
    note: string,
  ): Promise<{ candidate: boolean }>;
  /** Dev builds only: turn a run into an eval case skeleton under evals/cases. */
  promoteRun(project: string, runId: string, name: string): Promise<string>;
  /**
   * Present when the shell captures and plays audio natively (the SwiftUI shell, with echo
   * cancellation). The window then runs no microphone of its own and shows the shell's level.
   */
  nativeVoice?: { hold(down: boolean): void; setTarget(selector: string | null): void };
  /** Present in the native app: device choice, mic preview, speaker test, mute. */
  media?: MediaApi;
  /** Present in the native app: how it reaches Claude (ADR-002). */
  account?: AccountApi;
  /** Present in the native app: what this Mac still needs (git comes with Apple's tools). */
  app?: {
    checks(): Promise<{ git: boolean }>;
    installTools(): Promise<void>;
    /** The background service's state, for a window that loads after it changed. */
    serviceState?(): Promise<{ state: ServiceState; detail?: string }>;
    /** Starts the background service again after it was lost. */
    restartService?(): Promise<void>;
    /** Keeps the window's unsent text with the shell, which outlives the page. */
    stashDrafts?(drafts: Draft[]): void;
    /** Once, after the shell reloaded the window to recover; otherwise null. */
    recovery?(): Promise<Recovery | null>;
  };
  /** Tests only (INLOOP_FAKE_MIC): a WAV to feed the mic pipeline instead of the OS microphone. */
  fakeMic(): Promise<ArrayBuffer | null>;
}
