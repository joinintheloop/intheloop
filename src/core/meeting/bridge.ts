/**
 * The bridge (ADR-078): while Claude writes its reply, the app says a few words so the person
 * knows they were heard ("One moment."), and once more if Claude is slow. Claude still gives
 * every answer: the bridge's words are fixed, chosen here, and say nothing about the work, so
 * they can't answer, agree, decide or contradict what Claude says next.
 *
 * Fixed phrases, not a model: Apple's on-device model took 0.6 to 0.8 s to its first words warm
 * (6.6 s cold) and, asked for a bare acknowledgement, answered the question instead ("Yes, I've
 * finished that."). See docs/brain/research/2026-11-01-fast-meeting-host.md.
 *
 * No Node imports: pure timing and choice, tested on its own.
 */

/** Said soon after the person's turn reaches Claude. */
export const BRIDGE_ACKS = [
  'One moment.',
  'Let me look.',
  'Give me a second.',
  'Let me check.',
  'Okay, one sec.',
  'Let me see.',
  'Bear with me a moment.',
  'Just a moment.',
  'Let me have a look.',
  'Okay, let me see.',
] as const;

/**
 * After a turn of a few words: shorter, so it doesn't outweigh what they said.
 *
 * Real words only, in every pool. "Mm.", "Mm-hm.", "Hmm." and "Uh-huh." aren't words to a
 * speech voice: it spells them or makes an odd noise (the owner, Nov 10: "the 'mm' or 'hmm' is
 * read weird"). `isSayable` and its test keep them out.
 */
export const BRIDGE_SHORT = ['Okay.', 'One sec.', 'One moment.', 'Just a sec.'] as const;

/** After an answer to a question (a kickoff): heard, nothing to wait for (ADR-105). */
export const BRIDGE_HEARD = ['Okay.', 'Thanks.', 'Noted.', 'Okay, thanks.'] as const;

/** Said once more if Claude still hasn't started after `stillMs`. */
export const BRIDGE_STILL = [
  'Still with you.',
  'Nearly there.',
  'One more moment.',
  'Still on it.',
  'Bear with me.',
] as const;

/**
 * Words a bridge phrase must never contain: anything that answers, agrees, refuses, decides,
 * reports work or names a thing. "Okay" acknowledges hearing; "yes", "sure" and "done" would
 * answer for Claude. "Right" and "got it" are out too: before a fragment ("To", "Point") the
 * judge heard them as agreement or understanding that Claude's reply then took back.
 */
const CLAIMS =
  /\b(yes|yeah|yep|no|nope|sure|right|got it|understood|agreed?|done|finished|built|made|fixed|changed|will|won't|can|can't|correct|wrong|good|great|perfect|exactly|absolutely|definitely|because)\b|\d/i;

/** Sounds people write but a speech voice can't say: "mm", "mm-hm", "hmm", "uh-huh", "um", "er". */
const NOISES = /\b(m+|h+m+|mm+-?h+m+|m-?hm+|uh+|uh-?huh|um+|er+|ah+|oh+)\b/i;

/** True when every word of a phrase is a real word the voice can pronounce. */
export function isSayable(phrase: string): boolean {
  return !NOISES.test(phrase);
}

/** True when a phrase only acknowledges: no answer, decision, claim or fact. */
export function claimsNothing(phrase: string): boolean {
  return !CLAIMS.test(phrase) && phrase.split(/\s+/).length <= 6 && !phrase.includes('?');
}

/**
 * A turn short enough that a short acknowledgement fits it better: "yes", "go on", "Yes,
 * tomorrow at 10am." (the judge found "Let me think about that." odd before a confirmation).
 */
export function isShortTurn(text: string): boolean {
  return text.trim().split(/\s+/).filter(Boolean).length <= 5;
}

/**
 * Picks a phrase not used in the last `avoid` picks of the same pool, so the bridge never says
 * the same thing twice running and rarely repeats within a meeting.
 */
