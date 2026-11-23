import { readFileSync } from 'node:fs';
import { readsAsAgreement } from './agreement.js';
import type { Anchor } from './anchor.js';
import type { BeatsHeard } from './beats-heard.js';
import type { MeetingPosition } from './position.js';
import type { PutBackChange, PutBackResult } from './put-back.js';
import type { ScreenWhy } from './screens.js';
import type { Beat, DecisionOptionT, StageItem } from './stage.js';

export { readsAsAgreement };

/**
 * A Channel is how a meeting reaches the person. The meeting logic is the same whether the
 * person is typing in a terminal (M1), talking in the Electron app (M3), replying to an email
 * (async mode, later), or is a recorded transcript (`inloop process`, and the M2 eval runner).
 *
 * Choices and confirmations go through the channel, not through the model, so the app captures
 * the answer from a real input event (Codex review #8).
 */

export interface UserTurn {
  text: string;
  lineId: string;
  /** What the person was pointing at (a CSS selector, a segment or decision id). */
  target?: string;
  /** The pin, or what the person was looking at, when they said it. */
  anchor?: Anchor;
  /** The person moved the meeting by click or key: next, back, a jump, or a slide (#36). */
  go?: TurnGo;
  /** The person stopped the host mid-reply (Stop, Esc, talking over it); the rest wasn't said. */
  cutOff?: {
    /** The last sentence that started to sound: where it was cut. */
    heard?: string;
    /** Prepared words the orb was presenting that the person didn't hear (#38). */
    unheard?: string;
    /** The rest of the host's own reply, which the person didn't hear. */
    rest?: string;
  };
  /** Claude's voice went off (true) or back on (false) since the host was last told. */
  reading?: boolean;
  /**
   * A screenshot the person sent from their phone with this turn (ADR-081): the JPEG at `path`
   * (the project's ignored `.inloop/screens/`), now on stage as "Your screen".
   */
  screen?: { id: string; path: string; width?: number; height?: number };
  /**
   * Frames from a live share of their phone's screen that go with this turn, oldest first: each
   * a JPEG at `path`, and why the phone picked it. The latest is on stage as "Your screen".
   */
  screens?: LiveFrame[];
  /** They started (true) or stopped (false) sharing their phone's screen live since the host was last told. */
  sharing?: boolean;
  /** The person clicked "Put it back" (or "Bring it back"), and the app did it (#29). */
  putBack?: { label: string; sha: string; bringBack?: boolean; note?: string };
  /** The person left the phone app mid-meeting and came back, this long away (ADR-083). */
  away?: { seconds: number };
  /**
   * Not the person's turn: they've been quiet this long since the host asked `asked`, and the
   * app hands the host its one nudge (ADR-102). No transcript line; `text` is empty.
   */
  nudge?: { quietMs: number; asked: string };
}

/** A frame from a live share of the person's phone screen. */
export interface LiveFrame {
  id: string;
  path: string;
  width?: number;
  height?: number;
  why?: ScreenWhy;
}

/** What `lookAtScreen` got: the phone's latest frame, or why there's none. */
export type ScreenLook =
  | { ok: true; screen: LiveFrame }
  | { ok: false; why: 'not-sharing' | 'timeout' };

export interface TurnGo {
  how: 'next' | 'back' | 'jump' | 'slide';
  from?: { id: string; title: string };
  to?: { id: string; title: string; kind: string };
  slide?: { n: number; total: number };
  /** Decisions moved past without an answer, still the person's to make. */
  open?: { id: string; title: string }[];
  /** The decision card that was open when they moved on. */
  skippedAsk?: string;
  /** The host was speaking or writing when they moved, and what it last said. */
  cutOff: boolean;
  heard?: string;
  /** The orb presenter said the section's prepared words as it went up (#38). */
  said?: string;
}

/**
 * `quote` is set for transcripts: the cited line, kept with the record. Transcript decisions are
 * the host model's reading of what was said, so they stay auditable rather than being treated as
 * captured input (Codex review).
 */
export type Captured<T> =
  | ({ ok: true; via: 'terminal' | 'click' | 'voice' | 'transcript'; quote?: string } & T)
  /** `said`: what the person answered instead, when they spoke rather than picked. */
  | { ok: false; error: string; said?: string };

export interface Evidence {
  /** Transcript mode: the line where the person made the choice or gave the OK. */
  lineId?: string;
  /** Transcript mode: the option the host read from that line. */
  optionId?: string;
}

