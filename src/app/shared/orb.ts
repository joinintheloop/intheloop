/**
 * The orb presenter's state, as the window works it out (#38, ADR-029 as revised). Pure, so the
 * rules are tested: when the orb shows at all (else Claude's tile), what it's doing, and what it
 * points at. The stage overlay (renderer/src/orb) then measures and moves; on a live page the
 * page itself measures (preview/orb.ts).
 */
import type { BeatMove } from '../../core/meeting/stage.js';
import type { Presence, PresenterStyle } from './ipc.js';
import type { ListenBy } from './orb-listen.js';

/** Under this many pixels wide, the stage is too small for the orb: the tile. */
export const ORB_MIN_STAGE = 480;
/** The one-time "Claude presents on the stage now" note. */
export const ORB_HINT_KEY = 'inloop.hint.orb';

/** The sentence being said, if it belongs to a prepared beat. */
export interface OrbBeat {
  /** The plan segment it belongs to. */
  segment?: string;
  at?: string;
  move?: BeatMove;
  /** Changes with every sentence, so a line rides again. */
  key: string;
  /**
   * The beat itself (segment and id), the same for each of its sentences: what it points at
   * keeps this identity, so the orb holds still across a multi-sentence beat.
   */
  spot?: string;
  /** How long the sentence's audio plays, when the voice knows. */
  ms?: number;
}

/**
 * What's on stage, as the orb sees it: a live page the stage client runs in, a before/after
 * (screenshots), the overview of changes, the kickoff's charter, a text board the window draws
 * (agenda, text, a question), another board (a picture, a PDF), or nothing yet.
 */
export type OrbStageKind =
  | 'page'
  | 'before_after'
  | 'changes'
  | 'charter'
  | 'text'
  | 'board'
  | 'none';

export interface OrbInput {
  style: PresenterStyle;
  reducedMotion: boolean;
  stageWidth: number;
  stageKind: OrbStageKind;
  /** The charter's part being asked about (the charter stage item's `focus`). */
  focus?: string;
  /** A decision card is up over the stage. */
  asking: boolean;
  presence: Presence;
  /** Claude's voice is on (off: it writes, and moves land when the message posts). */
  voice: boolean;
  /** The person is talking (the mic hears them) or typing (see `orb-listen.ts`). */
  youTalking: boolean;
  /** How: it turns towards your tile for your voice, towards the type box for typing. */
  listenBy?: ListenBy;
  beat: OrbBeat | null;
  /** Claude's highlight (`show_on_stage` with a selector), drawn by the orb's loop. */
  highlight?: string;
  /** Bumped each time Claude starts speaking (a new beat, or after a pause): a hop. */
  hop?: number;
  /** Bumped when a decision is made: the little celebration. */
  celebrate?: number;
  /** Bumped when a change is put back (#29): a small rewind. */
  rewind?: number;
}

/** Something on a live page to point at, measured by the page. */
export interface OrbAim {
  /** Changes with each new thing to point at (or the same thing said again). */
  key: string;
  at?: string;
  selector?: string;
  move?: Exclude<BeatMove, 'blob'>;
}

/**
 * Something in the window's own stage to point at: a side of a before/after, the decision card,
 * a part of the kickoff's charter (`part:goals`), or a board's title (`board`). The overlay finds
 * it by `data-orb-anchor`.
 */
export type OrbLocal = 'before' | 'after' | 'decision' | 'board' | `part:${string}`;

/**
 * The charter's anchor for a part in focus (ADR-106): the role and the step share the role band;
 * anything else is its own part. Unknown or missing focus: the charter's title.
 */
export function charterLocal(focus: string | undefined): OrbLocal {
  if (!focus || !/^[a-z]{2,20}$/.test(focus)) return 'board';
  return `part:${focus === 'step' ? 'role' : focus}`;
}

