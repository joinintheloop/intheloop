import { PhrasePicker } from './bridge.js';
import type { JobRecord } from './jobs.js';
import { plainSpeech } from './plain-speech.js';
import { contentWords } from './repeats.js';
import { speechSentences } from './speech-stream.js';

/**
 * When and how a background job's answer is said (ADR-094). Pure: the meeting gives it what it
 * knows about the floor and the jobs, and it answers; tested on its own like the bridge.
 *
 * Every line here is the app's, fixed in code, never the host's (the host's own lead-ins invent
 * things, ADR-078). The worker's own words (`spoken`) are said word for word after a lead-in
 * that only says whose answer it is.
 */

// ── the hand-off ─────────────────────────────────────────────────────────────────────────────

/**
 * Said the moment the host hands a question to Claude: short, like a coworker who says "let me
 * check" and keeps the meeting going (the owner, 2026-11-08: "if host needs some time to ask
 * claude -- say something like 'let me check' -- goal is fast answers, like a human coworker").
 */
export const HANDOFF_LINES = [
  'Let me check with Claude. Let’s keep going meanwhile.',
  'Let me check that with Claude, and we’ll keep moving.',
  'Let me ask Claude. We can keep going while it looks.',
  'I’ll check with Claude on that. Let’s carry on.',
  'Let me get Claude on that. Let’s keep going.',
] as const;

/** The same, when a decision waits on the answer: the decision is held, not taken. */
export const HANDOFF_PARKED = [
  'Let me check with Claude before we decide, so let’s hold that one.',
  'Let me ask Claude first, so let’s hold that decision for now.',
  'I’ll check with Claude, and we’ll hold the decision until it’s back.',
] as const;

/** When no job can start: plan usage, or the meeting's cap. It promises only the note. */
export function refusedLine(why: 'usage' | 'cap' | 'off'): string {
  return why === 'usage'
    ? "Claude's plan is nearly used up right now, so I've noted that one for after the meeting."
    : why === 'cap'
      ? "Claude's already looking into a few things for this meeting, so I've noted that one for after."
      : "I've noted that one for after the meeting.";
}

/** A job that's taking a while: once, at a quiet moment, and no promise of when. */
export function stillLine(job: Pick<JobRecord, 'question'>): string {
  return `Claude's still looking into ${aboutTopic(job.question)}.`;
}

/** A job that failed or found nothing. */
export const FAILURE_LINE = "Claude couldn't find that. I've noted it for after the meeting.";

/**
 * Words the app's own lines must never hold: an answer, a promise of an outcome or of when
 * ("before we wrap", Codex review, point 3), a number, or agreement.
 */
const PROMISES =
  /\b(yes|no|sure|definitely|will find|find out|soon|minute|minutes|second|seconds|before we (wrap|finish|end)|by the end|right back|shortly|answer is|found|cheaper|better|best)\b|\d/i;

