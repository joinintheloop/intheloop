import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { writeAtomic } from '../moodboard/store.js';
import type { ProjectStore } from '../project/store.js';
import {
  colorHex,
  contrast,
  type LoopVisual,
  patternFor,
  VISUAL_COLORS,
  type VisualView,
} from './shared.js';
import { sanitizeSvg, svgInner } from './svg.js';

/**
 * Where a loop's picture lives (ADR-080): `<project>/.inloop/visual/`, beside the project's
 * other app-owned state (gitignored, never the builder's to write).
 *
 *   visual.json      what's shown and why (VisualState below)
 *   variant-<id>.svg Claude's ideas, sanitised, drawn without a background
 *   current.svg      the picture shown, on its field, with the person's colour
 *   current.jpg      the same, 160 px, for the phone (made by the keeper's rasteriser)
 *   variant-<id>.jpg each idea, 160 px, for the phone's picker
 *   photo.jpg        the person's own photo, square
 */

export const VISUAL_DIR = join('.inloop', 'visual');
/** The phone's pictures: square, this many pixels a side (about 53 pt at 3×). */
export const VISUAL_PX = 160;

export const VisualState = z.object({
  v: z.literal(1),
  kind: z.enum(['drawn', 'emoji', 'photo']),
  source: z.enum(['claude', 'you']),
  locked: z.boolean(),
  rev: z.number().int().nonnegative(),
  updatedAt: z.string().max(40),
  /** Claude's latest ideas; files `variant-<id>.svg`. */
  variants: z
    .array(z.object({ id: z.string().regex(/^[a-d]$/), idea: z.string().max(200) }))
    .max(4),
  chosen: z.string().max(4).optional(),
  palette: z
    .object({ field: z.string().max(7), ink: z.string().max(7), accent: z.string().max(7) })
    .optional(),
  /** The person's colour for the field, over Claude's. */
  color: z.string().max(7).optional(),
  emoji: z.string().max(16).optional(),
  /** When Claude last drew, and from what (a fingerprint of the loop's words and logo). */
  drawnAt: z.string().max(40).optional(),
  basis: z.string().max(80).optional(),
  /** Drawn before the loop had a goal or charter: the first real one redraws it. */
  thin: z.boolean().optional(),
  /** A change the person asked for, waiting for Claude. */
  asked: z
    .object({
      note: z.string().max(300),
      from: z.enum(['meeting', 'mac', 'phone']),
      at: z.string().max(40),
    })
    .optional(),
  /** Claude is drawing (since when); a stale one (over ten minutes) is ignored. */
  drawing: z.string().max(40).optional(),
  /** Why the last drawing failed. */
  problem: z.object({ text: z.string().max(300), at: z.string().max(40) }).optional(),
});
export type VisualState = z.infer<typeof VisualState>;

export const dirOf = (store: ProjectStore) => join(store.dir, VISUAL_DIR);

