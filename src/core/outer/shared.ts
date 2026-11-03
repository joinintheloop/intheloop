/**
 * The Outer Loop's words and shapes that the window, the phone and the core all use (ADR-069).
 * No Node imports here: the renderer imports this file.
 *
 * The Outer Loop is the one loop every account has around its loops: the person, and how they
 * use In the Loop. It's where the set-me-up interview, brain dumps across loops and Claude's
 * suggestions live. It isn't a project: it has no plan, no meetings and no builds.
 */

/** Where a sorted piece goes. */
export type OuterDest = 'about' | 'memory' | 'pin' | 'note' | 'loop';
export const OUTER_DESTS: readonly OuterDest[] = ['about', 'memory', 'pin', 'note', 'loop'];

/** What the review list calls each destination, as a group heading. */
export const DEST_LABEL: Record<OuterDest, string> = {
  about: 'About you',
  memory: 'For Claude to remember',
  pin: 'For a moodboard',
  note: 'For a loop',
  loop: 'New loops to start',
};

/** What Keep does, said before it's clicked (ui-principles 5). */
export const DEST_KEEP: Record<OuterDest, string> = {
  about: 'Adds this to About me.',
  memory: 'Claude remembers this in every loop.',
  pin: 'Pins this on the moodboard.',
  note: 'Tells Claude in this loop, like a note between meetings.',
  loop: 'Starts this loop. Its first meeting checks the details with you.',
};

export type OuterPinKind = 'note' | 'quote' | 'color' | 'link';

/** One proposal from a brain dump or the interview. Nothing is written until it's kept. */
export interface OuterProposal {
  id: string;
  dest: OuterDest;
  /** What would be written: the fact, the memory, the note, the pin's words, the loop's what. */
  text: string;
  /** Why Claude put it here, in plain words ("You said you…"). */
  why: string;
  /** memory: how you like to work, or what not to do. */
  memoryKind?: 'do' | 'dont';
  /** pin: the moodboard (a loop's folder name), or null for Everything you like. */
  board?: string | null;
  pinKind?: OuterPinKind;
  url?: string;
  color?: string;
  /** pin: a short caption; loop: its name as the person would say it. */
  title?: string;
  /** note: the loop it's for (folder name). */
  loop?: string;
  /** loop: a loop template id that fits, if one does. */
  template?: string;
  state: 'pending' | 'kept' | 'skipped';
  decidedAt?: string;
  /** What keeping it did, in words ("Pinned on Everything you like"), or the new loop's name. */
  result?: string;
  /** loop: the folder name of the loop it started. */
  started?: string;
}

/** A brain dump or an interview, with what Claude sorted it into. */
export interface OuterDumpView {
  id: string;
  kind: 'dump' | 'interview';
  from: 'mac' | 'phone';
  at: string;
  status: 'sorting' | 'sorted' | 'failed';
  error?: string;
  /** The start of what was said, for the list. */
  excerpt: string;
  items: OuterProposal[];
  /** Items still waiting for Keep or Skip. */
  pending: number;
}

/** The Outer Loop page, as the window and the phone get it. */
export interface OuterView {
  /** The quiet offers on empty states: shown until used or dismissed. */
  offers: { interview: boolean; dump: boolean };
  /** When the set-me-up interview was last done. */
  interviewed?: string;
  /** Newest first. */
  dumps: OuterDumpView[];
  /** Where Move can send things. */
  loops: { name: string; title: string }[];
  boards: { key: string | null; title: string }[];
}

/** What Keep, Skip and Move send. */
export type OuterDecision =
  | { action: 'keep'; text?: string }
  /** New words, not kept yet: to shorten one before moving it somewhere with a smaller limit. */
  | { action: 'edit'; text: string }
  | { action: 'skip' }
  | { action: 'undo-skip' }
  | { action: 'move'; to: OuterMoveTo };

export type OuterMoveTo =
  | { dest: 'about' }
  | { dest: 'memory'; memoryKind: 'do' | 'dont' }
  | { dest: 'pin'; board: string | null }
  | { dest: 'note'; loop: string }
  | { dest: 'loop' };

/** A brain dump's longest: about fifteen minutes of talking, and inside a Connect command. */
export const DUMP_MAX = 12_000;
/** One proposal's words at most (and an edit's). */
export const PROPOSAL_MAX = 600;

/**
 * The most words a proposal may carry where it goes, so what the review shows is exactly what's
 * kept: a memory holds 300 characters (brain.ts), a link's or color's words go in the pin's
 * "why" (500), and everything else fits `PROPOSAL_MAX`.
 */
export function destLimit(p: Pick<OuterProposal, 'dest' | 'pinKind'>): number {
  if (p.dest === 'memory') return 300;
  if (p.dest === 'pin' && (p.pinKind === 'link' || p.pinKind === 'color')) return 500;
  return PROPOSAL_MAX;
}

/** Why words can't go somewhere, in plain words, or undefined when they fit. */
export function tooLong(
  text: string,
  p: Pick<OuterProposal, 'dest' | 'pinKind'>,
): string | undefined {
  const max = destLimit(p);
  if (text.length <= max) return undefined;
  const what =
    p.dest === 'memory'
      ? 'Something for Claude to remember'
      : p.dest === 'pin'
        ? 'A note on this pin'
        : 'This';
  return `${what} can be up to ${max} characters; this is ${text.length}. Edit it shorter first.`;
}

// ── The set-me-up interview ──────────────────────────────────────────────────────────────────

export interface InterviewQuestion {
  id: string;
  /** Claude asks it. */
  ask: string;
  /** A line under it, with examples. */
  hint: string;
  /** Can be left blank. */
  optional?: boolean;
}

/**
 * A short interview, about five minutes. Fixed questions (no model call between them, so the
 * next one is instant); Claude reads all the answers at the end and proposes what to keep.
 */
export const INTERVIEW: readonly InterviewQuestion[] = [
  {
    id: 'work',
    ask: 'What do you do?',
    hint: 'Your work, your studies, a side project, whatever fills your days.',
  },
  {
    id: 'now',
    ask: 'What are you working on right now, or hoping to start?',
    hint: 'Big or small: a website, a trip, a business plan, learning to bake.',
  },
  {
    id: 'how',
    ask: 'How do you like to work with someone helping you?',
    hint: 'Big picture or every detail, rough drafts or polished, and anything that annoys you.',
  },
  {
    id: 'look',
    ask: 'What do you love the look of?',
    hint: 'Colors, brands, places, websites, a shop you like. Paste links if you have them.',
  },
  {
    id: 'else',
    ask: 'Anything else Claude should know about you?',
    hint: 'Who you work with, when you’re free, what you’re proud of. Or leave it blank.',
    optional: true,
  },
];

export interface InterviewAnswer {
  q: string;
  a: string;
}