/** True when a line says who's on it and promises nothing about what or when. */
export function promisesNothing(line: string): boolean {
  return !PROMISES.test(line.replace(/couldn't find that/i, ''));
}

export class HandoffPicker {
  private picker: PhrasePicker;
  constructor(random?: () => number) {
    this.picker = new PhrasePicker(random, 3);
  }
  pick(parked: boolean): string {
    return this.picker.pick(parked ? HANDOFF_PARKED : HANDOFF_LINES);
  }
}

// ── the delivery ─────────────────────────────────────────────────────────────────────────────

/**
 * "the logo question": what the question was about, for the app's own lines. A longer topic is
 * said as it is ("Claude's back on online ordering for a small bakery."): "the online ordering for
 * a small bakery question" sounded clumsy aloud (host bench with the real worker, 2026-11-02).
 */
export function aboutTopic(question: string, topic?: string): string {
  if (topic?.trim()) {
    const t = topic
      .trim()
      .replace(/^the\s+/i, '')
      .toLowerCase();
    return t.split(/\s+/).length <= 4 ? `the ${t} question` : t;
  }
  const words = question
    .replace(/[?.!]+$/, '')
    .split(/\s+/)
    .filter(Boolean);
  return words.length <= 8 ? `"${words.join(' ')}"` : 'your question';
}

/**
 * What the app says to deliver an answer: whose it is, then the worker's own words. A worker
 * that corrected something the host said first says so up front (Codex review, point 1). A
 * delivery cut off part-way is picked up where it was cut. `decidedBefore`: the person decided
 * the question it was for before the answer came: it's said anyway, as information.
 */
export function deliveryLines(job: JobRecord): { lead: string; body: string } {
  const r = job.result;
  if (!r) return { lead: '', body: '' };
  const about = aboutTopic(job.question, r.topic);
  const correction = r.corrects_host ? `${r.corrects_host} ` : '';
  const body = `${correction}${r.spoken}`.trim();
  if (job.delivery?.interrupted) {
    // Cut off part-way ("go on", ADR-100): never the opening lead-in again, which they heard
    // and which made a resumed answer sound restarted (host lab, 2026-11-02). What they heard is
    // the voice's words (plain speech), so it's matched against both forms of the body.
    const heard = job.delivery.heard ?? '';
    const rest = heard ? restAfter(body, heard) : undefined;
    if (rest) return { lead: `The rest of Claude's answer on ${about}:`, body: rest };
    if (rest === undefined) return { lead: `Picking up where I was on ${about}:`, body };
  }
  const lead = r.corrects_host
    ? `A correction from Claude on ${about}:`
    : job.delivery?.decidedBefore
      ? `Claude's back on ${about}, which you've already decided:`
      : `Claude's back on ${about}.`;
  return { lead, body };
}

/**
 * What's left of `body` after the sentences `heard` holds. By words, so the voice's plain-speech
 * form (no markdown marks, other spacing) still lines up. Undefined when it doesn't line up;
 * empty when all of it was heard.
 */
function restAfter(body: string, heard: string): string | undefined {
  if (body.startsWith(heard)) return body.slice(heard.length).trim();
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const target = norm(heard);
  const sentences = speechSentences(body);
  let acc = '';
  for (let i = 0; i < sentences.length; i++) {
    acc += norm(plainSpeech(sentences[i]!));
    if (acc === target) return sentences.slice(i + 1).join(' ');
    if (!target.startsWith(acc)) break;
  }
  return undefined;
}

/** What the person has on the floor right now, from real signals (ADR-071). */
export interface FloorView {
  /** The host is writing a reply, or a message for it is waiting. */
  hostBusy: boolean;
  /** Claude's voice is speaking or has speech queued (prepared words included). */
  speaking: boolean;
  /** The person is talking, or their speech is being recognised. */
  personTalking: boolean;
  /** A decision or confirmation card is up, waiting for them. */
  card: boolean;
  /** How long nobody has said anything (ms). */
  quietMs: number;
  /** How long since the person moved the meeting (Next, Back, a jump), ms. */
  movedMs: number;
  /** They're away from the app (ADR-083). */
  away?: boolean;
}

export const DELIVERY = {
  /** The floor has been clear this long before the app speaks up unasked. */
  quietMs: 2500,
  /** And the person hasn't just moved the meeting. */
  movedMs: 2000,
  /**
   * After the host offered the answer ("Want it now?"), the floor is theirs to reply: a short
   * pause is them thinking, not a yes (ADR-100). Only a long quiet lets the app go ahead.
   */
  offeredQuietMs: 10_000,
};

/**
 * Whether the app may say an answer now without being asked: the floor is clear (nobody
 * talking, nothing queued, no card waiting, the host not mid-reply) and has been for a moment.
 * Conversational permission, not just silence (Codex review, point 3): a card waiting means the
 * person is deciding, and a move means they've just chosen where to go. With `job`: an answer
 * the host has offered waits for the person's reply, or a long quiet (ADR-100).
 */
export function mayDeliver(
  f: FloorView,
  job?: Pick<JobRecord, 'delivery'>,
): { ok: true } | { ok: false; why: string } {
  if (f.away) return { ok: false, why: 'away' };
  if (f.personTalking) return { ok: false, why: 'person talking' };
  if (f.speaking) return { ok: false, why: 'speaking' };
  if (f.hostBusy) return { ok: false, why: 'host busy' };
  if (f.card) return { ok: false, why: 'card waiting' };
  if (f.movedMs < DELIVERY.movedMs) return { ok: false, why: 'just moved' };
  if (f.quietMs < DELIVERY.quietMs) return { ok: false, why: 'not quiet yet' };
  if (job?.delivery?.offered && f.quietMs < DELIVERY.offeredQuietMs)
    return { ok: false, why: 'offered, waiting for their reply' };
  return { ok: true };
}

/**
 * Which ready answer goes first: the one that matters most now, not the oldest (Codex review,
 * point 3). A parked decision's answer first (the meeting is waiting on it); then the one most
 * about what's on stage and what was said last; then the oldest.
 */
export function pickReady(
  ready: JobRecord[],
  now: { stage?: string; lastLine?: string; parked?: string[] },
): JobRecord | undefined {
  if (!ready.length) return undefined;
  const near = new Set(contentWords(`${now.stage ?? ''} ${now.lastLine ?? ''}`));
  const score = (j: JobRecord) => {
    let s = 0;
    if (j.need === 'decision' && j.decision && now.parked?.includes(j.decision)) s += 100;
    const words = new Set(contentWords(`${j.question} ${j.result?.topic ?? ''}`));
    for (const w of words) if (near.has(w)) s += 3;
    return s;
  };
  return [...ready].sort(
    (a, b) => score(b) - score(a) || a.at.requested.localeCompare(b.at.requested),
  )[0];
}
