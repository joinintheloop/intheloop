import { join } from 'node:path';
import { BeatLedger, type BeatsHeard, beatSentences } from '../meeting/beats-heard.js';
import type { Captured, Channel, LiveFrame, UserTurn } from '../meeting/channels.js';
import { QUIET_SCREEN_TEXT, type ScreenWhy } from '../meeting/screens.js';
import { speechSentences } from '../meeting/speech-stream.js';
import type { Beat, DecisionOptionT } from '../meeting/stage.js';

/**
 * How fast a scripted person "hears" words, for the meeting's clock: no time passes in an eval
 * while words are said, so the presentation scorecard adds this much (ADR-043). Close to the
 * natural voices at their default speed.
 */
export const SIMULATED_WPM = 160;

const INTERRUPT = /^\/interrupt\s+(\S+)\s*\|\s*(.+)$/;
/** `/screen <file>:<why> [<file>:<why> …] | words`: frames of a live screen share (no words: a quiet update). */
const SCREEN = /^\/screen\s+(.+?)\s*\|\s*(.*)$/;
const WHYS = new Set<string>(['speech-start', 'turn-end', 'changed', 'asked']);

/**
 * A scripted person for live-meeting evals. Like a real person, they wait for live edits to land
 * before speaking again, answer choices and confirmations from their own lists, and leave when
 * their lines run out (a choice is an option id, or `#n` for the nth option shown). Anything they weren't scripted to say, they don't say: a host that books a
 * meeting nobody agreed to gets caught.
 *
 * With `orb`, the orb presenter is on (#38): the app says a prepared segment's beats, and this
 * person hears them. A turn written `/interrupt <beat id> | words` cuts the run of beats where
 * that beat starts, the way Stop or talking over Claude does in the app, and is their next turn,
 * carrying what they didn't hear (ADR-043).
 *
 * A turn written `/screen shot.jpg:speech-start other.jpg:turn-end | words` comes with frames of
 * a live share of their phone's screen (JPEGs in the case's folder, `dir`), as the app hands them
 * to the host; with no words it's a quiet update (the screen changed and they said nothing).
 */
export class ScriptedPerson implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly simulated = true;
  readonly said: string[] = [];
  private pending = 0;
  private waiters: (() => void)[] = [];
  private n = 0;
  private beatListeners: ((o: BeatsHeard) => void)[] = [];
  /** An interruption that fired: the next turn carries what was cut. */
  private cut: { heard?: string; unheard: string } | undefined;
  /** A `/screen` turn has started their live screen share. */
  private sharing = false;

  constructor(
    private turns: string[],
    private choices: string[] = [],
    private confirmations: boolean[] = [],
    private opts: { orb?: boolean; dir?: string } = {},
  ) {}

  get presentsBeats(): boolean {
    return Boolean(this.opts.orb) && !this.cut;
  }

  async nextTurn(): Promise<UserTurn | null> {
    while (this.pending > 0) await new Promise<void>((r) => this.waiters.push(r));
    const raw = this.turns.shift();
    if (raw === undefined) return null;
    const lineId = `L${++this.n}`;
    const i = raw.match(INTERRUPT);
    if (i) {
      // Said over the orb's words if a run reached that beat; otherwise just said.
      const cutOff = this.cut;
      this.cut = undefined;
      return { text: i[2]!, lineId, ...(cutOff && { cutOff }) };
    }
    const sc = raw.match(SCREEN);
    if (sc) {
      const screens = sc[1]!.split(/\s+/).map((spec, k): LiveFrame => {
        const [file, why] = spec.split(':');
        return {
          id: `scr_eval_${this.n}_${k + 1}`,
          path: join(this.opts.dir ?? '.', file!),
          ...(why && WHYS.has(why) && { why: why as ScreenWhy }),
        };
      });
      // The share starts with the first frames, as the app tells the host.
      const sharing = !this.sharing;
      this.sharing = true;
      return {
        text: sc[2]!.trim() || QUIET_SCREEN_TEXT,
        lineId,
        screens,
        ...(sharing && { sharing: true }),
      };
    }
    const p = raw.match(/^\/point\s+(.+?)\s*\|\s*(.+)$/);
    return p ? { text: p[2]!, lineId, target: p[1]! } : { text: raw, lineId };
  }

  async say(text: string): Promise<void> {
    // They stopped Claude: the rest of that reply isn't heard.
    if (!this.cut) this.said.push(text);
  }

  /** Hears a segment's beats at once, unless their next turn interrupts one of them. */
  async sayBeats(segment: string, beats: Beat[]): Promise<BeatsHeard> {
    const items = beatSentences(beats, speechSentences);
    const ledger = new BeatLedger(segment, items);
    const next = this.turns[0]?.match(INTERRUPT);
    const at =
      this.opts.orb && !this.cut && next && beats.some((b) => b.id === next[1]) ? next[1] : '';
    let last = '';
    for (const [i, s] of items.entries()) {
      const ms = (s.text.split(/\s+/).length / SIMULATED_WPM) * 60_000;
      ledger.start(i, ms);
      if (at && s.beat === at) {
        // Cut while this sentence played: it isn't heard, and neither is anything after it.
        ledger.end(i, false);
        break;
      }
      ledger.end(i, true);
      last = s.text;
    }
    const o = ledger.settle();
    if (at) this.cut = { ...(last && { heard: last }), unheard: o.unheard };
    this.said.push(o.heard);
    for (const l of this.beatListeners) l(o);
    return o;
  }

  onBeatsHeard(listener: (o: BeatsHeard) => void): void {
    this.beatListeners.push(listener);
  }

  async show(): Promise<void> {}

  async choose(_q: string, options: DecisionOptionT[]): Promise<Captured<{ optionId: string }>> {
    const c = this.choices.shift();
    // `#2` is the second option shown: a planner names its options, so a case can't know the ids.
    const nth = c?.match(/^#([1-5])$/);
    const o = nth
      ? options[Number(nth[1]) - 1]
      : options.find((x) => x.id.toLowerCase() === c?.toLowerCase());
    return o
      ? { ok: true, via: 'terminal', optionId: o.id }
      : c
        ? { ok: false, error: `the person said instead: "${c}"`, said: c }
        : { ok: false, error: 'the person did not choose' };
  }

  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    const c = this.confirmations.shift();
    return c === undefined
      ? { ok: false, error: 'the person gave no answer' }
      : { ok: true, via: 'terminal', confirmed: c };
  }

  async rate(): Promise<null> {
    return null;
  }

  note(t: string): void {
    if (t.startsWith('Builder started')) this.pending++;
    if (t.startsWith('[builder]')) {
      this.pending--;
      for (const w of this.waiters.splice(0)) w();
    }
  }
}