export interface Channel {
  readonly kind: 'transcript' | 'terminal' | 'voice' | 'email';
  readonly mode: 'live' | 'async';
  /**
   * A scripted person in an eval: no time passes while words are said or heard, so the
   * presentation scorecard adds speaking time at a fixed rate to the meeting's clock (ADR-043).
   */
  readonly simulated?: boolean;
  /** The person's next turn, or null when they've left (or the transcript is used up). */
  nextTurn(): Promise<UserTurn | null>;
  /**
   * `rest`: when part of the text was already handed to `sayAhead`, what's left to speak ('' for
   * nothing). Absent: speak all of it.
   */
  say(text: string, opts?: { rest?: string }): Promise<void>;
  /**
   * Live channels that speak: one finished sentence of a reply the host is still writing, so
   * speech can start before the reply is done. The whole reply still arrives through `say`.
   */
  sayAhead?(sentence: string): void;
  /**
   * Live channels that speak: words the app will say soon (a kickoff's next question, ADR-105).
   * Their speech is made now, while the person talks, so it plays without a wait when it's due.
   */
  prepareSpeech?(text: string): void;
  /** The host began a new response (to a new message), which may span several tool calls. */
  hostResponse?(): void;
  /**
   * The orb presenter is on (#38): a prepared segment's beats are said by the app, word for word,
   * each sentence tagged with its beat so the orb moves with it. Absent or false: the host says
   * the words.
   */
  readonly presentsBeats?: boolean;
  /**
   * Says a segment's beats (see `presentsBeats`). Resolves, once nothing more of them will be
   * said, with what the person actually heard (a stop or a move can cut them anywhere).
   */
  sayBeats?(segment: string, beats: Beat[]): Promise<BeatsHeard>;
  /**
   * Called with how every run of beats went, whoever started it (the opening, the host showing a
   * segment, the person's Next or Back): the transcript records what was heard from this.
   */
  onBeatsHeard?(listener: (o: BeatsHeard) => void): void;
  /**
   * Presents what's on stage. `segment`: the meeting-plan segment this is, when the host showed
   * one. `gen`: the meeting position's generation for this move (position.ts); a channel that
   * presents asynchronously shows nothing once a newer move has happened.
   */
  show(item: StageItem, segment?: string, gen?: number): Promise<void>;
  /**
   * Live channels: follow the meeting's one position (position.ts) instead of keeping their own,
   * and hold host moves while the person has the floor.
   */
  follow?(position: MeetingPosition): void;
  choose(
    question: string,
    options: DecisionOptionT[],
    evidence?: Evidence,
  ): Promise<Captured<{ optionId: string }>>;
  confirm(summary: string, evidence?: Evidence): Promise<Captured<{ confirmed: boolean }>>;
  /**
   * Asks how the meeting was. `onChange`: live channels let the person change their rating after
   * giving it (the After card stays up); each later score for the same ask goes there.
   */
  rate(
    onChange?: (rating: { score: number; note: string }) => void,
  ): Promise<{ score: number; note: string } | null>;
  /**
   * App notices for the person: builder finished, the cost meter, etc. `show` puts it on screen
   * as a toast where the channel has one, not only in the log.
   */
  note(text: string, opts?: { show?: boolean }): void;
  /**
   * Live channels that nudge once after a quiet stretch (ADR-102): called when the app said its
   * own line over a waiting card, so the transcript and the trace have it. (A nudge after the
   * host's own question comes as a `nudge` turn instead.)
   */
  onNudge?(
    listener: (n: { quietMs: number; kind: 'choice' | 'confirm'; said: string }) => void,
  ): void;
  /**
   * Channels whose person can share their phone's screen live: asks the phone for its latest
   * frame and waits a few seconds for it (`look_at_screen`).
   */
  lookAtScreen?(): Promise<ScreenLook>;
  /**
   * Put it back (#29): what on stage, or just made, the person can undo now (a before/after, a
   * live edit), or null. Live channels that offer the chip keep it; others leave it out.
   */
  readonly putBackOffer?: PutBackChange | null;
  /** A live edit just landed: offer to put it back. */
  offerPutBack?(change: PutBackChange): void;
  /**
   * The meeting hands the channel how a change is put back (the git work and the trace), so a
   * click in the window and the host's `put_back` go through one path.
   */
  onPutBack?(
    handler: (change: PutBackChange, via: 'click' | 'host') => Promise<PutBackResult>,
  ): void;
  /**
   * A change was put back (or brought back): the window shows `page`, the work as it is now.
   * `gen`: the position's generation for that move (the meeting has already made it).
   */
  putBackDone?(
    change: PutBackChange,
    result: Extract<PutBackResult, { ok: true }>,
    page: string,
    gen?: number,
  ): void;
  /**
   * Asks the person for a folder of their existing work (ADR-110): a card whose button opens
   * the Mac's folder picker. `what`: which folder and what for, in a sentence. Ok when they
   * shared one; the folder itself is read from the loop's shared folders, never from the answer.
   * Absent where there's no picker (the terminal, a transcript, a replay).
   */
  askFolder?(what: string): Promise<Captured<Record<never, never>>>;
}

