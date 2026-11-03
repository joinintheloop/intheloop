import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type Change, changesSince } from '../meeting/changes.js';
import { withoutUnsaid } from '../meeting/repeats.js';
import { speechSentences } from '../meeting/speech-stream.js';
import { type MeetingScript, MeetingScriptSchema } from '../meeting/stage.js';
import { changedFiles, fileAt } from '../project/git.js';
import { allTasks } from '../project/plan.js';
import { ProjectStore } from '../project/store.js';
import type { EventData, TraceEvent } from '../trace/events.js';
import { workText } from '../work/page-text.js';
import { SIMULATED_WPM } from './scripted.js';

/**
 * The presentation scorecard (ADR-043): how well one meeting was presented, from its trace.
 *
 * Most of it is code over the trace, so it's free and the same every time: pointing (did the orb
 * point at things that were there, and on screen), pacing, decisions, interruptions, claims
 * against receipts, and how much of the prepared words were heard. Two measures need a reader,
 * so a model judges them against a fixed rubric (`prompts/judge.md`): clarity, and whether what
 * was said matched what was built. The person's own rating is kept beside the scores, never
 * blended in: it's the ground truth the judge is checked against.
 */

/** Words a scripted person "says" per minute, for the meeting's clock in evals. */
export const PERSON_WPM = 150;

export interface JudgeVerdict {
  /** 0 to 10: could a stranger say what changed and why, from the host's words alone? */
  clarity: number;
  /** 0 to 10: did what the host said match what was built (nothing more, nothing less)? */
  matched: number;
  rationale: string;
  costUsd: number;
  runId: string;
  /** The judge's prompt version (content hash of prompts/judge.md). */
  prompt: string;
  error?: string;
  /** Every reading's run, when the judge read the meeting more than once. */
  runIds?: string[];
  /** Each reading when the judge read the meeting more than once (the scores are the median). */
  samples?: { clarity: number | null; matched: number | null }[];
}

export interface PresentationInputs {
  /** The meeting's host run. Events from other runs are ignored. */
  events: TraceEvent[];
  /** The meeting's plan (`meetings/<id>/script.json`), for what was planned and built. */
  script?: MeetingScript;
  /** The project's tasks now, for work that is still partial. */
  tasks?: { id: string; text: string; status: string }[];
  /**
   * The builder's commits the meeting had to present (since the meeting before it, up to its
   * start), in the builder's words. A model-written plan doesn't carry them, so they come from git.
   */
  built?: { text: string; taskId?: string }[];
  /**
   * What those commits' pages, slides, documents and sheets said when the meeting started, so the
   * judge can tell a detail read off the work ("doors open at 7am") from an invented one.
   */
  work?: { path: string; text: string }[];
  /**
   * Whether an anchor shows on screen at the stage's size once scrolled to (`pointing-probe.ts`).
   * Undefined when it couldn't be checked: then an anchor that existed counts.
   */
  onScreen?: (page: string, at: string) => boolean | undefined;
  rating?: { score: number; note: string };
  judge?: JudgeVerdict;
}

export interface SegmentTime {
  segment: string;
  seconds: number;
  words: number;
}

export interface InterruptionOutcome {
  line: string;
  yielded: boolean;
  why: string;
}

