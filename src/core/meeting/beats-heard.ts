/**
 * What the person actually heard of a prepared segment the orb presented (#38). The app says a
 * segment's beats a sentence at a time; Stop, an interruption, Next or Back can cut it anywhere.
 * The transcript and the host are told what was heard, not what was queued: a sentence counts as
 * heard only when its playback finished, one that was playing when it was cut is "cut", and the
 * ones never reached are "unsaid".
 */
import type { EventData } from '../trace/events.js';
import { type AnchorInventory, pageKey } from '../work/anchors.js';
import type { Beat, ScriptSegment } from './stage.js';

export type SentenceFate = 'queued' | 'playing' | 'heard' | 'cut' | 'unsaid';

export interface BeatSentence {
  /** The beat it belongs to. */
  beat: string;
  text: string;
  fate: SentenceFate;
  /** How long its audio plays, when the voice said. */
  ms?: number;
}

/** How a segment's beats went, once nothing more of them will be said. */
export interface BeatsHeard {
  segment: string;
  /** Sentences whose playback finished, in order. */
  heard: string;
  /** Sentences that were cut while playing or never started. */
  unheard: string;
  /** Every sentence was heard to the end. */
  complete: boolean;
  /** The beat being said when it was cut, if it was. */
  cutAt?: string;
  /** Beat ids heard to the end. */
  beats: string[];
  /** The person's turn this belongs after, when it came from their move (Next, Back, a slide). */
  afterLine?: string;
  /** Shown, not spoken (Claude's voice is off): it counts as read. */
  read?: boolean;
  /** How long the heard sentences played, when the voice gave every one's length. */
  ms?: number;
  /** Sentences heard to the end, of all the run's sentences. */
  heardSentences: number;
  totalSentences: number;
}

/**
 * The ledger for one run of beats. The channel calls `start(i)` when sentence i's sound starts,
 * `end(i, finished)` when its playback returns, and `settle()` when the queue is past the run (or
 * it was dropped), which marks everything not heard.
 */
export class BeatLedger {
  readonly sentences: BeatSentence[];
  private done = false;

  constructor(
    readonly segment: string,
    items: { beat: string; text: string }[],
    readonly afterLine?: string,
  ) {
    this.sentences = items.map((s) => ({ ...s, fate: 'queued' as SentenceFate }));
  }

  /** `ms`: how long its audio plays, when the voice knows. */
  start(i: number, ms?: number): void {
    const s = this.sentences[i];
    if (s && s.fate === 'queued') {
      s.fate = 'playing';
      if (ms !== undefined) s.ms = ms;
    }
  }

  /** `finished`: playback returned without being stopped. */
  end(i: number, finished: boolean): void {
    const s = this.sentences[i];
    if (!s) return;
    if (s.fate === 'playing') s.fate = finished ? 'heard' : 'cut';
    else if (s.fate === 'queued') s.fate = 'unsaid';
  }

  /** Nothing more of this run will play: what wasn't heard is cut (if playing) or unsaid. */
  settle(): BeatsHeard {
    if (!this.done) {
      this.done = true;
      for (const s of this.sentences) {
        if (s.fate === 'playing') s.fate = 'cut';
        else if (s.fate === 'queued') s.fate = 'unsaid';
      }
    }
    return this.outcome();
  }

  /** So far: what has been heard, and what hasn't (yet). */
  outcome(): BeatsHeard {
    const heard = this.sentences.filter((s) => s.fate === 'heard');
    const rest = this.sentences.filter((s) => s.fate !== 'heard');
    const cut = this.sentences.find((s) => s.fate === 'cut' || s.fate === 'playing');
    const beatIds = [...new Set(this.sentences.map((s) => s.beat))];
    const timed = heard.length > 0 && heard.every((s) => s.ms !== undefined);
    return {
      segment: this.segment,
      heard: heard.map((s) => s.text).join(' '),
      unheard: rest.map((s) => s.text).join(' '),
      complete: rest.length === 0,
      ...(cut && { cutAt: cut.beat }),
      // A beat is heard when every one of its sentences was.
      beats: beatIds.filter((id) =>
        this.sentences.every((s) => s.beat !== id || s.fate === 'heard'),
      ),
      ...(this.afterLine && { afterLine: this.afterLine }),
      ...(timed && { ms: heard.reduce((n, s) => n + (s.ms ?? 0), 0) }),
      heardSentences: heard.length,
      totalSentences: this.sentences.length,
    };
  }
}

/** The beats as the sentences they're said in, each with its beat id. */
export function beatSentences(
  beats: Beat[],
  split: (text: string) => string[],
): { beat: string; text: string }[] {
  return beats.flatMap((b) => split(b.say).map((text) => ({ beat: b.id, text })));
}

/**
 * The transcript's line for a run: what was heard, and a mark where it was cut. Nothing heard
 * (cut before the first sentence finished) is no line at all, unless a sentence was cut mid-way.
 */
export function heardLine(o: BeatsHeard): string {
  if (o.read || o.complete) return o.heard;
  if (!o.heard && !o.cutAt) return '';
  return `${o.heard ? `${o.heard} ` : ''}[cut off]`;
}

/**
 * The host's lines said while prepared words it started are still playing (the opening, a segment
 * it showed). Those words go in the transcript only once they're over, so the host's next lines
 * wait behind them and the transcript keeps the order the person heard (Codex review).
 */
export class HostLinesBehindBeats {
  private runs = 0;
  private held: string[] = [];
  constructor(private write: (text: string) => void) {}
  /** A run of prepared words started. */
  start(): void {
    this.runs++;
  }
  /** A run is over (heard, cut or failed): once none are left, the held lines go in. */
  end(): void {
    if (this.runs > 0 && --this.runs === 0) this.flush();
  }
  /** A host line: in now, or after the words still playing. */
  line(text: string): void {
    if (this.runs > 0) this.held.push(text);
    else this.write(text);
  }
  /** Everything held goes in (the meeting is over). */
  flush(): void {
    for (const t of this.held.splice(0)) this.write(t);
  }
}

/**
 * The trace's record of a run of beats (ADR-043): each of the segment's beats, whether it was
 * heard to the end, what it pointed at, and whether that anchor was on the segment's page in
 * `inventory` (the work as it is now). A segment not in the plan records the beats heard.
 */
export function beatsHeardEvent(
  o: BeatsHeard,
  seg: Pick<ScriptSegment, 'stage' | 'beats'> | undefined,
  inventory: AnchorInventory,
  simulated?: boolean,
): EventData<'beats.heard'> {
  const page = seg?.stage.kind === 'site' ? pageKey(seg.stage.page) : undefined;
  const heard = new Set(o.beats);
  const queued: { id: string; at?: string | undefined }[] =
    seg?.beats ?? o.beats.map((id) => ({ id }));
  return {
    segment: o.segment,
    ...(page && { page }),
    beats: queued.map((b) => ({
      id: b.id,
      ...(b.at && { at: b.at }),
      heard: heard.has(b.id),
      ...(b.at && page && { found: Boolean(inventory[page]?.includes(b.at)) }),
    })),
    sentences: o.totalSentences,
    heard_sentences: o.heardSentences,
    words_heard: o.heard.split(/\s+/).filter(Boolean).length,
    complete: o.complete,
    ...(o.cutAt && { cut_at: o.cutAt }),
    ...(o.read && { read: true }),
    ...(o.afterLine && { after_line: o.afterLine }),
    ...(o.ms !== undefined && { ms: o.ms }),
    ...(simulated && { simulated: true }),
  };
}
