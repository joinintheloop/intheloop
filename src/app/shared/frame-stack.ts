/**
 * The stage's frames (#38 polish): a page change shouldn't flash. A new page loads in a fresh
 * iframe, which is blank until the page paints, so the frame on screen now stays on top of it
 * until the new one has painted, and then fades out. This is the bookkeeping, pure so it's
 * tested; `renderer/src/WorkFrames.tsx` draws it.
 *
 * Frames are only ever appended and dropped from the front, never reordered: moving an iframe in
 * the DOM reloads it.
 */

export interface StageFrame {
  /** The page and its reload count: a new key is a new iframe. */
  key: string;
  url: string;
  /** Painted: what covers it is fading out (or gone). */
  shown: boolean;
}

export interface FrameStack {
  frames: StageFrame[];
}

export type FrameEvent =
  /** A page (or a reload of it) is wanted on stage. */
  | { type: 'open'; key: string; url: string }
  /** That frame has painted (or waited long enough): what covers it fades out. */
  | { type: 'painted'; key: string }
  /** Its fade is over: whatever it covers goes. */
  | { type: 'settled'; key: string };

export const FRAMES_EMPTY: FrameStack = { frames: [] };

/** How long the old page takes to fade off the new one (ms). */
export const FRAME_FADE_MS = 180;
/** After load, how long a page that never says it painted (an image, a PDF) is given. */
export const PAINT_FALLBACK_MS = 400;
/** A page that hasn't painted by then is shown anyway, so a slow page never hides the stage. */
export const FRAME_WAIT_MS = 2500;

export function frameStack(s: FrameStack, e: FrameEvent): FrameStack {
  const i = s.frames.findIndex((f) => f.key === e.key);
  if (e.type === 'open') {
    if (s.frames.at(-1)?.key === e.key) return s;
    // Keep only what's on screen now (the newest shown frame), to cover the wait; a frame that
    // never got to show is dropped.
    const onScreen = s.frames.filter((f) => f.shown).at(-1);
    return {
      frames: [...(onScreen ? [onScreen] : []), { key: e.key, url: e.url, shown: false }],
    };
  }
  if (i < 0) return s;
  if (e.type === 'painted') {
    if (s.frames[i]!.shown) return s;
    return { frames: s.frames.map((f, k) => (k === i ? { ...f, shown: true } : f)) };
  }
  // Settled: it covers everything before it.
  if (i === 0 || !s.frames[i]!.shown) return s;
  return { frames: s.frames.slice(i) };
}

/** The frame being opened or on screen: the one the app talks to. */
export const topFrame = (s: FrameStack): StageFrame | undefined => s.frames.at(-1);

/**
 * One opening of a page: a page shown again (A, then B, then A) is a new frame with its own
 * paint, never mistaken for the earlier one's (Codex review).
 */
export const frameInstance = (page: string, n: number) => `${page}~${n}`;
/** The page an opening is of. */
export const framePage = (instance: string) => instance.slice(0, instance.lastIndexOf('~'));