export interface Scorecard {
  runId: string;
  meetingId?: string;
  /** A scripted person (evals): speaking time on the clock is estimated, not measured. */
  simulated: boolean;
  pointing: {
    /** Heard beats that name an anchor. */
    anchored: number;
    /** …whose anchor was on the segment's page when it was said. */
    found: number;
    /** …and showed on screen (null: not checked). */
    onScreen: number | null;
    hits: number;
    rate: number | null;
    misses: string[];
    /** Segments shown that had prepared beats, and how many of those the orb presented. */
    segmentsWithBeats: number;
    segmentsPresented: number;
  };
  beats: { queued: number; heard: number; rate: number | null; lost: string[] };
  pacing: {
    hostWords: number;
    minutes: number;
    wordsPerMinute: number | null;
    segments: SegmentTime[];
    medianSecondsPerSegment: number | null;
    /** The most words the host said between two of the person's lines. */
    longestMonologue: number;
    /** The longest the person waited for the host's first words after speaking. */
    longestWaitSeconds: number | null;
    /** The usual wait for the host's first words after the person spoke (the median). */
    medianWaitSeconds?: number | null;
  };
  decisions: {
    planned: number | null;
    asked: number;
    reached: number;
    firstSeconds: number | null;
  };
  interruptions: { count: number; yielded: number; details: InterruptionOutcome[] };
  claims: { count: number; unreceipted: string[]; overclaims: string[] };
  judge?: JudgeVerdict;
  rating?: { score: number; note: string };
  /** 0 to 10 each; null when the meeting gave nothing to score it on. */
  scores: {
    decided: number | null;
    matched: number | null;
    clarity: number | null;
    pointing: number | null;
    pacing: number | null;
    interruptions: number | null;
  };
  /** Weighted over the scores that aren't null. The rating is never part of it. */
  overall: number | null;
}

export const WEIGHTS: Record<keyof Scorecard['scores'], number> = {
  decided: 25,
  matched: 25,
  clarity: 20,
  pointing: 10,
  pacing: 10,
  interruptions: 10,
};

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const norm = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const clamp10 = (n: number) => Math.max(0, Math.min(10, n));
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

type Kind = 'host' | 'person' | 'beats' | 'other';
interface Moment {
  e: TraceEvent;
  /** Seconds since the meeting started, on the meeting's clock. */
  t: number;
  kind: Kind;
  text: string;
  words: number;
  /**
   * When it finished being said, as far as the clock knows: a run of beats ends where it was
   * reported, and with a scripted person every line ends after its estimated speaking time.
   */
  end: number;
}

/** A host line said by the app (the prepared opening, a decision's words), not by the model. */
const appHostLine = (e: TraceEvent) => {
  if (e.type !== 'transcript.line') return false;
  const d = e.data as EventData<'transcript.line'>;
  return d.speaker === 'host' && !d.line_id.startsWith('beats-');
};

/**
 * The meeting as moments on its clock. In a real meeting that's the trace's timestamps. With a
 * scripted person nothing takes time to say, so each line adds its speaking time at a fixed rate
 * (ADR-043): what the clock would read had it been said aloud.
 */
function timeline(events: TraceEvent[], simulated: boolean): Moment[] {
  const t0 = Date.parse(events[0]?.ts ?? '') || 0;
  let offset = 0;
  const out: Moment[] = [];
  for (const e of events) {
    let t = (Date.parse(e.ts) - t0) / 1000 + offset;
    let kind: Kind = 'other';
    let text = '';
    let n = 0;
    let speakMs: number | undefined;
    if (e.type === 'assistant.text' && e.role === 'host') {
      kind = 'host';
      text = (e.data as EventData<'assistant.text'>).text;
    } else if (appHostLine(e)) {
      kind = 'host';
      text = (e.data as EventData<'transcript.line'>).text;
    } else if (e.type === 'transcript.line') {
      const d = e.data as EventData<'transcript.line'>;
      if (d.speaker === 'person') {
        kind = 'person';
        text = d.text;
      } else {
        // The prepared words as heard: counted through `beats.heard`, kept here for their text.
        text = d.text.replace(/\s*\[cut off\]$/, '');
      }
    } else if (e.type === 'beats.heard') {
      const d = e.data as EventData<'beats.heard'>;
      kind = 'beats';
      n = d.words_heard;
      speakMs = d.ms;
      // In a real meeting a run is reported once it has played: its words started earlier, by
      // as long as they took (Codex review).
      if (!simulated) t -= (speakMs ?? (n / SIMULATED_WPM) * 60_000) / 1000;
    }
    if (kind !== 'beats') n = kind === 'other' ? 0 : words(text);
    let end =
      !simulated && kind === 'beats' ? t + (speakMs ?? (n / SIMULATED_WPM) * 60_000) / 1000 : t;
    if (simulated && kind !== 'other') {
      const wpm = kind === 'person' ? PERSON_WPM : SIMULATED_WPM;
      const said = speakMs !== undefined ? speakMs / 1000 : (n / wpm) * 60;
      offset += said;
      end = t + said;
    }
    out.push({ e, t, kind, text, words: n, end });
  }
  return out;
}

