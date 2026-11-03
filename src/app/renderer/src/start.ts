/**
 * The logic behind starting something new (ADR-034): a name from what the person wrote, the
 * meeting rhythm they can see and change, and what gets sent when they start. No React here, so
 * it's tested on its own.
 */

/**
 * A project's folder name: lowercase words joined by dashes. Accents fold to their letter
 * ("Café" → "cafe"); a name with no Latin letters at all ("パン屋") gives "", and `uniqueSlug`
 * falls back to a plain folder name, so the name the person sees is never refused (Codex 38).
 */
export const slug = (t: string): string =>
  t
    .trim()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[æ]/g, 'ae')
    .replace(/[ø]/g, 'o')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63)
    .replace(/-$/, '');

/** How a description tends to open, which says nothing about the project. */
const LEAD =
  /^(?:(?:i|we)(?:'d| would)? (?:want|like|need|have|hope|plan)(?: to)?|i'm (?:trying|hoping|planning) to|(?:can you |could you |please )?help (?:me|us)(?: to)?|let's|lets|let us|my goal is to|i'm|im|we're)\s+/i;
/** Verbs that only say "make a thing". "Learn" and "write" carry meaning, so they stay. */
const VERB = /^(?:build|make|create|plan|start|launch|design|organi[sz]e|set up|put together)\s+/i;
const ARTICLE = /^(?:a|an|the|some)\s+/i;
/** Words a name shouldn't end on. */
const TRAILING = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'my',
  'of',
  'on',
  'or',
  'our',
  'the',
  'to',
  'with',
]);

/**
 * A short name from what the person wrote: the first clause, without "I want to build a", at
 * most five words. "A website for my bakery, Crumb & Co" → "Website for my bakery".
 */
export function suggestName(description: string): string {
  let t = description.trim().split(/[.,;:!?\n()–—]|\s-\s/)[0] ?? '';
  t = t.replace(/\s+/g, ' ').trim();
  for (const re of [LEAD, VERB, ARTICLE]) t = t.replace(re, '');
  const words = t.split(' ').filter(Boolean).slice(0, 4);
  while (words.length > 1 && TRAILING.has(words.at(-1)!.toLowerCase())) words.pop();
  const name = words.join(' ').slice(0, 40).trim();
  return name ? name[0]!.toUpperCase() + name.slice(1) : '';
}

/** The folder name for a name with nothing to spell it in Latin letters. */
const FALLBACK_SLUG = 'project';
/** Folder names a project can't take (the person's own brain lives beside the projects). */
const RESERVED = ['brain', 'moodboard'];

/**
 * `name` as a folder name no other project has: "bakery-site", then "bakery-site-2". A name
 * that has no Latin letters gets "project" (then "project-2"); only an empty name gets "".
 */
export function uniqueSlug(name: string, taken: readonly string[]): string {
  if (!name.trim()) return '';
  const base = slug(name) || FALLBACK_SLUG;
  const used = [...taken, ...RESERVED];
  if (!used.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 60).replace(/-$/, '')}-${n}`;
    if (!used.includes(candidate)) return candidate;
  }
}

export const LENGTHS = [10, 15, 20, 25, 30, 45, 60] as const;
export const FREQUENCIES = [
  'every day',
  'every 2 days',
  'twice a week',
  'weekly',
  'every 2 weeks',
] as const;

/** The choices for a select, with `current` added in its place when a loop asks for another. */
export function withCurrent<T extends string | number>(options: readonly T[], current: T): T[] {
  if (options.includes(current)) return [...options];
  return typeof current === 'number'
    ? [...options, current].sort((a, b) => Number(a) - Number(b))
    : [...options, current];
}

export interface StartState {
  description: string;
  /** The name as shown; filled from the description until the person edits it. */
  name: string;
  /** The loop picked from the suggestions, if any. */
  loop?: string;
  parent?: string;
  lengthMinutes: number;
  frequency: string;
  /** Which of the rhythm controls the person changed themselves. */
  touched: { length: boolean; frequency: boolean };
}

/**
 * What `createProject` gets: a folder name, the name as the person wrote it (any language; the
 * folder name is only storage), and only what the person actually chose.
 */
export function startRequest(
  s: StartState,
  taken: readonly string[],
  loopLabel?: string,
): {
  name: string;
  opts: {
    title?: string;
    loop?: string;
    parent?: string;
    description?: string;
    lengthMinutes?: number;
    frequency?: string;
  };
} | null {
  const description = s.description.trim();
  const title = (s.name.trim() || suggestName(description) || loopLabel || '').slice(0, 80);
  const name = uniqueSlug(title, taken);
  if (!name || (!description && !s.loop)) return null;
  return {
    name,
    opts: {
      title,
      ...(s.loop && { loop: s.loop }),
      ...(s.parent && { parent: s.parent }),
      ...(description && { description }),
      // Untouched controls send nothing, so a preference they set elsewhere still wins.
      ...(s.touched.length && { lengthMinutes: s.lengthMinutes }),
      ...(s.touched.frequency && { frequency: s.frequency }),
    },
  };
}
