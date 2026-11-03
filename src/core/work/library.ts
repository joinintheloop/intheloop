import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listWork, type WorkItem } from './list.js';
import { renderedText } from './page-text.js';
import type { WorkKind } from './render.js';
import { isNewSince, queryWords, scoreMatch } from './search-words.js';

export { isNewSince, KIND_WORDS, queryWords, scoreMatch, snippetOf } from './search-words.js';

/**
 * The work library (ADR-084): everything Claude made, in one loop or across all of them, with
 * what's new since the last meeting, and a search over titles, kinds, loop names and the words
 * inside. Local only: the text comes from the files in each loop's site/, read once per version
 * into a small in-memory index, so nothing leaves the Mac and nothing is paid for.
 */

/** A piece of work in the library: the shelf's item, with its loop and why it matched. */
export interface LibraryItem extends WorkItem {
  /** The loop's folder name. */
  project: string;
  projectTitle: string;
  /** Made or changed since the loop's last meeting (or no meeting yet). */
  isNew: boolean;
  /** Words around the match, when the search found it inside the work. */
  snippet?: string;
}

export interface LibraryLoop {
  name: string;
  title: string;
  /** The project folder (site/ is inside). */
  dir: string;
  lastMeeting?: string;
}

export interface LibraryQuery {
  /** Words to look for; every one must match somewhere. Empty lists everything. */
  query?: string;
  /** One loop only. */
  project?: string;
  /** Only these kinds. */
  kinds?: WorkKind[];
  /** At most this many items (newest and best first). */
  limit?: number;
}

export interface LibraryResult {
  items: LibraryItem[];
  /** How many matched before the limit. */
  total: number;
}

const TEXT_BYTES = 60_000;
const TEXT_KEEP = 20_000;
const INDEX_MAX = 600;

/** Each file's text, by path and version: read once, kept while the app runs. */
const index = new Map<string, { mtimeMs: number; size: number; text: string }>();

/** The words a person reads in a piece of work, lower-cased for search. Cached per version. */
export function workText(file: string, kind: WorkKind): string {
  if (kind === 'image' || kind === 'pdf') return '';
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(file);
  } catch {
    return '';
  }
  const hit = index.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
  let raw = '';
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(TEXT_BYTES, st.size));
      const n = readSync(fd, buf, 0, buf.length, 0);
      raw = buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
  const text = plainText(raw, kind).slice(0, TEXT_KEEP);
  if (index.size >= INDEX_MAX) index.delete(index.keys().next().value as string);
  index.set(file, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

/** A file's readable words: a page's text, Markdown without its marks, a sheet's cells. */
export function plainText(raw: string, kind: WorkKind): string {
  let t: string;
  if (kind === 'page') t = renderedText(raw);
  else if (kind === 'sheet') t = raw.replace(/[",]+/g, ' ');
  else
    t = raw
      .replace(/\{@[a-z][a-z0-9-]{0,30}\}/g, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s*-{3,}\s*$/gm, ' ')
      .replace(/[#>*_`|]+/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

/** The library over these loops: newest first, or best match first when searching. */
export function workLibrary(loops: LibraryLoop[], q: LibraryQuery = {}): LibraryResult {
  const words = queryWords(q.query);
  const kinds = q.kinds?.length ? new Set(q.kinds) : undefined;
  const found: (LibraryItem & { score: number })[] = [];
  for (const loop of loops) {
    if (q.project && loop.name !== q.project) continue;
    const site = join(loop.dir, 'site');
    for (const w of listWork(site)) {
      if (kinds && !kinds.has(w.kind)) continue;
      const m = scoreMatch(words, {
        title: w.title,
        kind: w.kind,
        loop: loop.title,
        text: () => workText(join(site, w.path), w.kind),
      });
      if (!m.score) continue;
      found.push({
        ...w,
        project: loop.name,
        projectTitle: loop.title,
        isNew: isNewSince(w.updatedAt, loop.lastMeeting),
        ...(m.snippet && { snippet: m.snippet }),
        score: m.score,
      });
    }
  }
  found.sort(
    (a, b) =>
      (words.length ? b.score - a.score : 0) ||
      Number(b.isNew) - Number(a.isNew) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  const limit = Math.max(1, Math.min(q.limit ?? 200, 500));
  return {
    items: found.slice(0, limit).map(({ score: _, ...item }) => item),
    total: found.length,
  };
}