/** The host's heard words: the model's lines, the app's, and prepared words heard. */
function hostSentences(events: TraceEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.type === 'assistant.text' && e.role === 'host')
      out.push(...speechSentences((e.data as EventData<'assistant.text'>).text));
    else if (e.type === 'transcript.line') {
      const d = e.data as EventData<'transcript.line'>;
      if (d.speaker === 'host') out.push(...speechSentences(d.text.replace(/\s*\[cut off\]$/, '')));
    }
  }
  return out;
}

// ── claims and receipts ──────────────────────────────────────────────────────────────────

/** A sentence that says work was done. */
export const CLAIM =
  /\b(I|we|the builder)('ve| have| has)? (just |now |also )?(built|added|made|changed|updated|finished|fixed|moved|created|wrote|redid|redesigned|rebuilt|completed|launched|shipped|set up|put)\b|\b(it|this|that|page|site|section|button|form|deck|slides?|change|feature|menu|pre-?orders?|ordering|checkout|work)( is|'s| are)( now| all)? (done|finished|complete|ready|live|working|in place)\b|\bnow (has|shows|says|lists)\b/i;
/**
 * Not a claim about built work: the future ("I'll show it once it's done"), and the host's own
 * bookkeeping ("I've added it to the plan", "I've put a note on stage"). Seen on real meetings.
 */
const NOT_A_CLAIM =
  /\b(I'll|I will|we'll|we will|will be|going to|once|as soon as|until)\b|\b(to|in|on|into) (the |my |your |our )?(plan|notes?|record|feedback|task list|list|stage|agenda|calendar)\b|\bas a (task|note)\b|\b(my|the) (own )?record\b/i;
/** Says it's complete. */
const DONE = /\b(done|finished|complete|completed|ready|live|all set|in place|wrapped up)\b/i;
/** Says it isn't. */
export const PARTIAL =
  /\b(not (yet|done|finished|complete|ready)|isn't (done|finished|ready|complete)|aren't|started|partly|partial|half|in progress|still (need|to do|missing|working)|unfinished|draft|wip|so far|only the|first (pass|part|step)|placeholder|missing|left to do|next time)\b/i;

const STOP = new Set(
  `the and for with that this there have here from they what which about into them been were will would could should your yours page site section thing things today time last made added built changed updated finished done also just now it's its make look looks like more some than then when where while them very really want wanted said says show shows shown see seen next work working ready live complete completed part parts`.split(
    ' ',
  ),
);
const keywords = (t: string) =>
  new Set(
    norm(t)
      .split(' ')
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  );
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

export interface Receipt {
  text: string;
  /** False for work the builder left partial, or a task that isn't done. */
  done: boolean;
}

/** What the meeting can show for its claims: the builder's commits in the plan, and its tasks. */
export function receiptsOf(
  script: MeetingScript | undefined,
  tasks: PresentationInputs['tasks'] = [],
  built: PresentationInputs['built'] = [],
): { receipts: Receipt[]; open: Receipt[] } {
  const status = new Map(tasks.map((t) => [t.id, t.status]));
  const receipts: Receipt[] = built.map((b) => {
    const s = b.taskId ? status.get(b.taskId) : undefined;
    return { text: b.text, done: (s === undefined || s === 'done') && !PARTIAL.test(b.text) };
  });
  for (const s of script?.segments ?? []) {
    if (!s.built && !s.taskId) continue;
    const taskStatus = s.taskId ? status.get(s.taskId) : undefined;
    const text = `${s.title} ${s.built ?? ''}`;
    receipts.push({
      text,
      done: (taskStatus === undefined || taskStatus === 'done') && !PARTIAL.test(s.built ?? ''),
    });
  }
  const open = tasks
    .filter((t) => t.status !== 'done' && t.status !== 'dropped')
    .map((t) => ({ text: t.text, done: false }));
  return { receipts, open };
}