export interface OrbScene {
  doing: 'speak' | 'think' | 'listen';
  /** The voice is playing now: the orb breathes a little faster. */
  voice: boolean;
  aim?: OrbAim;
  local?: OrbLocal;
  /** The sentence being said, so a line's dot rides it (over its real length when known). */
  say?: { key: string; ms?: number };
  hop?: number;
  celebrate?: number;
  rewind?: number;
  /** Listening: who it turns towards, your tile (voice) or the type box (typing). */
  listen?: ListenBy;
  /** Reduced motion: it fades between spots, with no travel, bounce or breath. */
  reduced: boolean;
}

export type OrbView =
  /** Claude in its tile, as ever (chosen, or the stage is too small). */
  | { show: 'tile' }
  /** The orb is on stage; Claude's tile isn't shown. */
  | { show: 'orb'; scene: OrbScene };

/**
 * Whether the stage client (and so the orb's measuring) runs in what's on stage: built pages and
 * the decks, documents and sheets the app renders. Images and PDFs are served as they are.
 */
export function hasStageClient(url: string | undefined): boolean {
  if (!url) return false;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  const file = path.split('/').pop() ?? '';
  return !file.includes('.') || /\.(html?|md|csv)$/i.test(file);
}

export function orbView(i: OrbInput): OrbView {
  if (i.style !== 'orb' || i.stageWidth < ORB_MIN_STAGE) return { show: 'tile' };
  const speaking = i.presence === 'speaking';
  // You talking or typing sends it aside; thinking is the dot going round; otherwise it holds
  // what it last pointed at (the floor being open isn't the same as you talking).
  const doing: OrbScene['doing'] = i.youTalking
    ? 'listen'
    : i.presence === 'thinking' && !(i.beat && !i.voice)
      ? 'think'
      : 'speak';
  const scene: OrbScene = { doing, voice: speaking && i.voice, reduced: i.reducedMotion };
  if (i.hop) scene.hop = i.hop;
  if (i.celebrate) scene.celebrate = i.celebrate;
  if (i.rewind) scene.rewind = i.rewind;
  if (doing === 'listen') {
    scene.listen = i.listenBy ?? 'voice';
    return { show: 'orb', scene };
  }
  const beat = i.beat;
  if (i.asking) {
    // A choice is up: the orb perches on its card, out of the way of the options.
    scene.local = 'decision';
  } else if (i.stageKind === 'page') {
    if (beat?.at) {
      scene.aim = {
        key: beat.spot ?? beat.key,
        at: beat.at,
        ...(beat.move && beat.move !== 'blob' && { move: beat.move }),
      };
    } else if (!beat && i.highlight) {
      scene.aim = { key: `highlight:${i.highlight}`, selector: i.highlight };
    }
  } else if (i.stageKind === 'charter') {
    // The kickoff (ADR-106): it sits beside the part being asked and lights it, and walks on
    // with the kickoff; with nothing asked, beside the charter's title.
    scene.local = charterLocal(i.focus);
  } else if (i.stageKind === 'text') {
    // A text board (the standard, how we'll work, the first plan): beside its title.
    scene.local = 'board';
  } else if (i.stageKind === 'before_after') {
    // A before/after: it points at the side being talked about, the new one unless a beat
    // names the old.
    scene.local = beat?.at === 'before' ? 'before' : 'after';
  }
  // In chat mode moves land when the message posts, with no ride.
  if (doing === 'speak' && beat && i.voice)
    scene.say = { key: beat.key, ...(beat.ms && { ms: beat.ms }) };
  return { show: 'orb', scene };
}

/** A stable key for a view, so the window only acts when something changed. */
export function orbKey(view: OrbView): string {
  return view.show === 'tile' ? 'tile' : `orb:${JSON.stringify(view.scene)}`;
}

/** What the page is told to measure (`inloop:orb`): an aim, or nothing. */
export function pageMessage(view: OrbView): { on: boolean; aim?: OrbAim } {
  if (view.show !== 'orb' || !view.scene.aim) return { on: false };
  return { on: true, aim: view.scene.aim };
}
