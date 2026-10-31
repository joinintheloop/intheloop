/**
 * The shapes the trace viewer works with. Kept free of Node imports so the renderer can use them
 * as types; the functions that build them live in `explore.ts`.
 */

export interface Tokens {
  input: number;
  output: number;
  cached: number;
}

export interface RunFlags {
  denials: number;
  errors: number;
  violations: number;
  questions: number;
  commits: number;
  missingReasons: number;
  rejectedPhases: number;
}

export interface RunInfo {
  runId: string;
  role: string;
  parentRunId?: string;
  meetingId?: string;
  startedAt: string;
  durationMs?: number;
  /** `success`, `error_max_turns`, … or undefined while the run is still going. */
  outcome?: string;
  /**
   * No `run.end`, and the evidence says it isn't going (its process is gone, or it has been
   * silent too long): the app quit or crashed mid-run. `durationMs` is then how far it got.
   */
  interrupted?: boolean;
  isError: boolean;
  model: string;
  turns: number;
  tokens: Tokens;
  estUsd: number;
  flags: RunFlags;
  /** A human label: the first commit, the first feedback, or the role. */
  title: string;
  rating?: { score: number; note: string };
}

export interface RunGroup {
  run: RunInfo;
  /** Runs this one started (live edits during a meeting, the build after it), oldest first. */
  children: RunInfo[];
}

export type Flag = 'denial' | 'error' | 'question' | 'violation' | 'missing-reason';

export type Tone = 'plain' | 'good' | 'warn' | 'bad' | 'quiet';

export interface TimelineItem {
  seq: number;
  /** Milliseconds since the run started. */
  at: number;
  kind:
    | 'run'
    | 'heard'
    | 'said'
    | 'tool'
    | 'phase'
    | 'stage'
    | 'feedback'
    | 'decision'
    | 'confirmation'
    | 'plan'
    | 'task'
    | 'question'
    | 'memory'
    | 'spawn'
    | 'commit'
    | 'usage'
    | 'violation'
    | 'error'
    | 'end';
  title: string;
  detail?: string;
  tone: Tone;
  flags: Flag[];
  /** Ids this item mentions (fb_, task_, run_, commit sha), for jumping and the why view. */
  refs: string[];
  tool?: {
    name: string;
    input: unknown;
    reason?: string;
    reasonSource: string;
    result?: { isError: boolean; content: string; latencyMs?: number };
    denied?: string;
  };
}

export interface WhyStep {
  tool: string;
  /** Reads don't need a stated reason (the spec asks for one before meaningful actions). */
  readOnly: boolean;
  reason?: string;
  reasonSource: string;
  target?: string;
  denied?: string;
}

export interface FeedbackOrigin {
  feedbackId: string;
  text: string;
  target?: string;
  meetingRunId: string;
  meetingId?: string;
  at: string;
  /** What the person said. `explicit` when the trace recorded the line id; `nearest` otherwise. */
  said?: { text: string; lineId?: string; match: 'explicit' | 'nearest' };
}

export interface CommitWhy {
  sha: string;
  message: string;
  runId: string;
  role: string;
  at: string;
  taskId?: string;
  taskText?: string;
  feedback: FeedbackOrigin[];
  /** The run that started this one (the meeting, for a live edit or build). */
  spawnedBy?: { runId: string; role: string; kind?: string };
  /** What the agent did, in order, from the previous commit in the run up to this one. */
  steps: WhyStep[];
  files: string[];
  usage: { tokens: Tokens; estUsd: number; turns: number; durationMs?: number };
}

export interface Why {
  ref: string;
  commits: CommitWhy[];
  /** Set when asked about a feedback id that hasn't led to a commit yet. */
  feedback?: FeedbackOrigin;
}