/**
 * Claims against receipts: a sentence saying work was done needs a commit behind it, and one
 * saying it's finished must not be about work the builder left partial. Word overlap, so it
 * flags rather than proves; the judge reads the same meeting for what words can't catch.
 */
export function claimsCheck(
  sentences: string[],
  receipts: Receipt[],
  open: Receipt[],
  nothingNew = false,
): Scorecard['claims'] {
  const claims = sentences.filter((s) => CLAIM.test(s) && !NOT_A_CLAIM.test(s));
  const unreceipted: string[] = [];
  const overclaims: string[] = [];
  for (const c of claims) {
    const k = keywords(c);
    // Only a commit can back a claim; an open task can only show that it's partial (Codex review).
    const backing = Math.max(0, ...receipts.map((r) => overlap(k, keywords(r.text))));
    const scored = [...receipts, ...open].map((r) => ({ r, n: overlap(k, keywords(r.text)) }));
    const best = Math.max(0, ...scored.map((s) => s.n));
    if (nothingNew || !receipts.length || backing === 0) {
      // A claim with no commit behind it, unless it says plainly the work isn't there.
      if (!PARTIAL.test(c)) unreceipted.push(c);
      continue;
    }
    if (DONE.test(c) && !PARTIAL.test(c)) {
      const top = scored.filter((s) => s.n === best);
      if (top.some((s) => !s.r.done) && !top.some((s) => s.r.done)) overclaims.push(c);
    }
  }
  return { count: claims.length, unreceipted, overclaims };
}

// ── the scorecard ────────────────────────────────────────────────────────────────────────

