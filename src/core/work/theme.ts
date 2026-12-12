import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { PACKAGE_ROOT } from '../version.js';

/**
 * The look of the work Claude presents (ADR-063): four looks (`paper`, `bold`, `clean`, `night`),
 * each with its colours and display font taken from the loop when the loop says something about
 * them, and In the Loop's own palette (sage, paper, ink, a rare amber) and type (headings in
 * Figtree SemiBold, the wordmark's face; Fraunces for pull quotes in the paper and night looks,
 * ADR-077) when it doesn't.
 *
 * Where a loop's look comes from, first that says anything wins:
 *   1. the charter's "Look and feel" (`charter.md`): colours written as hex or plain colour words,
 *      a font it names, words like "dark" or "bold";
 *   2. "What this moodboard says" for the loop (`moodboard/summary.json`), then its parent's;
 *   3. the default.
 * A file can still pick its own look with `<!-- theme: night -->` on its first line.
 *
 * Every derived colour is checked against WCAG AA (4.5:1 for text) where it's used for text, and
 * moved darker or lighter until it passes; when that would change the colour too much, the text
 * falls back to ink and the colour is kept only as a fill.
 */

export const LOOKS = ['paper', 'bold', 'clean', 'night'] as const;
export type Look = (typeof LOOKS)[number];
export const isLook = (s: unknown): s is Look =>
  typeof s === 'string' && (LOOKS as readonly string[]).includes(s);

export interface Palette {
  /** The page or slide. */
  bg: string;
  /** Cards and panels on it (a document's page, a sheet's grid). */
  surface: string;
  ink: string;
  ink2: string;
  ink3: string;
  hair: string;
  /** The loop's colour, as a fill. */
  accent: string;
  /** The accent where it's text, on `bg` and on `surface` (AA). */
  accentInk: string;
  accentSoft: string;
  /** Text on a fill of `accent` (AA). */
  onAccent: string;
  /** The rare second colour: a dot, a rule, a highlight. Never text. */
  pop: string;
  popSoft: string;
  /** The colour field behind covers, section breaks and the close. */
  field: string;
  onField: string;
  /** A dot or rule on the field: the pop when it shows there, else the field's text colour. */
  popOnField: string;
  /** The room around a slide on the stage. */
  surround: string;
}

export interface FontChoice {
  /** The CSS font-family stack. */
  stack: string;
  /** A bundled font this stack needs embedded. */
  bundled?: 'Fraunces' | 'Figtree';
}

export interface Theme {
  look: Look;
  palette: Palette;
  display: FontChoice;
  text: FontChoice;
  /** Pull quotes and a cover's line: the reading voice (Fraunces in paper and night), else display. */
  quote: FontChoice;
  /** Where it came from, for the ADR's "why does it look like this" and for tests. */
  source: 'default' | 'charter' | 'moodboard' | 'file';
  /** Colours that were moved to pass contrast or set aside, in words. */
  notes: string[];
}

// ── colour ──────────────────────────────────────────────────────────────────────────────────

type RGB = [number, number, number];

const WORDS: Record<string, string> = {
  black: '#111111',
  white: '#ffffff',
  ivory: '#f8f4e8',
  cream: '#f3ead8',
  paper: '#f3f5f2',
  sand: '#d9c7a3',
  beige: '#e3d5b8',
  stone: '#b8b2a7',
  grey: '#8a8f8c',
  gray: '#8a8f8c',
  charcoal: '#2b2f2e',
  navy: '#1d2b4f',
  blue: '#2457c5',
  'sky blue': '#7fb8e6',
  teal: '#1f7a7a',
  green: '#2e7d4f',
  forest: '#24452f',
  'forest green': '#24452f',
  sage: '#8fae95',
  olive: '#6b6f2a',
  mint: '#bfe3cf',
  yellow: '#f2c230',
  mustard: '#d4a017',
  gold: '#c9a227',
  amber: '#e0a422',
  orange: '#e8742a',
  terracotta: '#c3623f',
  rust: '#a8481f',
  coral: '#ee6f5b',
  red: '#c8322d',
  burgundy: '#6e1f2e',
  maroon: '#6b1f24',
  pink: '#e98aa6',
  blush: '#efc6c1',
  plum: '#5e2d5a',
  purple: '#6a3fa0',
  lavender: '#b9a7d9',
  brown: '#6b4a32',
  chocolate: '#4a2f22',
};