export function readState(store: ProjectStore): VisualState | undefined {
  try {
    const r = VisualState.safeParse(
      JSON.parse(readFileSync(join(dirOf(store), 'visual.json'), 'utf8')),
    );
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

export function writeState(store: ProjectStore, s: VisualState): void {
  writeAtomic(join(dirOf(store), 'visual.json'), `${JSON.stringify(s, null, 2)}\n`);
}

/** A file in the folder, or undefined. */
export function readFileIn(store: ProjectStore, name: string): Buffer | undefined {
  const p = join(dirOf(store), name);
  try {
    return existsSync(p) ? readFileSync(p) : undefined;
  } catch {
    return undefined;
  }
}

/** The empty state the first change builds on. */
export function freshState(now: Date): VisualState {
  return {
    v: 1,
    kind: 'drawn',
    source: 'claude',
    locked: false,
    rev: 0,
    updatedAt: now.toISOString(),
    variants: [],
  };
}

const DRAWING_STALE_MS = 10 * 60_000;
export const isDrawing = (s: VisualState | undefined, now = new Date()) =>
  !!s?.drawing && now.getTime() - Date.parse(s.drawing) < DRAWING_STALE_MS;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The field colour shown: the person's, else Claude's, else the pattern's. */
export function fieldOf(s: VisualState | undefined, name: string): string {
  return s?.color ?? s?.palette?.field ?? patternFor(name).color;
}

/**
 * The picture shown, as one SVG on its field: Claude's chosen idea (in the person's colour, when
 * they picked one, with the ink flipped to white or near-black if it would no longer read), or
 * the emoji on its colour. Undefined for a photo or when there's nothing yet.
 */
export function composeSvg(store: ProjectStore, s: VisualState, name: string): string | undefined {
  const field = fieldOf(s, name);
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${field}"/>`;
  if (s.kind === 'emoji' && s.emoji)
    return `${open}<text x="32" y="34" text-anchor="middle" dominant-baseline="central" font-size="38" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">${esc(s.emoji)}</text></svg>`;
  if (s.kind !== 'drawn' || !s.chosen) return undefined;
  const raw = readFileIn(store, `variant-${s.chosen}.svg`)?.toString('utf8');
  // Read back through the sanitiser: the file is ours, but the folder is the person's.
  const clean = raw ? sanitizeSvg(raw) : undefined;
  if (!clean?.ok) return undefined;
  let inner = svgInner(clean.svg);
  const p = s.palette;
  if (p && s.color && s.color !== p.field) {
    inner = inner.replaceAll(`"${p.field}"`, `"${s.color}"`);
    if (contrast(s.color, p.ink) < 3) {
      const ink =
        contrast(s.color, '#ffffff') >= contrast(s.color, '#1d2422') ? '#ffffff' : '#1d2422';
      inner = inner.replaceAll(`"${p.ink}"`, `"${ink}"`);
    }
  }
  return `${open}${inner}</svg>`;
}

export const svgDataUrl = (svg: string) =>
  `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
export const jpegDataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;

/** The version caches key on: the state's revision and what's drawn. */
function versionOf(s: VisualState | undefined, svg: string | undefined, name: string): string {
  if (!s) return `p-${createHash('sha1').update(name).digest('hex').slice(0, 8)}`;
  const h = createHash('sha1')
    .update(`${s.rev}|${s.kind}|${s.chosen ?? ''}|${s.color ?? ''}|${s.emoji ?? ''}|${svg ?? ''}`)
    .digest('hex');
  return `${s.rev}-${h.slice(0, 10)}`;
}

/** The phone's pictures are small; one that isn't is left out (the phone shows the pattern). */
const MAX_JPEG = 24_000;

/** A loop's picture as Home and the phone get it. Reads a few small files; no Claude. */
export function loopVisual(store: ProjectStore, name: string, now = new Date()): LoopVisual {
  const s = readState(store);
  const drawing = isDrawing(s, now);
  const field = fieldOf(s, name);
  const svg = s ? composeSvg(store, s, name) : undefined;
  const photo = s?.kind === 'photo' ? readFileIn(store, 'photo.jpg') : undefined;
  const shown = !!svg || !!photo;
  const jpeg = shown ? readFileIn(store, 'current.jpg') : undefined;
  const chosen = s?.variants.find((v) => v.id === s.chosen);
  return {
    version: versionOf(shown ? s : undefined, svg, name),
    color: field,
    kind: !s || !shown ? 'pattern' : s.kind,
    source: s?.source ?? 'claude',
    locked: s?.locked ?? false,
    ...(drawing && { drawing: true }),
    ...(svg && { src: svgDataUrl(svg) }),
    ...(photo && { src: jpegDataUrl(photo) }),
    ...(jpeg && jpeg.length * 1.34 < MAX_JPEG && { jpeg: jpegDataUrl(jpeg) }),
    ...(s?.kind === 'drawn' && chosen && { idea: chosen.idea }),
    ...(s?.kind === 'emoji' && s.emoji && { emoji: s.emoji }),
  };
}

/** The picture sheet's view. */
export function visualView(store: ProjectStore, name: string, now = new Date()): VisualView {
  const s = readState(store);
  const current = loopVisual(store, name, now);
  const field = fieldOf(s, name);
  const variants = (s?.variants ?? []).flatMap((v) => {
    const raw = readFileIn(store, `variant-${v.id}.svg`)?.toString('utf8');
    const clean = raw ? sanitizeSvg(raw) : undefined;
    if (!clean?.ok) return [];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${s?.palette?.field ?? field}"/>${svgInner(clean.svg)}</svg>`;
    const jpeg = readFileIn(store, `variant-${v.id}.jpg`);
    return [
      {
        id: v.id,
        idea: v.idea,
        src: svgDataUrl(svg),
        ...(jpeg && jpeg.length * 1.34 < MAX_JPEG && { jpeg: jpegDataUrl(jpeg) }),
        chosen: s?.kind === 'drawn' && s.chosen === v.id,
      },
    ];
  });
  const colorId = VISUAL_COLORS.find((c) => c.hex === s?.color)?.id ?? '';
  return {
    project: name,
    current,
    variants,
    colors: VISUAL_COLORS.map((c) => ({ ...c })),
    colorId,
    ...(s?.problem && { problem: s.problem.text }),
    ...(s?.asked && { asked: s.asked.note }),
  };
}