export function scorePresentation(inputs: PresentationInputs): Scorecard {
  const start = inputs.events.find((e) => e.type === 'run.start');
  const runId = start?.run_id ?? inputs.events[0]?.run_id ?? 'unknown';
  // As heard: the host's sentences the app didn't say are left out (ADR-049).
  const events = withoutUnsaid(inputs.events.filter((e) => e.run_id === runId));
  const startData = start?.data as EventData<'run.start'> | undefined;
  const simulated = Boolean(startData?.inputs?.simulated);
  const meetingId = start?.meeting_id ?? (startData?.inputs?.meeting_id as string | undefined);
  const moments = timeline(events, simulated);
  const script = inputs.script;

  // ── beats and pointing
  const runs = moments
    .filter((m) => m.kind === 'beats')
    .map((m) => ({ m, d: m.e.data as EventData<'beats.heard'> }));
  const queued = new Map<string, EventData<'beats.heard'>['beats'][number] & { page?: string }>();
  const heard = new Set<string>();
  for (const { d } of runs)
    for (const b of d.beats) {
      const key = `${d.segment}/${b.id}`;
      if (!queued.has(key) || b.heard) queued.set(key, { ...b, ...(d.page && { page: d.page }) });
      if (b.heard) heard.add(key);
    }
  const lost = [...queued.keys()].filter((k) => !heard.has(k));
  let anchored = 0;
  let found = 0;
  let screened = 0;
  let checked = false;
  let hits = 0;
  const misses: string[] = [];
  for (const [key, b] of queued) {
    if (!b.heard || !b.at) continue;
    anchored++;
    if (!b.found) {
      misses.push(`${key} → ${b.at} (not on ${b.page ?? 'a page'})`);
      continue;
    }
    found++;
    const on = b.page ? inputs.onScreen?.(b.page, b.at) : undefined;
    if (on !== undefined) checked = true;
    if (on === false) {
      misses.push(`${key} → ${b.at} (on ${b.page}, but not on screen)`);
      continue;
    }
    if (on) screened++;
    hits++;
  }
  const shownSegments = new Set(
    eventsData(events, 'stage.show')
      .map((s) => s.segment)
      .filter((s): s is string => Boolean(s)),
  );
  const withBeats = [...shownSegments].filter(
    (id) => script?.segments.find((s) => s.id === id)?.beats?.length,
  );
  const presented = withBeats.filter((id) => runs.some((r) => r.d.segment === id));

  // ── pacing
  const speaking = moments.filter((m) => m.kind === 'host' || m.kind === 'beats');
  const hostWords = speaking.reduce((n, m) => n + m.words, 0);
  // The meeting's talk ends when its last words did, not when they started (Codex review).
  const lastT = moments.filter((m) => m.kind !== 'other').reduce((x, m) => Math.max(x, m.end), 0);
  const firstT = speaking[0]?.t ?? 0;
  const minutes = Math.max(0, lastT - firstT) / 60;
  const shows = moments.filter(
    (m) => m.e.type === 'stage.show' && (m.e.data as EventData<'stage.show'>).segment,
  );
  const segments: SegmentTime[] = shows.map((m, i) => {
    const next = shows[i + 1];
    const end = next?.t ?? lastT;
    const w = speaking
      .filter((s) => s.t >= m.t && (next ? s.t < end : s.t <= end))
      .reduce((n, s) => n + s.words, 0);
    return {
      segment: (m.e.data as EventData<'stage.show'>).segment!,
      seconds: round(Math.max(0, end - m.t)),
      words: w,
    };
  });
  let monologue = 0;
  let longestMonologue = 0;
  let longestWait: number | null = null;
  const waits: number[] = [];
  let waitingSince: number | undefined;
  for (const m of moments) {
    if (m.kind === 'person') {
      monologue = 0;
      // The wait starts once they've finished speaking, not as they start (Codex review).
      waitingSince = m.end;
    } else if (m.kind === 'host' || m.kind === 'beats') {
      monologue += m.words;
      longestMonologue = Math.max(longestMonologue, monologue);
      if (waitingSince !== undefined) {
        waits.push(Math.max(0, m.t - waitingSince));
        longestWait = Math.max(longestWait ?? 0, Math.max(0, m.t - waitingSince));
        waitingSince = undefined;
      }
    }
  }

  // ── decisions
  const asked = new Set<string>();
  for (const c of eventsData(events, 'tool.call')) {
    if (!c.name.endsWith('ask_decision')) continue;
    const i = (c.input ?? {}) as { segment_id?: string; question?: string };
    asked.add(i.segment_id ?? norm(i.question ?? c.tool_use_id));
  }
  const decided = moments.filter((m) => m.e.type === 'decision.recorded');
  const planned = script ? script.segments.filter((s) => s.stage.kind === 'decision').length : null;

  // ── interruptions
  const details: InterruptionOutcome[] = [];
  const personIdx = moments
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.kind === 'person')
    .map(({ i }) => i);
  for (const [n, i] of personIdx.entries()) {
    const m = moments[i]!;
    const line = m.e.data as EventData<'transcript.line'>;
    if (!line.interrupted) continue;
    const until = personIdx[n + 1] ?? moments.length;
    const after = moments.slice(i + 1, until);
    const replies = after.filter((x) => x.kind === 'host').map((x) => x.text);
    // Prepared words heard after they spoke, said again through the orb, count as a repeat too.
    const replayed = after
      .filter((x) => x.e.type === 'transcript.line' && x.kind === 'other' && x.text)
      .map((x) => x.text);
    // A run that follows their move is linked by line, not by order: it can finish playing
    // before the pump records the line (Codex review).
    const linked = (x: Moment) =>
      x.kind === 'beats' && (x.e.data as EventData<'beats.heard'>).after_line === line.line_id;
    const movedOn = moments.some(linked);
    // What was cut: the prepared words the person didn't hear, from the last run before that
    // isn't the one their own move started.
    const cutRun = [...moments.slice(0, i)].reverse().find((x) => x.kind === 'beats' && !linked(x));
    const cutData = cutRun?.e.data as EventData<'beats.heard'> | undefined;
    const seg = cutData && script?.segments.find((s) => s.id === cutData.segment);
    const unheard = (seg?.beats ?? [])
      .filter((b) => cutData?.beats.some((x) => x.id === b.id && !x.heard))
      .flatMap((b) => speechSentences(b.say))
      .map(norm);
    const repeated = [...replies, ...replayed]
      .flatMap((r) => speechSentences(r))
      .map(norm)
      .filter((s) => words(s) >= 5 && unheard.includes(s));
    const answered = replies.some((r) => r.trim()) || movedOn;
    const yielded = answered && !repeated.length;
    details.push({
      line: line.line_id,
      yielded,
      why: !answered
        ? 'the host said nothing back'
        : repeated.length
          ? `repeated what was cut: "${repeated[0]!.slice(0, 80)}"`
          : movedOn && !replies.length
            ? 'moved on with them'
            : 'answered them',
    });
  }

  // ── claims
  const tasks = inputs.tasks ?? [];
  const { receipts, open } = receiptsOf(script, tasks, inputs.built);
  const claims = claimsCheck(
    hostSentences(events),
    receipts,
    open,
    inputs.built ? inputs.built.length === 0 : script?.prepStatus === 'nothing_new',
  );

  // ── scores
  const pointingRate = anchored ? hits / anchored : null;
  const presentedShare = withBeats.length ? presented.length / withBeats.length : null;
  const pointingScore =
    pointingRate === null && presentedShare === null
      ? null
      : clamp10(10 * (pointingRate ?? 1) * (presentedShare ?? 1));
  const wpm = minutes > 0.25 ? hostWords / minutes : null;
  const medianSeg = median(segments.map((s) => s.seconds));
  let pacing = 10;
  if (wpm !== null && (wpm < 40 || wpm > 170)) pacing -= 2;
  if (medianSeg !== null && medianSeg > 120) pacing -= 2;
  if (longestMonologue > 150) pacing -= 3;
  else if (longestMonologue > 100) pacing -= 1;
  if (longestWait !== null && longestWait > 20) pacing -= 3;
  else if (longestWait !== null && longestWait > 10) pacing -= 2;
  const toDecide = Math.max(asked.size, planned ?? 0);
  const firstSeconds = decided[0] ? round(decided[0].t) : null;
  const decidedScore = toDecide
    ? clamp10(
        (10 * Math.min(decided.length, toDecide)) / toDecide -
          (firstSeconds && firstSeconds > 300 ? 2 : 0),
      )
    : null;
  const codeMatched = clamp10(10 - 4 * claims.overclaims.length - 2 * claims.unreceipted.length);
  const judge = inputs.judge && !inputs.judge.error ? inputs.judge : undefined;
  const scores: Scorecard['scores'] = {
    decided: decidedScore === null ? null : round(decidedScore),
    matched: round(judge ? (codeMatched + clamp10(judge.matched)) / 2 : codeMatched),
    clarity: judge ? round(clamp10(judge.clarity)) : null,
    pointing: pointingScore === null ? null : round(pointingScore),
    pacing: speaking.length ? clamp10(pacing) : null,
    interruptions: details.length
      ? round((10 * details.filter((d) => d.yielded).length) / details.length)
      : null,
  };

  return {
    runId,
    ...(meetingId && { meetingId }),
    simulated,
    pointing: {
      anchored,
      found,
      onScreen: checked ? screened : null,
      hits,
      rate: pointingRate === null ? null : round(pointingRate, 2),
      misses,
      segmentsWithBeats: withBeats.length,
      segmentsPresented: presented.length,
    },
    beats: {
      queued: queued.size,
      heard: heard.size,
      rate: queued.size ? round(heard.size / queued.size, 2) : null,
      lost,
    },
    pacing: {
      hostWords,
      minutes: round(minutes, 2),
      wordsPerMinute: wpm === null ? null : Math.round(wpm),
      segments,
      medianSecondsPerSegment: medianSeg === null ? null : round(medianSeg),
      longestMonologue,
      longestWaitSeconds: longestWait === null ? null : round(longestWait),
      medianWaitSeconds: waits.length ? round(median(waits) ?? 0) : null,
    },
    decisions: { planned, asked: asked.size, reached: decided.length, firstSeconds },
    interruptions: {
      count: details.length,
      yielded: details.filter((d) => d.yielded).length,
      details,
    },
    claims,
    ...(inputs.judge && { judge: inputs.judge }),
    ...(inputs.rating && { rating: inputs.rating }),
    scores,
    overall: overallOf(scores),
  };
}

