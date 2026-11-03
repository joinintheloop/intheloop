import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ANCHOR_NAME } from '../meeting/stage.js';
import { kindOf } from './render.js';

/**
 * The parts of the built work the orb presenter can point at (#38, ADR-029). The builder names
 * them: `data-anchor="price"` on an element of a page, or `{@price}` at the end of a heading,
 * paragraph or bullet in a deck or document. The meeting planner gets this inventory and may only
 * point at names in it, on the page (or slide) its segment shows.
 *
 * Keys are pages as the stage names them: `index.html`, `menu.html`, and for decks one key per
 * slide, `pitch.slides.md#3`.
 */
export type AnchorInventory = Record<string, string[]>;

/** `{@name}` at the end of a line in Markdown. */
const MD_ANCHOR = /\{@([a-z][a-z0-9-]{0,30})\}/g;
const HTML_ANCHOR = /\bdata-anchor\s*=\s*["']([^"']+)["']/g;

const uniq = (names: string[]) => [...new Set(names.filter((n) => ANCHOR_NAME.test(n)))];

/** The anchors in one file of the work, by page key. */
export function anchorsIn(path: string, source: string): AnchorInventory {
  const kind = kindOf(path);
  const out: AnchorInventory = {};
  if (kind === 'page') {
    const names = uniq([...source.matchAll(HTML_ANCHOR)].map((m) => m[1]!.trim()));
    if (names.length) out[path] = names;
  } else if (kind === 'slides') {
    // The same split as the renderer: `---` lines, and notes (from `Note:`) are not on the slide.
    const slides = source
      .split(/^\s*---\s*$/m)
      .map((s) => s.trim())
      .filter(Boolean);
    slides.forEach((s, i) => {
      const cut = s.search(/^Note:/im);
      const body = cut < 0 ? s : s.slice(0, cut);
      const names = uniq([...body.matchAll(MD_ANCHOR)].map((m) => m[1]!));
      if (names.length) out[`${path}#${i + 1}`] = names;
    });
  } else if (kind === 'doc') {
    const names = uniq([...source.matchAll(MD_ANCHOR)].map((m) => m[1]!));
    if (names.length) out[path] = names;
  }
  return out;
}

/** Every anchor in `site/`, by page key. Unreadable files and hidden folders are skipped. */
export function anchorInventory(siteDir: string): AnchorInventory {
  const out: AnchorInventory = {};
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (st.size < 2_000_000 && ['page', 'slides', 'doc'].includes(kindOf(name) ?? '')) {
        const rel = relative(siteDir, full).split(sep).join('/');
        try {
          Object.assign(out, anchorsIn(rel, readFileSync(full, 'utf8')));
        } catch {
          // Unreadable: no anchors from it.
        }
      }
    }
  };
  walk(siteDir, 0);
  return out;
}

/**
 * The inventory key for what a `site` stage shows: its page (default `index.html`), and for a
 * deck its slide (default the first).
 */
export function pageKey(page?: string): string {
  const p = (page ?? '').replace(/^\/+/, '') || 'index.html';
  const [file, hash] = p.split('#') as [string, string | undefined];
  if (kindOf(file) === 'slides') return `${file}#${/^\d{1,3}$/.test(hash ?? '') ? hash : '1'}`;
  return file;
}