// ── Recorded transcripts ─────────────────────────────────────────────────────────────────

export interface TranscriptLine {
  lineId: string;
  speaker: string;
  text: string;
  isPerson: boolean;
}

const AI_SPEAKERS = /^(host|claude|assistant|ai|in the loop)$/i;

/**
 * Parses `Speaker: text` lines (bold speaker names like `**Maya:**` are fine too). Speakers called
 * Host/Claude/Assistant are the AI; everyone else is the person. Lines without a speaker continue
 * the previous line.
 */
export function parseTranscript(md: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('---')) continue;
    // Replays feed back the line ids we added ("[L3] Maya: …"); drop them, they're reassigned.
    const m = line
      .replace(/^\[L\d+\]\s*/, '')
      .match(/^\*{0,2}([A-Za-z][\w .'-]{0,30}?)\*{0,2}:\*{0,2}\s+(.*)$/);
    if (m) {
      const speaker = m[1]!.trim();
      lines.push({
        lineId: `L${lines.length + 1}`,
        speaker,
        text: m[2]!.trim(),
        isPerson: !AI_SPEAKERS.test(speaker),
      });
    } else if (lines.length) {
      lines.at(-1)!.text += ` ${line}`;
    }
  }
  return lines;
}

/** A finished meeting, replayed as input. Choices must cite the line where the person made them. */
export class RecordedTranscript implements Channel {
  readonly kind = 'transcript' as const;
  readonly mode = 'async' as const;
  readonly lines: TranscriptLine[];
  private delivered = false;
  readonly said: string[] = [];
  readonly shown: StageItem[] = [];

  constructor(md: string) {
    this.lines = parseTranscript(md);
    if (!this.lines.length) throw new Error('transcript has no "Speaker: text" lines');
  }

  static fromFile(path: string): RecordedTranscript {
    return new RecordedTranscript(readFileSync(path, 'utf8'));
  }

  async nextTurn(): Promise<UserTurn | null> {
    if (this.delivered) return null;
    this.delivered = true;
    const text = this.lines.map((l) => `[${l.lineId}] ${l.speaker}: ${l.text}`).join('\n');
    return { text, lineId: 'L1' };
  }

  async say(text: string): Promise<void> {
    this.said.push(text);
  }

  async show(item: StageItem): Promise<void> {
    this.shown.push(item);
  }

  private personLine(lineId: string | undefined): TranscriptLine | string {
    if (!lineId) return 'cite the transcript line (line_id) where the person said this';
    const line = this.lines.find((l) => l.lineId === lineId);
    if (!line) return `there is no line ${lineId}`;
    if (!line.isPerson) return `${lineId} was said by ${line.speaker}, not the person`;
    return line;
  }

  async choose(
    _q: string,
    options: DecisionOptionT[],
    evidence?: Evidence,
  ): Promise<Captured<{ optionId: string }>> {
    const line = this.personLine(evidence?.lineId);
    if (typeof line === 'string') return { ok: false, error: line };
    const option = options.find((o) => o.id === evidence?.optionId);
    if (!option)
      return {
        ok: false,
        error: `option_id must be one of ${options.map((o) => o.id).join(', ')}`,
      };
    return {
      ok: true,
      via: 'transcript',
      optionId: option.id,
      quote: `${line.lineId} ${line.speaker}: ${line.text}`,
    };
  }

  async confirm(_summary: string, evidence?: Evidence): Promise<Captured<{ confirmed: boolean }>> {
    const line = this.personLine(evidence?.lineId);
    if (typeof line === 'string') return { ok: false, error: line };
    if (!readsAsAgreement(line.text)) {
      return { ok: false, error: `${line.lineId} doesn't read as agreement: "${line.text}"` };
    }
    return {
      ok: true,
      via: 'transcript',
      confirmed: true,
      quote: `${line.lineId} ${line.speaker}: ${line.text}`,
    };
  }

  async rate(): Promise<null> {
    return null;
  }

  note(): void {}
}