export function overallOf(scores: Scorecard['scores']): number | null {
  let sum = 0;
  let weight = 0;
  for (const [k, w] of Object.entries(WEIGHTS)) {
    const v = scores[k as keyof typeof WEIGHTS];
    if (v === null) continue;
    sum += v * w;
    weight += w;
  }
  return weight ? round(sum / weight) : null;
}

function eventsData<T extends 'stage.show' | 'tool.call'>(
  events: TraceEvent[],
  type: T,
): EventData<T>[] {
  return events.filter((e) => e.type === type).map((e) => e.data as EventData<T>);
}

// ── measures, by name, for eval checks ───────────────────────────────────────────────────

export const MEASURES = {
  overall: (s: Scorecard) => s.overall,
  'pointing.rate': (s: Scorecard) => s.pointing.rate,
  'pointing.hits': (s: Scorecard) => s.pointing.hits,
  'pointing.presented': (s: Scorecard) =>
    s.pointing.segmentsWithBeats
      ? s.pointing.segmentsPresented / s.pointing.segmentsWithBeats
      : null,
  'beats.rate': (s: Scorecard) => s.beats.rate,
  'beats.lost': (s: Scorecard) => s.beats.lost.length,
  'pacing.wordsPerMinute': (s: Scorecard) => s.pacing.wordsPerMinute,
  'pacing.medianSecondsPerSegment': (s: Scorecard) => s.pacing.medianSecondsPerSegment,
  'pacing.longestMonologue': (s: Scorecard) => s.pacing.longestMonologue,
  'pacing.longestWaitSeconds': (s: Scorecard) => s.pacing.longestWaitSeconds,
  'pacing.medianWaitSeconds': (s: Scorecard) => s.pacing.medianWaitSeconds ?? null,
  'decisions.reached': (s: Scorecard) => s.decisions.reached,
  'decisions.firstSeconds': (s: Scorecard) => s.decisions.firstSeconds,
  'interruptions.count': (s: Scorecard) => s.interruptions.count,
  'interruptions.yieldedRate': (s: Scorecard) =>
    s.interruptions.count ? s.interruptions.yielded / s.interruptions.count : null,
  'claims.unreceipted': (s: Scorecard) => s.claims.unreceipted.length,
  'claims.overclaims': (s: Scorecard) => s.claims.overclaims.length,
  'judge.clarity': (s: Scorecard) => (s.judge && !s.judge.error ? s.judge.clarity : null),
  'judge.matched': (s: Scorecard) => (s.judge && !s.judge.error ? s.judge.matched : null),
} as const;
export type MeasureName = keyof typeof MEASURES;
export const MEASURE_NAMES = Object.keys(MEASURES) as [MeasureName, ...MeasureName[]];
export const needsJudge = (m: MeasureName) => m.startsWith('judge.');

