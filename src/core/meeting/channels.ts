import { readFileSync } from 'node:fs';
import { readsAsAgreement } from './agreement.js';
import type { Anchor } from './anchor.js';
import type { DecisionOptionT, StageItem } from './stage.js';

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
}

/**
 * `quote` is set for transcripts: the cited line, kept with the record. Transcript decisions are
 * the host model's reading of what was said, so they stay auditable rather than being treated as
 * captured input (Codex review).
 */
export type Captured<T> =
  | ({ ok: true; via: 'terminal' | 'click' | 'voice' | 'transcript'; quote?: string } & T)
  | { ok: false; error: string };

export interface Evidence {
  /** Transcript mode: the line where the person made the choice or gave the OK. */
  lineId?: string;
  /** Transcript mode: the option the host read from that line. */
  optionId?: string;
}

export interface Channel {
  readonly kind: 'transcript' | 'terminal' | 'voice' | 'email';
  readonly mode: 'live' | 'async';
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
  /** The host began a new response (to a new message), which may span several tool calls. */
  hostResponse?(): void;
  /** `segment`: the meeting-plan segment this is, when the host showed one. */
  show(item: StageItem, segment?: string): Promise<void>;
  choose(
    question: string,
    options: DecisionOptionT[],
    evidence?: Evidence,
  ): Promise<Captured<{ optionId: string }>>;
  confirm(summary: string, evidence?: Evidence): Promise<Captured<{ confirmed: boolean }>>;
  rate(): Promise<{ score: number; note: string } | null>;
  /** App notices for the person: builder finished, the cost meter, etc. */
  note(text: string): void;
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
