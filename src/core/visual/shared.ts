/**
 * A loop's picture (ADR-080), the shapes the window, the phone and core share. Plain data with no
 * Node imports: the window imports it too.
 *
 * Each loop has a small square picture in place of the letter it used to have: drawn by Claude
 * for that loop (its subject in the In the Loop look), or the person's own emoji or photo. Until
 * there is one, the loop shows its colour with an Open O pattern made from its name, so two
 * loops never look alike and nothing waits on Claude.
 */

/** What the picture is. `pattern`: nothing drawn yet, the colour and pattern stand in. */
export type VisualKind = 'drawn' | 'emoji' | 'photo' | 'pattern';

/** A loop's picture as Home and the phone get it, in each `ProjectSummary`. */
export interface LoopVisual {
  /** Changes whenever the picture does; pictures are cached by it. */
  version: string;
  /** The loop's colour: the picture's field, or the pattern's. `#rrggbb`. */
  color: string;
  kind: VisualKind;
  /** Who made the one shown: Claude, or the person (an emoji, a photo, a pick of colour). */
  source: 'claude' | 'you';
  /** Kept as it is: Claude doesn't change it as the work grows (the person still can). */
  locked: boolean;
  /** Claude is drawing new ones now. */
  drawing?: boolean;
  /** For the window: the picture, an SVG or JPEG data URL. Absent for `pattern`. */
  src?: string;
  /** For the phone: the picture as a small square JPEG data URL (160 px). */
  jpeg?: string;
  /** Claude's one line on the idea ("A loaf whose score is the Open O"). */
  idea?: string;
  /** The person's emoji, so a phone can draw it without a picture. */
  emoji?: string;
}

/** One of Claude's ideas, to pick from. */
export interface VisualVariant {
  id: string;
  idea: string;
  src: string;
  jpeg?: string;
  chosen: boolean;
}

/** The picture sheet: the picture now, Claude's other ideas, and the colours to pick from. */
export interface VisualView {
  project: string;
  current: LoopVisual;
  variants: VisualVariant[];
  colors: { id: string; name: string; hex: string }[];
  /** The picture's own colour is one of `colors`, or Claude's: `''`. */
  colorId: string;
  /** Why the last drawing didn't work, if it didn't. */
  problem?: string;
  /** A change the person asked for that waits for Claude ("more blue"). */
  asked?: string;
}

/** A change to the picture, from the sheet (Mac or phone) or a meeting. */
export type VisualChange =
  | { op: 'pick'; id: string }
  | { op: 'color'; color: string }
  | { op: 'emoji'; emoji: string }
  | { op: 'photo'; image: string }
  | { op: 'lock'; locked: boolean }
  | { op: 'redo'; note?: string }
  | { op: 'claude' };

/**
 * The loop colours: deep enough for white on top, distinct from each other, and the same six the
 * person's own look uses (appearance.ts), so the app has one set. Pine first: the app's own.
 */
export const VISUAL_COLORS = [
  { id: 'pine', name: 'Pine', hex: '#2f6f62' },
  { id: 'sky', name: 'Sky', hex: '#3f6fa8' },
  { id: 'iris', name: 'Iris', hex: '#5f50a8' },
  { id: 'rose', name: 'Rose', hex: '#a84d6a' },
  { id: 'clay', name: 'Clay', hex: '#b0603a' },
  { id: 'slate', name: 'Slate', hex: '#4f5d68' },
] as const;

/** The same hash the window's tiles always used, so a loop keeps its colour. */
export function nameHash(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return h;
}

/**
 * The stand-in until there's a picture: the loop's colour, and the Open O (a ring with a break and
 * the amber dot in it) large in one corner, its break turned towards the middle, with a fainter
 * ring inside. Corner, turn and size come from the name, so loops differ. The phone draws the same
 * from the same numbers (LoopVisualTile.swift).
 */
export function patternFor(name: string): {
  color: string;
  /** The break's angle, degrees clockwise from 12 o'clock. */
  turn: number;
  /** The ring's centre and radius, in a 64 square. */
  cx: number;
  cy: number;
  r: number;
} {
  const h = nameHash(name);
  const color = VISUAL_COLORS[h % VISUAL_COLORS.length]!.hex;
  const corner = (h >>> 7) % 4;
  const cx = corner % 2 ? 46 : 18;
  const cy = corner > 1 ? 46 : 18;
  // Towards the middle from each corner: top left 135°, top right 225°, bottom left 45°, bottom right 315°.
  const base = [135, 225, 45, 315][corner]!;
  const turn = (base + (((h >>> 3) % 5) - 2) * 15 + 360) % 360;
  const r = 24 + ((h >>> 9) % 3) * 3;
  return { color, turn, cx, cy, r };
}

/** A point on a circle, `deg` clockwise from 12 o'clock. */
function on(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** The pattern as an SVG (the window draws it as is; core rasterises it for shots). */
export function patternSvg(name: string): string {
  const p = patternFor(name);
  const gap = 40;
  const f = (n: number) => n.toFixed(2);
  const [x0, y0] = on(p.cx, p.cy, p.r, p.turn + gap / 2);
  const [x1, y1] = on(p.cx, p.cy, p.r, p.turn - gap / 2);
  const [dx, dy] = on(p.cx, p.cy, p.r, p.turn);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.14"/><stop offset="1" stop-color="#000000" stop-opacity="0.14"/></linearGradient></defs>`,
    `<rect width="64" height="64" fill="${p.color}"/><rect width="64" height="64" fill="url(#g)"/>`,
    `<circle cx="${p.cx}" cy="${p.cy}" r="${f(p.r * 0.58)}" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="3"/>`,
    `<path d="M ${f(x0)} ${f(y0)} A ${p.r} ${p.r} 0 1 1 ${f(x1)} ${f(y1)}" fill="none" stroke="#ffffff" stroke-opacity="0.4" stroke-width="5.5" stroke-linecap="round"/>`,
    `<circle cx="${f(dx)}" cy="${f(dy)}" r="4.4" fill="#f2b33d"/>`,
    `</svg>`,
  ].join('');
}

/** A colour from the sheet: one of the six by id, or a `#rrggbb`. */
export function colorHex(c: string): string | undefined {
  const named = VISUAL_COLORS.find((x) => x.id === c)?.hex;
  if (named) return named;
  return /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : undefined;
}

/** Relative luminance of `#rrggbb` (WCAG). */
export function luminance(hex: string): number {
  const v = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
}

/** One emoji (or a short cluster, a flag or a family), nothing else. */
export function oneEmoji(s: string): string | undefined {
  const t = s.trim();
  if (!t || t.length > 16) return undefined;
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)];
  if (parts.length !== 1) return undefined;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(t) ? t : undefined;
}