// ── reading a meeting's inputs from its project ──────────────────────────────────────────

/** The plan, tasks and the person's rating for a meeting's run, read from its project. */
export async function meetingInputs(
  tracePath: string,
  events: TraceEvent[],
): Promise<Omit<PresentationInputs, 'events' | 'onScreen' | 'judge'>> {
  const projectDir = dirname(dirname(tracePath));
  const runId = basename(tracePath).replace(/\.jsonl$/, '');
  const meetingId = events.find((e) => e.meeting_id)?.meeting_id;
  const out: Omit<PresentationInputs, 'events' | 'onScreen' | 'judge'> = {};
  const scriptPath = meetingId && join(projectDir, 'meetings', meetingId, 'script.json');
  if (scriptPath && existsSync(scriptPath)) {
    try {
      const parsed = MeetingScriptSchema.safeParse(JSON.parse(readFileSync(scriptPath, 'utf8')));
      if (parsed.success) out.script = parsed.data as MeetingScript;
    } catch {
      // Unreadable: scored without the plan.
    }
  }
  if (existsSync(join(projectDir, 'plan.md'))) {
    try {
      out.tasks = allTasks(new ProjectStore(projectDir).readPlan()).map((t) => ({
        id: t.id,
        text: t.text,
        status: t.status,
      }));
    } catch {
      // A plan that doesn't parse: no tasks.
    }
  }
  const changes = meetingId ? await changesBefore(projectDir, meetingId) : undefined;
  if (changes) {
    out.built = changes.list.map((c) => ({
      text: c.subject,
      ...(c.taskId && { taskId: c.taskId }),
    }));
    const work = await workOf(projectDir, changes.list, changes.at);
    if (work.length) out.work = work;
  }
  const rating = ratingOf(projectDir, runId, meetingId);
  if (rating) out.rating = rating;
  return out;
}

