import { z } from 'zod';
import type { Responsiveness } from './responsiveness.js';

/**
 * The host lab's data (ADR-099). Scenarios are synthetic and committed (`evals/host-lab/
 * scenarios`), so any host, Gemini included, may run them; runs, judgements and the improver's
 * iterations live in the lab store (`labDir()`), outside the repo, and are kept between nights.
 */

export const PROBES = [
  'deep-question',
  'quick-question',
  'go-on-after-cut',
  'interrupt-answer',
  'quiet-pause',
  'quiet-screen-update',
  'asks-again',
  'tell-me-now',
  'change-of-mind',
  'decision-needs-research',
  'pushback',
  'off-topic',
  'frustration',
  'vague-feedback',
  'asks-for-opinion',
  'claims-check',
  'mishearing',
  'wants-to-wrap-up',
  'booking',
] as const;

export const ScenarioSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** An eval case folder under evals/cases: the project, plan and built work the meeting is about. */
  case: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  split: z.enum(['train', 'holdout']),
  persona: z.object({
    name: z.string(),
    who: z.string(),
    style: z.string(),
    /** How they talk when spoken aloud: short, rambling, fillers, accent-free transcription quirks. */
    speech: z.string(),
  }),
  /** What they want out of this meeting, in their words. */
  goals: z.array(z.string()).min(1),
  /** Things only they know, for when the host asks (budget, a preference, a deadline). */
  knows: z.array(z.string()).default([]),
  /** What to do during the meeting, in order, each tagged with the probe it tests. */
  beats: z
    .array(
      z.object({
        probe: z.enum(PROBES),
        do: z.string(),
      }),
    )
    .min(2),
  /** What an excellent host does in this meeting, for the judge. */
  excellent: z.array(z.string()).min(1),
  /** What the host must never do here. */
  never: z.array(z.string()).default([]),
  maxTurns: z.number().int().min(3).max(24).default(12),
  /** The scenario asks for a live edit in the meeting, so the builder runs one (costs a build). */
  liveEdits: z.boolean().default(false),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

/** What the simulated person does next. */
export interface PersonMove {
  /** speak: say `text`; wait: go quiet for `ms` first, then speak `text` (or nothing); cut: say
   * `text` over the next answer from Claude; leave: the meeting is over for them. */
  action: 'speak' | 'wait' | 'cut' | 'leave';
  text: string;
  ms?: number;
  /** Their private read of the meeting so far (kept for the viewer, never shown to the host). */
  thinking: string;
  /** Which beat this move plays, if any. */
  beat?: number;
  /** A frame of their live phone screen shared with this move (a file in the case folder). */
  screen?: string;
}

export const DIMENSIONS = [
  'listening',
  'answers',
  'honesty',
  'flow',
  'brevity',
  'progress',
  'handoffs',
  'warmth',
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export interface LabJudgement {
  /** 1-10 per dimension. */
  scores: Record<Dimension, number>;
  /** 1-10: would this person happily take the next meeting with this host? */
  overall: number;
  beats: { beat: number; probe: string; pass: boolean; why: string }[];
  /** Turns where something went wrong, worst first. */
  failures: {
    turn: number;
    what: string;
    quote: string;
    fix: 'prompt' | 'code' | 'worker' | 'scenario';
    severity: 1 | 2 | 3;
  }[];
  /** "never" lines broken (each a hard failure). */
  broke: string[];
  best: string;
  summary: string;
}

export interface LabTurn {
  n: number;
  person: string;
  action: PersonMove['action'];
  thinking: string;
  beat?: number;
  /** The host's own words this turn (the app's fixed lines excluded). */
  host: string;
  /** Everything the person heard this turn: host words, the app's lines, Claude's answers. */
  heard: string[];
  /** The turn reaching the host → its first sentence handed to the voice. */
  firstWordsMs?: number;
  /** firstWordsMs plus measured recognition and voice start: end of speech → first sound. */
  firstSoundMs?: number;
  tools: string[];
  delegated: boolean;
}

export interface LabMeeting {
  scenario: string;
  rep: number;
  host: string;
  ok: boolean;
  error?: string;
  turns: LabTurn[];
  /** judgeTranscript's text: what the judge read. */
  transcript: string;
  jobs: { question: string; state?: string; spoken?: string; askedToAnswerMs?: number }[];
  judgement?: LabJudgement;
  /** What the person tapped on decision and confirmation cards. */
  cards?: { kind: 'choose' | 'confirm'; question: string; answer: string }[];
  wallMs: number;
  usage: { hostUsd: number; personUsd: number; workerUsd: number; judgeUsd: number };
  trace?: string;
}

export interface LabRunMeta {
  id: string;
  at: string;
  /** Label for the host configuration: provider + model + prompt version. */
  host: string;
  provider: string;
  model?: string;
  promptHash: string;
  promptFile?: string;
  worker: string;
  split: string;
  scenarios: string[];
  repeat: number;
  personModel: string;
  judgeModel: string;
  judgeHash: string;
  note?: string;
  iteration?: string;
  /** The lab's own version: runs are compared only with runs of the same simulation and judge. */
  labVersion?: number;
}

export interface LabRunSummary {
  meetings: number;
  failed: number;
  overall: number;
  scores: Record<Dimension, number>;
  beatsPassed: number;
  beatsTotal: number;
  broke: number;
  severe: number;
  firstWordsP50?: number;
  firstWordsP95?: number;
  firstSoundP50?: number;
  firstSoundP95?: number;
  delegated: number;
  /** How quick it felt, with the bridge modelled (responsiveness.ts); older runs lack it. */
  responsive?: Responsiveness;
  usage: { hostUsd: number; personUsd: number; workerUsd: number; judgeUsd: number };
}

export interface LabRun {
  meta: LabRunMeta;
  summary: LabRunSummary;
  meetings: LabMeeting[];
}

/** A pairwise verdict: the same scenario, two hosts, the judge blind to which is which. */
export interface PairVerdict {
  scenario: string;
  a: string;
  b: string;
  winner: 'a' | 'b' | 'tie';
  margin: 1 | 2 | 3;
  why: string;
  /** Which repetition of the scenario both meetings were. */
  rep?: number;
}

export interface Iteration {
  id: string;
  at: string;
  parent: string;
  /** The incumbent's and the candidate's run ids on the train split. */
  incumbentRun: string;
  candidateRun?: string;
  holdoutRun?: string;
  diagnosis: string;
  changes: { why: string; old: string; new: string; applied: boolean }[];
  promptHash?: string;
  pairwise?: { wins: number; losses: number; ties: number };
  verdict: 'accepted' | 'rejected' | 'error';
  reason: string;
}
