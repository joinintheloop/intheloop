import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { isPlaceholder } from './placeholder.js';
import { kindOf, splitSlides, type WorkKind } from './render.js';

/** One thing Claude made, as the Work shelf and the stage list it. */
export interface WorkItem {
  /** The path under site/, e.g. "decks/pitch.slides.md". */
  path: string;
  kind: WorkKind;
  title: string;
  /** Slides in a deck, rows in a sheet. */
  count?: number;
  updatedAt: string;
}

const MAX_ENTRIES = 2000;
const HEAD_BYTES = 200_000;

/** The first part of a file, without reading all of a big one. */
function head(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

const SKIP = new Set(['node_modules', 'assets', 'css', 'js', 'fonts', 'img', 'images']);

/**
 * Everything in site/ a person would look at: pages, decks, documents, sheets, PDFs, and images
 * that aren't just part of a page (those live under assets/ or img/). Newest first. The new
 * project's placeholder page isn't listed, so a loop with nothing made lists nothing.
 */
export function listWork(siteDir: string, maxDepth = 3): WorkItem[] {
  if (!existsSync(siteDir)) return [];
  const items: WorkItem[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      // Bounded: a huge folder can't stall every project summary.
      if (++seen > MAX_ENTRIES) return;
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      let st: ReturnType<typeof lstatSync>;
      try {
        // lstat: never follow a symlink out of site/ (or trip over a broken one).
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth < maxDepth && !SKIP.has(name.toLowerCase())) walk(full, depth + 1);
        continue;
      }
      const kind = kindOf(name);
      if (!kind) continue;
      const path = relative(siteDir, full).split(sep).join('/');
      const about = describe(full, kind, name);
      // The template's placeholder page holds the site's place; it isn't work (placeholder.ts).
      if (!about) continue;
      items.push({ path, kind, updatedAt: st.mtime.toISOString(), ...about });
    }
  };
  walk(siteDir, 0);
  return items.sort((a, b) => {
    // The site's home page first, then newest.
    if (a.path === 'index.html') return -1;
    if (b.path === 'index.html') return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function describe(
  full: string,
  kind: WorkKind,
  name: string,
): { title: string; count?: number } | undefined {
  const plain = basename(name).replace(
    /\.(slides\.md|md|csv|html?|pdf|png|jpe?g|webp|gif|svg)$/i,
    '',
  );
  const pretty = plain.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  if (kind === 'image' || kind === 'pdf') return { title: pretty };
  const text = head(full);
  if (kind === 'page') {
    if (isPlaceholder(text)) return undefined;
    const t = /<title>([^<]{1,120})<\/title>/i.exec(text)?.[1]?.trim();
    return { title: t || (plain === 'index' ? 'Home page' : pretty) };
  }
  // A deck's `{@name}` markers (#38) aren't part of its title.
  const heading = /^#\s+(.+)$/m
    .exec(text)?.[1]
    ?.replace(/\s*\{@[a-z][a-z0-9-]{0,30}\}/g, '')
    .trim();
  if (kind === 'slides') return { title: heading || pretty, count: splitSlides(text).length };
  if (kind === 'sheet')
    return { title: pretty, count: Math.max(0, text.trim().split(/\r?\n/).length - 1) };
  return { title: heading || pretty };
}