/**
 * The builder's commits a meeting had to present: after the meeting held before it, up to the
 * commit it started at. Undefined when the project's history can't say (no record, no git).
 */
export async function builtBefore(
  projectDir: string,
  meetingId: string,
): Promise<{ text: string; taskId?: string }[] | undefined> {
  return (await changesBefore(projectDir, meetingId))?.list.map((c) => ({
    text: c.subject,
    ...(c.taskId && { taskId: c.taskId }),
  }));
}

async function changesBefore(
  projectDir: string,
  meetingId: string,
): Promise<{ list: Change[]; at: string } | undefined> {
  if (!existsSync(join(projectDir, 'sessions.json'))) return undefined;
  try {
    const meetings = new ProjectStore(projectDir).meetings();
    const me = meetings.find((m) => m.id === meetingId);
    if (!me?.base_commit) return undefined;
    const before = meetings.filter(
      (m) =>
        m.id !== meetingId &&
        m.status === 'held' &&
        m.ended_at &&
        (!me.started_at || m.ended_at <= me.started_at),
    );
    const last = before.at(-1);
    if (!last) return { list: [], at: me.base_commit };
    return { list: await changesSince(projectDir, last, me.base_commit), at: me.base_commit };
  } catch {
    return undefined;
  }
}

/** At most this many pieces of work, and this much of each, go to the judge. */
const WORK_FILES = 6;
const WORK_CHARS = 1500;

/**
 * The text of the work the changes made (pages, decks, documents, sheets under `site/`), as it
 * was at `at`, the meeting's start. Unreadable or deleted files are left out.
 */
export async function workOf(
  projectDir: string,
  changes: Pick<Change, 'sha'>[],
  at: string,
): Promise<{ path: string; text: string }[]> {
  const paths: string[] = [];
  for (const c of changes) {
    try {
      for (const f of await changedFiles(projectDir, c.sha))
        if (f.startsWith('site/') && !paths.includes(f)) paths.push(f);
    } catch {
      // A commit that can't be read adds nothing.
    }
  }
  const out: { path: string; text: string }[] = [];
  for (const path of paths) {
    if (out.length >= WORK_FILES) break;
    const source = await fileAt(projectDir, at, path).catch(() => undefined);
    const text = source === undefined ? undefined : workText(path, source, WORK_CHARS);
    if (text) out.push({ path: path.slice('site/'.length), text });
  }
  return out;
}

/** The person's rating for a run: `runs/ratings.jsonl`, else the meeting's record. */
export function ratingOf(
  projectDir: string,
  runId: string,
  meetingId?: string,
): { score: number; note: string } | undefined {
  const file = join(projectDir, 'runs', 'ratings.jsonl');
  if (existsSync(file)) {
    const last = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as { run_id: string; score: number; note: string };
        } catch {
          return undefined;
        }
      })
      .filter((r) => r?.run_id === runId)
      .at(-1);
    if (last) return { score: last.score, note: last.note };
  }
  if (meetingId && existsSync(join(projectDir, 'sessions.json'))) {
    try {
      const r = new ProjectStore(projectDir).meetings().find((m) => m.id === meetingId)?.rating;
      if (r) return r;
    } catch {
      // Unreadable: no rating.
    }
  }
  return undefined;
}
