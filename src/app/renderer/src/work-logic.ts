import { isNewSince, queryWords, scoreMatch } from '../../../core/work/search-words';
import type { LibraryItem, ProjectSummary, WorkItem } from '../../shared/ipc';
import { ago } from './phone-logic';

/**
 * The Work view's and the library's words and filters (ADR-084), apart from the components so
 * they can be tested without a window. Searching here is instant over what's listed (titles,
 * kinds, loop names); the service adds matches inside the work.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "6 slides · 2 hours ago", "Document · yesterday". */
export function workMeta(i: WorkItem, now = Date.now()): string {
  const what =
    i.kind === 'slides' && i.count
      ? plural(i.count, 'slide')
      : i.kind === 'sheet' && i.count !== undefined
        ? plural(i.count, 'row')
        : KIND_NAME[i.kind];
  const when = ago(i.updatedAt, now);
  return when ? `${what} · ${when}` : what;
}

export const KIND_NAME: Record<WorkItem['kind'], string> = {
  page: 'Page',
  slides: 'Slide deck',
  doc: 'Document',
  sheet: 'Sheet',
  image: 'Image',
  pdf: 'PDF',
};

/** Made or changed since this loop's last meeting (no meeting yet: all of it). */
export const isNew = (i: WorkItem, p: Pick<ProjectSummary, 'lastMeeting'>) =>
  isNewSince(i.updatedAt, p.lastMeeting);

/** What's listed that matches the words, best first; everything, in order, with no words. */
export function filterWork<T extends WorkItem>(
  items: T[],
  query: string,
  loopOf: (i: T) => string = () => '',
): T[] {
  const words = queryWords(query);
  if (!words.length) return items;
  return items
    .map((i, n) => ({
      i,
      n,
      s: scoreMatch(words, { title: i.title, kind: i.kind, loop: loopOf(i), text: () => '' }).score,
    }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.n - b.n)
    .map((x) => x.i);
}

/**
 * The local matches, then what the service found inside the work (with its snippet), each piece
 * once. The service's answer is for `query`; an older answer is ignored by the caller.
 */
export function mergeHits<T extends WorkItem>(
  local: T[],
  found: LibraryItem[] | undefined,
  key: (i: { path: string; project?: string }) => string = (i) => i.path,
): (T | LibraryItem)[] {
  if (!found) return local;
  const byKey = new Map(found.map((f) => [key(f), f]));
  const out: (T | LibraryItem)[] = local.map((l) => byKey.get(key(l)) ?? l);
  const seen = new Set(out.map(key));
  for (const f of found) if (!seen.has(key(f))) out.push(f);
  return out;
}

/** "3 new since your last meeting", or nothing when nothing is new or there's been no meeting. */
export function newLine(items: WorkItem[], p: Pick<ProjectSummary, 'lastMeeting'>): string {
  if (!p.lastMeeting) return '';
  const n = items.filter((i) => isNew(i, p)).length;
  return n ? `${n} new since your last meeting` : '';
}

/** The empty Work view's words, from where the loop is. */
export function emptyWords(p: ProjectSummary): { line: string; when: string } {
  const busy = p.status === 'building' || p.status === 'planning';
  const line = busy
    ? 'Claude is working on it now. What it makes shows up here as soon as it’s ready.'
    : p.lastMeeting
      ? 'Claude makes things between meetings. What it builds next shows up here.'
      : 'Claude makes things between meetings. After your first meeting, what it builds shows up here.';
  return { line, when: p.nextMeeting ?? '' };
}