export class PhrasePicker {
  private recent: string[] = [];
  constructor(
    private random: () => number = Math.random,
    private avoid = 4,
  ) {}
  pick(pool: readonly string[]): string {
    const fresh = pool.filter((p) => !this.recent.includes(p));
    const from = fresh.length ? fresh : pool;
    const choice = from[Math.floor(this.random() * from.length)] ?? pool[0]!;
    this.recent = [...this.recent, choice].slice(-Math.min(this.avoid, pool.length - 1));
    return choice;
  }
}

export interface BridgeTiming {
  /** From the turn reaching Claude to the acknowledgement, if Claude hasn't started. */
  ackMs: number;
  /** From the turn reaching Claude to the "still" line, if Claude still hasn't started. */
  stillMs: number;
}

export const BRIDGE_TIMING: BridgeTiming = { ackMs: 150, stillMs: 4500 };

type Timer = unknown;

/**
 * One bridge per meeting. `turn()` when the person's words go to Claude; `hostStarted()` as soon
 * as Claude says or shows anything of its reply (its first sentence, a card, prepared words);
 * `cancel()` on Stop, a move, or leaving. Every line goes through `say`, which the channel
 * puts in the same speech queue as Claude's, so a bridge line and Claude's first sentence never
 * overlap: Claude's waits for the few hundred milliseconds left of it.
 */
export class Bridge {
  private timers: Timer[] = [];
  private waiting = false;
  private picker: PhrasePicker;
  /** The next phrase of each kind, chosen ahead so its sound can be made before it's needed. */
  private next: { ack: string; short: string; heard: string; still: string };

  constructor(
    private say: (text: string, kind: 'ack' | 'still') => void,
    private opts: {
      timing?: BridgeTiming;
      random?: () => number;
      /** Called with each phrase chosen ahead, to make its sound early. */
      prepare?: (text: string) => void;
      setTimer?: (fn: () => void, ms: number) => Timer;
      clearTimer?: (t: Timer) => void;
    } = {},
  ) {
    this.picker = new PhrasePicker(opts.random);
    this.next = {
      ack: this.picker.pick(BRIDGE_ACKS),
      short: this.picker.pick(BRIDGE_SHORT),
      heard: this.picker.pick(BRIDGE_HEARD),
      still: this.picker.pick(BRIDGE_STILL),
    };
    this.prepareAhead();
  }

  /** Makes the sound of the next phrases now (again after a stop dropped what was made). */
  prepareAhead(): void {
    for (const p of Object.values(this.next)) this.opts.prepare?.(p);
  }

  /**
   * The person's turn just went to Claude. `answering`: they're answering a question, as in a
   * kickoff, where "Let me have a look." after "It's a website for my bakery" sounds like Claude
   * has something to look at; a short "Okay." fits (ADR-105).
   */
  turn(text: string, opts: { answering?: boolean } = {}): void {
    this.cancel();
    this.waiting = true;
    const t = this.opts.timing ?? BRIDGE_TIMING;
    const set = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const kind = opts.answering ? 'heard' : isShortTurn(text) ? 'short' : 'ack';
    const pools = { ack: BRIDGE_ACKS, short: BRIDGE_SHORT, heard: BRIDGE_HEARD } as const;
    this.timers.push(
      set(() => {
        if (!this.waiting) return;
        const words = this.next[kind];
        this.next[kind] = this.picker.pick(pools[kind]);
        this.say(words, 'ack');
        this.opts.prepare?.(this.next[kind]);
      }, t.ackMs),
      set(() => {
        if (!this.waiting) return;
        const words = this.next.still;
        this.next.still = this.picker.pick(BRIDGE_STILL);
        this.waiting = false;
        this.say(words, 'still');
        this.opts.prepare?.(this.next.still);
      }, t.stillMs),
    );
  }

  /** Claude said or showed something of its reply: the bridge has nothing more to say. */
  hostStarted(): void {
    this.cancel();
  }

  cancel(): void {
    this.waiting = false;
    const clear =
      this.opts.clearTimer ?? ((t: Timer) => clearTimeout(t as ReturnType<typeof setTimeout>));
    for (const t of this.timers) clear(t);
    this.timers = [];
  }

  /** Whether a bridge line may still be said for the turn in flight. */
  get pending(): boolean {
    return this.waiting;
  }
}