// ── when Claude draws ───────────────────────────────────────────────────────────────────────

/** The newest logo-like SVGs in the work: `site/brand/*.svg`, or files named logo or mark. */
export function findLogos(store: ProjectStore, max = 2): string[] {
  const site = join(store.dir, 'site');
  const found: { path: string; at: number }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(dir, n);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (
        /\.svg$/i.test(n) &&
        st.size < 40_000 &&
        (/(^|[-_.])(logo|mark|icon|symbol)([-_.]|$)/i.test(n) ||
          relative(site, p).split('/')[0] === 'brand')
      )
        found.push({ path: p, at: st.mtimeMs });
    }
  };
  walk(site, 0);
  return found
    .sort((a, b) => b.at - a.at)
    .slice(0, max)
    .map((f) => f.path);
}

/** What the picture is drawn from, as a fingerprint: words, the charter's look, any logo. */
export function basisOf(store: ProjectStore): { basis: string; thin: boolean } {
  const plan = store.readPlan();
  const goal = /^_.*_$/.test(plan.goal.trim()) ? '' : plan.goal.trim();
  const charter = store.charter();
  const h = createHash('sha1');
  h.update(`${plan.title}\n${goal}\n${charter.what ?? ''}\n${charter.look ?? ''}\n`);
  for (const f of findLogos(store)) {
    try {
      h.update(readFileSync(f));
    } catch {}
  }
  return { basis: h.digest('hex').slice(0, 20), thin: !goal && !charter.what };
}

/** An automatic redraw, at most this often (a request from the person is never held). */
export const REDRAW_EVERY_MS = 12 * 3600_000;
/** After a failed drawing, wait this long before trying again on its own. */
export const RETRY_AFTER_MS = 6 * 3600_000;

/**
 * Whether Claude should draw now: there's nothing yet; the person asked; or, for a picture that
 * Claude chose and nobody kept, the loop has moved on (its words, its charter or a new logo) and
 * the last drawing was from before it had a goal, or is over twelve hours old.
 */
export function drawDue(
  s: VisualState | undefined,
  basis: { basis: string; thin: boolean },
  now = new Date(),
): 'first' | 'asked' | 'moved-on' | undefined {
  if (isDrawing(s, now)) return undefined;
  if (s?.asked) return 'asked';
  if (s?.problem && now.getTime() - Date.parse(s.problem.at) < RETRY_AFTER_MS) return undefined;
  if (!s || (s.kind === 'drawn' && !s.variants.length)) return 'first';
  if (s.locked || s.source === 'you' || s.kind !== 'drawn') return undefined;
  if (s.basis === basis.basis) return undefined;
  const age = now.getTime() - Date.parse(s.drawnAt ?? s.updatedAt);
  if ((s.thin && !basis.thin) || age > REDRAW_EVERY_MS) return 'moved-on';
  return undefined;
}

/** Removes the folder's pictures that no longer belong (old ideas, a photo given up). */
export function tidy(store: ProjectStore, s: VisualState): void {
  const keep = new Set(['visual.json', 'current.svg', 'current.jpg']);
  for (const v of s.variants) {
    keep.add(`variant-${v.id}.svg`);
    keep.add(`variant-${v.id}.jpg`);
  }
  if (s.kind === 'photo') keep.add('photo.jpg');
  let names: string[] = [];
  try {
    names = readdirSync(dirOf(store));
  } catch {
    return;
  }
  for (const n of names)
    if (!keep.has(n) && !n.endsWith('.tmp')) rmSync(join(dirOf(store), n), { force: true });
}

export { colorHex };