/** `#abc`, `#aabbcc` or a plain colour word, as `#rrggbb`; undefined for anything else. */
export function parseColor(s: string): string | undefined {
  const t = s.trim().toLowerCase();
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(t)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    return `#${full}`;
  }
  // "warm terracotta", "deep navy blue": the longest colour word in it.
  const word = Object.keys(WORDS)
    .sort((a, b) => b.length - a.length)
    .find((w) => new RegExp(`\\b${w}\\b`).test(t));
  return word ? WORDS[word] : undefined;
}

const rgb = (hex: string): RGB => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const toHex = ([r, g, b]: RGB) =>
  `#${[r, g, b]
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** `t` of the way from `a` to `b`. */
export function mix(a: string, b: string, t: number): string {
  const [p, q] = [rgb(a), rgb(b)];
  return toHex(p.map((v, i) => v + (q[i]! - v) * t) as RGB);
}

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((v) => v / 255) as RGB;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
        ? ((b - r) / d + 2) * 60
        : ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

/** How colourful: 0 for greys, up to 1. */
const chroma = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
};

const hueGap = (a: string, b: string) => {
  const d = Math.abs(hsl(a)[0] - hsl(b)[0]);
  return Math.min(d, 360 - d);
};

/**
 * `color` made darker (on a light ground) or lighter (on a dark one) until it reads as text on
 * every ground at `ratio`. Undefined when that takes more than `maxShift` of lightness: by then
 * it's a different colour, and the caller falls back.
 */
export function readableOn(
  color: string,
  grounds: string[],
  ratio = 4.5,
  maxShift = 0.22,
): string | undefined {
  const ok = (c: string) => grounds.every((g) => contrast(c, g) >= ratio);
  if (ok(color)) return color;
  const dark = grounds.every((g) => luminance(g) < 0.18);
  const [h, s, l] = hsl(color);
  for (let d = 0.02; d <= maxShift + 1e-9; d += 0.02) {
    const c = fromHsl(h, s, Math.max(0, Math.min(1, dark ? l + d : l - d)));
    if (ok(c)) return c;
  }
  return undefined;
}

/** Black-ish or white-ish text on a fill, whichever reads (at least AA; the fill is darkened if neither does). */
function textOn(fill: string, light: string, dark: string): { fill: string; text: string } {
  const best = contrast(light, fill) >= contrast(dark, fill) ? light : dark;
  if (contrast(best, fill) >= 4.5) return { fill, text: best };
  const deeper = readableOn(fill, [light], 4.5, 0.5);
  return deeper ? { fill: deeper, text: light } : { fill, text: dark };
}

// ── the looks' own palettes (In the Loop's identity) ────────────────────────────────────────

const ID = {
  paper: '#f3f5f2',
  white: '#ffffff',
  ink: '#17201d',
  ink2: '#4a5752',
  ink3: '#5f6b66',
  hair: '#dfe4dd',
  pine: '#2f6f62',
  pineSoft: '#e3eee9',
  sage: '#67b8a4',
  amber: '#e0a422',
  amberSoft: '#fbefd2',
  night: '#141b19',
  night2: '#1f2926',
  nightInk: '#eef2ee',
  nightInk2: '#b3beb8',
  nightInk3: '#8d9a94',
};

function lightPalette(look: Look): Palette {
  return {
    bg: look === 'clean' ? ID.white : ID.paper,
    surface: ID.white,
    ink: ID.ink,
    ink2: ID.ink2,
    ink3: ID.ink3,
    hair: ID.hair,
    accent: ID.pine,
    accentInk: ID.pine,
    accentSoft: ID.pineSoft,
    onAccent: ID.white,
    pop: ID.amber,
    popSoft: ID.amberSoft,
    field: ID.pine,
    onField: ID.paper,
    popOnField: ID.amber,
    surround: '#1b2420',
  };
}

const nightPalette = (): Palette => ({
  bg: ID.night,
  surface: ID.night2,
  ink: ID.nightInk,
  ink2: ID.nightInk2,
  ink3: ID.nightInk3,
  hair: '#2d3935',
  accent: ID.sage,
  accentInk: ID.sage,
  accentSoft: '#1d3a33',
  onAccent: ID.night,
  pop: ID.amber,
  popSoft: '#3a2f14',
  field: '#1a2421',
  onField: ID.nightInk,
  popOnField: ID.amber,
  surround: '#0b0f0e',
});

export const defaultPalette = (look: Look): Palette =>
  look === 'night' ? nightPalette() : lightPalette(look);

/**
 * A palette from a loop's colours (the moodboard's palette or the charter's), for a look. The
 * most colourful one is the accent and the next one far enough round the wheel is the pop; a
 * near-white one is the paper (a near-black one, for night) and a near-black one the ink.
 * Anything used as text is checked for contrast and moved or set aside (`notes` says which).
 */
export function derivePalette(colors: string[], look: Look): { palette: Palette; notes: string[] } {
  const base = defaultPalette(look);
  const notes: string[] = [];
  const cs = [...new Set(colors.map(parseColor).filter((c): c is string => Boolean(c)))];
  if (!cs.length) return { palette: base, notes };
  const night = look === 'night';
  // The first clearly colourful one is the hero (people and summaries list it first), else the
  // most colourful at all.
  const byChroma = cs.filter((c) => chroma(c) >= 0.18).sort((a, b) => chroma(b) - chroma(a));
  const hero = cs.find((c) => chroma(c) >= 0.25);
  const vivid = hero ? [hero, ...byChroma.filter((c) => c !== hero)] : byChroma;
  const darkest = [...cs].sort((a, b) => luminance(a) - luminance(b))[0]!;
  const lightest = [...cs].sort((a, b) => luminance(b) - luminance(a))[0]!;

  // Grounds: a near-white (or, for night, near-black) from the board, else ours tinted to the accent.
  let accent = vivid[0] ?? (luminance(darkest) < 0.12 ? darkest : base.accent);
  const [ah, as] = hsl(accent);
  const tint = (l: number, s = 0.16) => fromHsl(ah, Math.min(as, s), l);
  let bg: string;
  let surface: string;
  if (night) {
    bg = luminance(darkest) <= 0.02 ? darkest : tint(0.075, 0.2);
    surface = mix(bg, '#ffffff', 0.06);
  } else {
    const paperish = luminance(lightest) >= 0.7 && chroma(lightest) <= 0.2;
    bg = paperish ? lightest : look === 'clean' ? '#ffffff' : tint(0.965, 0.22);
    surface = look === 'clean' || luminance(bg) > 0.95 ? '#ffffff' : mix(bg, '#ffffff', 0.7);
  }

  // Ink: a near-black from the board when it reads comfortably (7:1), else ours tinted.
  let ink: string;
  if (night) {
    ink = contrast(lightest, bg) >= 7 ? lightest : tint(0.94, 0.12);
    if (contrast(ink, bg) < 7) ink = base.ink;
  } else {
    ink = contrast(darkest, bg) >= 7 && chroma(darkest) <= 0.35 ? darkest : tint(0.11, 0.18);
    if (contrast(ink, bg) < 7) ink = base.ink;
  }
  const grounds = [bg, surface];
  const step = (t: number) => {
    let c = mix(ink, bg, t);
    for (let i = 0; i < 10 && grounds.some((g) => contrast(c, g) < 4.5); i++) c = mix(c, ink, 0.2);
    return c;
  };

  // The accent as text: moved until it reads, or ink when that would be a different colour.
  let accentInk = readableOn(accent, grounds);
  if (!accentInk) {
    notes.push(
      `${accent} is too light to read as text here, so text uses the ink and ${accent} stays as a colour`,
    );
    accentInk = ink;
  } else if (accentInk !== accent)
    notes.push(`${accent} was deepened to ${accentInk} where it is text`);
  if (night && luminance(accent) < 0.08) {
    // A dark accent disappears on night: use its readable form as the fill too.
    accent = accentInk;
  }
  const onA = textOn(accent, night ? bg : '#ffffff', night ? bg : ink);
  if (onA.fill !== accent) notes.push(`${accent} was deepened to ${onA.fill} behind text`);

  const pop =
    vivid.find((c) => c !== vivid[0] && hueGap(c, accent) >= 30) ?? (vivid[0] ? accent : base.pop);
  // The colour field: the accent, or for night a deep tint of it.
  const field = night ? tint(0.12, 0.3) : onA.fill;
  // Paper-coloured words on the field when they read, else whatever does.
  const onField = night
    ? ink
    : ([bg, '#ffffff', ink].find((c) => contrast(c, field) >= 4.5) ?? onA.text);

  return {
    palette: {
      bg,
      surface,
      ink,
      ink2: step(0.28),
      ink3: step(0.42),
      hair: mix(ink, bg, 0.86),
      accent: onA.fill,
      accentInk,
      accentSoft: mix(accent, bg, night ? 0.8 : 0.86),
      onAccent: onA.text,
      pop,
      popSoft: mix(pop, bg, night ? 0.8 : 0.82),
      field,
      onField,
      popOnField: contrast(pop, field) >= 2 ? pop : onField,
      surround: night ? mix(bg, '#000000', 0.5) : mix(ink, '#000000', 0.25),
    },
    notes,
  };
}

// ── type ────────────────────────────────────────────────────────────────────────────────────

const SERIF_FALLBACK = 'ui-serif,"New York",Georgia,serif';
const SANS_FALLBACK = 'system-ui,-apple-system,"Helvetica Neue",sans-serif';
export const FRAUNCES: FontChoice = { stack: `"Fraunces",${SERIF_FALLBACK}`, bundled: 'Fraunces' };
export const FIGTREE: FontChoice = { stack: `"Figtree",${SANS_FALLBACK}`, bundled: 'Figtree' };

/**
 * Display fonts a loop may name and get: the two bundled ones, and ones every Mac has (the app,
 * its offscreen renderer and the phone's stage pictures all run on the Mac), each with a
 * fallback. Nothing is fetched.
 */
const NAMED_FONTS: [RegExp, FontChoice][] = [
  [/\bfraunces\b/i, FRAUNCES],
  [/\bfigtree\b/i, FIGTREE],
  [/\b(didot|bodoni)\b/i, { stack: `Didot,"Bodoni 72",${SERIF_FALLBACK}` }],
  [/\bbaskerville\b/i, { stack: `Baskerville,"Libre Baskerville",${SERIF_FALLBACK}` }],
  [
    /\b(garamond|palatino)\b/i,
    { stack: `Palatino,"Palatino Linotype","Book Antiqua",${SERIF_FALLBACK}` },
  ],
  [/\bgeorgia\b/i, { stack: `Georgia,${SERIF_FALLBACK}` }],
  [/\bfutura\b/i, { stack: `Futura,"Century Gothic",${SANS_FALLBACK}` }],
  [/\bavenir\b/i, { stack: `"Avenir Next",Avenir,${SANS_FALLBACK}` }],
  [/\b(helvetica|swiss)\b/i, { stack: `"Helvetica Neue",Helvetica,Arial,sans-serif` }],
  [/\bgill sans\b/i, { stack: `"Gill Sans","Gill Sans MT",${SANS_FALLBACK}` }],
  [/\boptima\b/i, { stack: `Optima,Candara,${SANS_FALLBACK}` }],
  [/\b(sf pro|san francisco|system font)\b/i, { stack: SANS_FALLBACK }],
];

export function namedFont(text: string): FontChoice | undefined {
  return NAMED_FONTS.find(([re]) => re.test(text))?.[1];
}

/** Headings are Figtree in every look (ADR-077); paper and night keep Fraunces for quotes. */
const defaultQuote = (look: Look): FontChoice =>
  look === 'paper' || look === 'night' ? FRAUNCES : FIGTREE;

/** A serif display face, which takes the looks' lighter serif heading weights (`looks.ts`). */
export const isSerif = (f: FontChoice): boolean => f.stack.includes(SERIF_FALLBACK);

// ── which look ──────────────────────────────────────────────────────────────────────────────

const LOOK_WORDS: Record<Look, RegExp> = {
  night: /\b(dark|moody|night|noir|black background|after hours|cinematic|neon)\b/gi,
  bold: /\b(bold|vibrant|bright|colou?rful|playful|pop|saturated|loud|energetic|fun|graphic|poster)\b/gi,
  clean: /\b(minimal|minimalist|clean|modern|tech|swiss|crisp|sleek|startup|corporate|simple)\b/gi,
  paper:
    /\b(warm|editorial|classic|serif|magazine|elegant|literary|vintage|handmade|rustic|cozy|cosy|natural|earthy|calm)\b/gi,
};

/** The look a description asks for: an explicit `theme: night`, else the words with the most hits, else paper. */
export function lookFromWords(text: string): Look | undefined {
  const explicit = /\b(?:theme|look)\s*[:=]\s*(paper|bold|clean|night)\b/i.exec(text)?.[1];
  if (explicit) return explicit.toLowerCase() as Look;
  let best: Look | undefined;
  let most = 0;
  for (const look of LOOKS) {
    const n = text.match(LOOK_WORDS[look])?.length ?? 0;
    if (n > most) {
      most = n;
      best = look;
    }
  }
  return best;
}

// ── from the loop ───────────────────────────────────────────────────────────────────────────

/** What a loop says about its look: the inputs to `themeFor`, read from its files. */
export interface LoopLook {
  /** The charter's "Look and feel". */
  charter?: string;
  /** "What this moodboard says": the loop's own board first, then its parent's. */
  boards?: { palette?: string[]; style?: string; oneLine?: string; references?: string }[];
}

const HEXES = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;

/** The theme for a loop, from what it says about its look (see the top of this file). */
export function themeFor(loop: LoopLook = {}, override?: Look): Theme {
  const charter = loop.charter ?? '';
  const boards = loop.boards ?? [];
  // Nearest first: the charter, then the loop's own board, then its parent's. Each says what it
  // says on its own; a farther one only fills in what a nearer one left out (Codex review).
  const said = [
    charter,
    ...boards.map((b) => [b.style, b.oneLine, b.references].filter(Boolean).join('\n')),
  ];
  const look = override ?? said.map(lookFromWords).find(Boolean) ?? 'paper';
  // Colours: the charter's own (hex, or a colour word in a short phrase), else the nearest board's.
  const charterColors = [
    ...(charter.match(HEXES) ?? []),
    ...charter
      .split(/[,;\n]|\band\b/)
      .filter((p) => p.trim().split(/\s+/).length <= 3 && !p.includes('#'))
      .map((p) => parseColor(p))
      .filter((c): c is string => Boolean(c)),
  ];
  const board = boards.find((b) => (b.palette ?? []).some((p) => parseColor(p)));
  const colors = charterColors.length ? charterColors : (board?.palette ?? []);
  const { palette, notes } = derivePalette(colors, look);
  const named = said.map(namedFont).find(Boolean);
  const source: Theme['source'] = override
    ? 'file'
    : charterColors.length || (charter && namedFont(charter)) || (charter && lookFromWords(charter))
      ? 'charter'
      : board || said.slice(1).some((w) => lookFromWords(w) || namedFont(w))
        ? 'moodboard'
        : 'default';
  return {
    look,
    palette,
    display: named ?? FIGTREE,
    text: FIGTREE,
    quote: named ?? defaultQuote(look),
    source,
    notes,
  };
}

const readJson = (p: string): unknown => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return undefined;
  }
};

const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 600) : undefined);

function boardOf(dir: string): NonNullable<LoopLook['boards']>[number] | undefined {
  const s = readJson(join(dir, 'moodboard', 'summary.json')) as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') return undefined;
  const palette = Array.isArray(s.palette)
    ? s.palette.filter((p): p is string => typeof p === 'string').slice(0, 8)
    : [];
  return { palette, style: str(s.style), oneLine: str(s.oneLine), references: str(s.references) };
}

/** The charter's "Look and feel" part. */
function charterLook(dir: string): string | undefined {
  try {
    const text = readFileSync(join(dir, 'charter.md'), 'utf8');
    const m = /^##\s*Look and feel\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(text);
    const body = m?.[1]?.trim();
    return body && body !== '(not yet)' ? body.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

/** What a loop's folder says about its look: its charter, its moodboard, its parent's moodboard. */
export function readLoopLook(projectDir: string): LoopLook {
  const boards = [boardOf(projectDir)];
  const parent = (readJson(join(projectDir, 'project.json')) as { parent?: unknown } | undefined)
    ?.parent;
  if (typeof parent === 'string' && /^[a-z0-9][a-z0-9-]{0,60}$/i.test(parent))
    boards.push(boardOf(join(dirname(projectDir), parent)));
  const charter = charterLook(projectDir);
  return {
    ...(charter && { charter }),
    boards: boards.filter((b): b is NonNullable<typeof b> => Boolean(b)),
  };
}

/**
 * The loop a file of work belongs to: the folder holding the `site/` it's in, when that folder is
 * a loop (it has a plan or a project.json). Undefined for a revision exported to a temp folder;
 * those renders are told the loop (`renderWork`'s `projectDir`).
 */
export function projectOf(file: string): string | undefined {
  let dir = dirname(file);
  for (let i = 0; i < 8 && dir !== dirname(dir); i++, dir = dirname(dir)) {
    if (basename(dir) === 'site') {
      const project = dirname(dir);
      return existsSync(join(project, 'plan.md')) || existsSync(join(project, 'project.json'))
        ? project
        : undefined;
    }
  }
  return undefined;
}

/** `<!-- theme: night -->` at the top of a deck or document. */
export function fileLook(source: string): Look | undefined {
  const m = /^\s*<!--\s*theme\s*:\s*([a-z]+)\s*-->/i.exec(source)?.[1]?.toLowerCase();
  return isLook(m) ? m : undefined;
}

// ── to CSS ──────────────────────────────────────────────────────────────────────────────────

const FONT_FILES: Record<
  'Fraunces' | 'Figtree',
  { file: string; style: string; weight: string }[]
> = {
  Fraunces: [
    { file: 'Fraunces.woff2', style: 'normal', weight: '100 900' },
    { file: 'Fraunces-Italic.woff2', style: 'italic', weight: '100 900' },
  ],
  Figtree: [{ file: 'Figtree.woff2', style: 'normal', weight: '300 900' }],
};
const FONT_DIR = join(PACKAGE_ROOT, 'templates', 'work', 'fonts');
const fontCache = new Map<string, string>();

/** The bundled fonts as data URLs: no network at render time, and nothing for the site to serve. */
export function fontFace(name: 'Fraunces' | 'Figtree'): string {
  const hit = fontCache.get(name);
  if (hit !== undefined) return hit;
  const css = FONT_FILES[name]
    .map(({ file, style, weight }) => {
      if (!existsSync(join(FONT_DIR, file))) return '';
      const data = readFileSync(join(FONT_DIR, file)).toString('base64');
      return `@font-face{font-family:"${name}";src:url(data:font/woff2;base64,${data}) format("woff2");font-weight:${weight};font-style:${style};font-display:block}`;
    })
    .join('');
  fontCache.set(name, css);
  return css;
}

/** The theme's fonts and colour tokens, for the top of every rendered page. */
export function themeCss(t: Theme): string {
  const p = t.palette;
  const faces = [
    ...new Set([t.display.bundled, t.text.bundled, t.quote.bundled].filter(Boolean)),
  ] as ('Fraunces' | 'Figtree')[];
  return `${faces.map(fontFace).join('')}
:root{--bg:${p.bg};--surface:${p.surface};--ink:${p.ink};--ink-2:${p.ink2};--ink-3:${p.ink3};--hair:${p.hair};--accent:${p.accent};--accent-ink:${p.accentInk};--accent-soft:${p.accentSoft};--on-accent:${p.onAccent};--pop:${p.pop};--pop-soft:${p.popSoft};--field:${p.field};--on-field:${p.onField};--pop-on-field:${p.popOnField};--surround:${p.surround};
--display:${t.display.stack};--text:${t.text.stack};--quote:${t.quote.stack};--mono:ui-monospace,"SF Mono",Menlo,monospace;color-scheme:${t.look === 'night' ? 'dark' : 'light'}}`;
}

/**
 * A short fingerprint of what a loop says about its look, for caches of rendered pictures: a
 * changed charter or moodboard makes old pictures of the same revision stale (Codex review).
 */
export function themeKey(projectDir: string): string {
  let look: LoopLook = {};
  try {
    look = readLoopLook(projectDir);
  } catch {
    // Unreadable: the default look.
  }
  return createHash('sha256')
    .update(JSON.stringify(look))
    .update(process.env.INLOOP_WORK_LOOK ?? '')
    .digest('hex')
    .slice(0, 10);
}
