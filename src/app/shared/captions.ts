/**
 * The meeting's captions with the voice on (ADR-071): what's being said, as calm as subtitles.
 * Plain functions, tested on their own (test/captions.test.ts).
 *
 * - Claude's words arrive a sentence at a time, each when its sound starts (`spoken`), so the
 *   caption is in step with the voice.
 * - Your words show live while you talk (the shell's `you-partial`) and settle in place into the
 *   final line when the turn is taken (`you`): the same line, never a second copy.
 * - Two lines at most: the newest, and the one before it, fading. A move on stage clears them
 *   (the old words don't caption the new section).
 */

export interface CaptionLine {
  /** Stable while a line settles, so it doesn't re-enter. */
  id: number;
  who: 'host' | 'you';
  text: string;
  /** Your words still coming in (not the final transcript yet). */
  live: boolean;
  /** Claude's sentence the person cut into: it shows "you cut in" after it. */
  cutIn?: boolean;
}

export type CaptionEvent =
  | { type: 'spoken'; text: string }
  | { type: 'you-partial'; text: string }
  | { type: 'you'; text: string }
  /** Your speech came to nothing: its live words go. */
  | { type: 'dropped' }
  /** A move on stage, or the voice switched: start clean. */
  | { type: 'cut' }
  /** The person cut Claude off: its sentence on screen says so. */
  | { type: 'cut-in' };

/** How many lines are kept: the newest and the one fading above it. */
export const CAPTION_LINES = 2;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function captionStep(lines: CaptionLine[], e: CaptionEvent, nextId: number): CaptionLine[] {
  const keep = (l: CaptionLine[]) => (l.length > CAPTION_LINES ? l.slice(-CAPTION_LINES) : l);
  switch (e.type) {
    case 'cut':
      return lines.length ? [] : lines;
    case 'cut-in': {
      const i = lines.findLastIndex((l) => l.who === 'host');
      if (i < 0 || lines[i]!.cutIn) return lines;
      return lines.map((l, j) => (j === i ? { ...l, cutIn: true } : l));
    }
    case 'dropped':
      return lines.some((l) => l.live) ? lines.filter((l) => !l.live) : lines;
    case 'spoken': {
      const text = clean(e.text);
      if (!text) return lines;
      const last = lines.at(-1);
      // The same sentence again (a replay of the same event): nothing new to show.
      if (last?.who === 'host' && last.text === text) return lines;
      return keep([...lines, { id: nextId, who: 'host', text, live: false }]);
    }
    case 'you-partial': {
      const text = clean(e.text);
      if (!text) return lines;
      const i = lines.findIndex((l) => l.live);
      if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, text } : l));
      return keep([...lines, { id: nextId, who: 'you', text, live: true }]);
    }
    case 'you': {
      const text = clean(e.text);
      if (!text) return lines;
      // Your live words settle into the final line, in place.
      const i = lines.findIndex((l) => l.live);
      if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, text, live: false } : l));
      const last = lines.at(-1);
      // A typed message's echo, or the same turn told twice: already showing.
      if (last?.who === 'you' && last.text === text) return lines;
      return keep([...lines, { id: nextId, who: 'you', text, live: false }]);
    }
  }
}

/** Whether a line names its speaker: the first of a run by the same person. */
export function namesSpeaker(lines: CaptionLine[], i: number): boolean {
  return i === 0 || lines[i - 1]?.who !== lines[i]?.who;
}

/**
 * Longest caption line, in characters: two lines of the lane at its narrowest (the 1180-wide
 * window with the panel open). A longer sentence is shown in parts, in step with the voice, the
 * way subtitles do it, so its start isn't pushed out of the two-line box while it's still being
 * said (the owner, 2026-11-01: "1 text was cutoff but said fully").
 */
export const CAPTION_MAX = 100;

/**
 * A sentence as the caption parts it's shown in: at most `max` characters each, broken after a
 * comma, semicolon, colon or dash where one falls in the second half of a part, else between
 * words. Every word is kept, in order.
 */
export function captionChunks(text: string, max = CAPTION_MAX): string[] {
  const t = clean(text);
  if (t.length <= max) return t ? [t] : [];
  const out: string[] = [];
  let rest = t;
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    let cut = -1;
    // A clause break in the second half of the part reads best.
    for (const m of head.matchAll(/[,;:—–](?=\s)|\s[-–—](?=\s)/g)) {
      const end = (m.index ?? 0) + m[0].length;
      if (end >= max / 2 && end <= max) cut = end;
    }
    if (cut < 0) cut = head.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * When each part of a long sentence shows, in ms after its sound starts: in proportion to its
 * share of the words, over `ms` (how long the sentence plays), or at a speaking pace when the
 * voice doesn't say.
 */
export function chunkTimes(chunks: string[], ms?: number): number[] {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const span = ms && ms > 0 ? ms : total * 65;
  let at = 0;
  return chunks.map((c) => {
    const start = Math.round((at / Math.max(total, 1)) * span);
    at += c.length;
    return start;
  });
}
