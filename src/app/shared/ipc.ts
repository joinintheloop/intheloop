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

export interface ProjectSummary {
  name: string;
  title: string;
  goal: string;
  openTasks: number;
  doneTasks: number;
  lastMeeting?: string;
  nextMeeting?: string;
  nextMeetingId?: string;
}

/** What an `inloop://session/…` link points at, for the pre-join screen. */
export interface SessionLinkInfo {
  project: ProjectSummary;
  meetingId: string;
  /** booked: join it. held: it already happened. missing: no such booking (cancelled or rebooked). */
  status: 'booked' | 'held' | 'missing';
  when?: string;
  agenda: string[];
  /** Builder changes since the last meeting. 0 means the host will offer to reschedule. */
  changes: number;
}

export interface VoiceSettings {
  listening: ListeningMode;
  speak: boolean;
  sttReady: boolean;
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
  | { type: 'you'; text: string; target?: string }
  | {
      type: 'stage';
      item: StageItem;
      url?: string;
      /** Screenshots as data URLs: before/after, or one per change sha for the overview. */
      images?: Record<string, string>;
    }
  | { type: 'booked'; meetingId: string; when: string }
  | { type: 'open-link'; link: SessionLinkInfo }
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
  | { type: 'build'; status: 'started' | 'progress' | 'done' | 'failed'; text: string }
  | { type: 'error'; message: string };

export type Answer =
  | { id: string; kind: 'choice'; optionId: string }
  | { id: string; kind: 'confirm'; yes: boolean }
  | { id: string; kind: 'rate'; score: number; note: string };

export interface InLoopApi {
  listProjects(): Promise<ProjectSummary[]>;
  createProject(name: string): Promise<ProjectSummary>;
  getVoice(): Promise<VoiceSettings>;
  setVoice(v: Partial<Pick<VoiceSettings, 'listening' | 'speak'>>): Promise<VoiceSettings>;
  /** `bookingId`: the booked meeting this is (from a calendar link); default whichever is due. */
  startMeeting(project: string, bookingId?: string): Promise<void>;
  /** Opens a booking's invite in Calendar, or a prefilled event in Google Calendar. */
  addToCalendar(project: string, meetingId: string, where: 'ics' | 'google'): Promise<void>;
  /** A link the app was opened with before the window was ready. */
  pendingLink(): Promise<SessionLinkInfo | null>;
  say(text: string, target?: string): Promise<void>;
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
  /** Tests only (INLOOP_FAKE_MIC): a WAV to feed the mic pipeline instead of the OS microphone. */
  fakeMic(): Promise<ArrayBuffer | null>;
}
