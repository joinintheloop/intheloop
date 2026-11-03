import type { MoodPin } from './ipc.js';

/**
 * The filters at the top of a moodboard (ADR-056, filters): one chip per kind of thing pinned,
 * each with its count, single-select. Links are told apart by `linkKind`; a link whose kind
 * nobody could tell (a `page`, or an older pin without one) shows under **Sites**, so every pin
 * is under one chip besides All.
 */

export type MoodFilter =
  | 'all'
  | 'photos'
  | 'articles'
  | 'news'
  | 'videos'
  | 'products'
  | 'places'
  | 'sites'
  | 'notes'
  | 'colors'
  | 'files';

/** The chips, in the order they show. */
export const MOOD_FILTERS: { id: MoodFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'photos', label: 'Photos' },
  { id: 'articles', label: 'Articles' },
  { id: 'news', label: 'News' },
  { id: 'videos', label: 'Videos' },
  { id: 'products', label: 'Products' },
  { id: 'places', label: 'Places' },
  { id: 'sites', label: 'Sites' },
  { id: 'notes', label: 'Notes' },
  { id: 'colors', label: 'Colors' },
  { id: 'files', label: 'Files' },
];

const LINKS: Record<string, MoodFilter> = {
  article: 'articles',
  news: 'news',
  video: 'videos',
  product: 'products',
  place: 'places',
  page: 'sites',
};

/** The one chip (besides All) a pin is under. */
export function filterOf(p: Pick<MoodPin, 'kind' | 'linkKind'>): Exclude<MoodFilter, 'all'> {
  switch (p.kind) {
    case 'image':
      return 'photos';
    case 'link':
      return (LINKS[p.linkKind ?? 'page'] ?? 'sites') as Exclude<MoodFilter, 'all'>;
    case 'note':
    case 'quote':
      return 'notes';
    case 'color':
      return 'colors';
    default:
      return 'files';
  }
}

/** How many pins each chip holds; `all` is every pin. A chip with none isn't in the map. */
export function filterCounts(pins: Pick<MoodPin, 'kind' | 'linkKind'>[]): Map<MoodFilter, number> {
  const counts = new Map<MoodFilter, number>();
  if (pins.length) counts.set('all', pins.length);
  for (const p of pins) {
    const f = filterOf(p);
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return counts;
}

/**
 * The chips a board shows, with their counts: All and each kind that's there, never an empty
 * one. None at all while the board holds only one kind of thing (a chip row then says nothing).
 */
export function visibleFilters(
  pins: Pick<MoodPin, 'kind' | 'linkKind'>[],
): { id: MoodFilter; label: string; count: number }[] {
  const counts = filterCounts(pins);
  if (counts.size <= 2) return [];
  return MOOD_FILTERS.flatMap((f) =>
    counts.has(f.id) ? [{ ...f, count: counts.get(f.id) as number }] : [],
  );
}

/** Lower-case words a pin can be found by: its caption, why, words, address, file name, color. */
function haystack(p: MoodPin): string {
  let host = '';
  try {
    host = p.url ? new URL(p.url).host : '';
  } catch {
    // A pin's address is checked when it's pinned; an odd one just isn't searched by host.
  }
  return [p.title, p.why, p.text, p.url, host, p.name, p.color, p.source, p.inheritedFrom?.title]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

/** The pins under a chip that match what's typed in Find (every word, anywhere, any case). */
export function applyFilter<T extends MoodPin>(pins: T[], filter: MoodFilter, find = ''): T[] {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  return pins.filter(
    (p) =>
      (filter === 'all' || filterOf(p) === filter) &&
      (!words.length || words.every((w) => haystack(p).includes(w))),
  );
}

/** A remembered chip that this board no longer has (its last article taken down) is All. */
export function settleFilter(
  remembered: string | null | undefined,
  pins: Pick<MoodPin, 'kind' | 'linkKind'>[],
): MoodFilter {
  const ok = MOOD_FILTERS.some((f) => f.id === remembered);
  if (!ok || remembered === 'all') return 'all';
  return visibleFilters(pins).some((f) => f.id === remembered) ? (remembered as MoodFilter) : 'all';
}

/** Where a board's chip is remembered (the window's localStorage). */
export function filterStorageKey(boardKey: string | null): string {
  return `inloop.moodFilter.${boardKey ?? '@account'}`;
}

/** Find shows on a board this big, where scanning by eye stops being quick. */
export const FIND_FROM = 12;
