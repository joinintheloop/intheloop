/**
 * What the speech recognizer should listen for (B23): the loop's own words, handed to Apple's
 * recognizer as `contextualStrings` on the Mac and the iPhone. Without them it hears the nearest
 * common word: "ingredients" came out as "Radians" and "launch this publicly" as "watch this
 * publicly" in the Nov 10 meetings.
 *
 * Apple takes up to 100 strings and favours each a little; names and short phrases help most, a
 * long sentence not at all. So the list is, in order: names (pronunciation corrections, the
 * loop's own name), short phrases (plan and stage titles), then the content words of the
 * charter, plan and stage, the ones said most first. Everyday small words ("the", "want") are
 * left out: the recognizer already knows them, and they'd push the loop's words off the list.
 */

export const HEARS_MAX = 100;
const STRING_MAX = 60;
/** A title longer than this is a sentence, not a phrase: its words still count one by one. */
const PHRASE_WORDS = 5;
const WORD_MIN = 4;
/** At most this many pronunciation corrections (they're for every loop), so this loop's words fit. */
const SAYS_MAX = 40;
/** Short capitalised words that are just a sentence's first word, not a name. */
const SHORT_COMMON = new Set(
  'and but for the its our can let now yes not how who why may all any she his her you was are has had did get got see set say try use put one two new too off out own way also'.split(
    ' ',
  ),
);

/** Words too common to be worth a slot. */
const COMMON = new Set(
  `about above after again against all also always among another any are around back because
  been before being below between both but came can come could does doing done down during each
  even every first from further get gets getting give given goes going gone good got great had has
  have having her here hers herself him himself his how into its itself just keep know last less
  like little long look made make makes making many may maybe more most much must need next not
  now off once one only other our ours ourselves out over own part put really right said same say
  says see seem she should show since some something still such sure take than that the their
  theirs them themselves then there these they thing things think this those though through time
  too under until upon very want was way well were what when where which while who whom whose why
  will with within without would yes yet you your yours yourself yourselves new use used using
  lot lots let lets okay ok thanks thank today tomorrow week weeks day days year years`
    .split(/\s+/)
    .filter(Boolean),
);

export interface HearsSource {
  /** Names: words the person corrected the sound of, the loop's name. Kept whole and first. */
  names?: readonly (string | undefined)[];
  /** Titles: kept whole when short, after the names. */
  phrases?: readonly (string | undefined)[];
  /** Prose (charter, plan, stage text): only its content words count. */
  text?: readonly (string | undefined)[];
}

const tidy = (s: string): string =>
  s
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .trim();

/** A loop's folder name as said: "bake-sale" → "bake sale". */
export const spokenName = (name: string): string => tidy(name.replace(/[-_]+/g, ' '));

/** The words of a piece of text, as written, without punctuation or possessive endings. */
function words(text: string): string[] {
  return (text.match(/[\p{L}][\p{L}\p{N}'’-]*/gu) ?? [])
    .map((w) => w.replace(/['’]s$/i, '').replace(/[-'’]+$/, ''))
    .filter(Boolean);
}

/** A word worth a slot: a long uncommon one, or a short name or acronym ("Zoe", "SEO"). */
const isContent = (w: string): boolean => {
  if (/^\d/.test(w)) return false;
  if (w.length >= WORD_MIN) return !COMMON.has(w.toLowerCase());
  if (w.length < 2) return false;
  if (w === w.toUpperCase() && w !== w.toLowerCase()) return true;
  return w.length === 3 && /^\p{Lu}\p{Ll}+$/u.test(w) && !SHORT_COMMON.has(w.toLowerCase());
};

/** The list for the recognizer: at most 100, no repeats (any capitals), most useful first. */
export function hearsList(src: HearsSource): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const t = tidy(s);
    const key = t.toLowerCase();
    // Too long to be a name or phrase: its words count on their own instead of half of it.
    if (!t || t.length > STRING_MAX || seen.has(key) || out.length >= HEARS_MAX) return;
    seen.add(key);
    out.push(t);
  };
  for (const n of src.names ?? []) if (n) add(n);
  const counts = new Map<string, { word: string; n: number; at: number }>();
  let at = 0;
  const count = (w: string, weight: number) => {
    const key = w.toLowerCase();
    const c = counts.get(key);
    if (c) c.n += weight;
    // A capitalised spelling wins over a lower-case one: "Kroger", not "kroger".
    else counts.set(key, { word: w, n: weight, at: at++ });
    if (c && /^\p{Lu}/u.test(w) && !/^\p{Lu}/u.test(c.word)) c.word = w;
  };
  for (const p of src.phrases ?? []) {
    if (!p) continue;
    const ws = words(p);
    if (ws.length > 1 && ws.length <= PHRASE_WORDS && ws.some(isContent)) add(p);
    // A title's words weigh more than prose's: they're what's on screen while it's talked about.
    for (const w of ws) if (isContent(w)) count(w, 2);
  }
  for (const t of src.text ?? []) if (t) for (const w of words(t)) if (isContent(w)) count(w, 1);
  const ranked = [...counts.values()].sort((a, b) => b.n - a.n || a.at - b.at);
  for (const c of ranked) add(c.word);
  return out;
}

/** The strings worth reading off a stage item: its title, bullets, body, question, options. */
export function stageText(item: unknown): { titles: string[]; text: string[] } {
  const titles: string[] = [];
  const text: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string') {
        if (k === 'title' || k === 'label' || k === 'heading') titles.push(x);
        else if (['body', 'question', 'text', 'caption', 'summary', 'say'].includes(k))
          text.push(x);
      } else if (Array.isArray(x) && ['items', 'agenda', 'options'].includes(k)) {
        // An agenda's lines are short titles; anything else in them (an option's label) is walked.
        for (const b of x) if (typeof b === 'string') titles.push(b);
        walk(x, depth + 1);
      } else if (k === 'bullets' && Array.isArray(x)) {
        for (const b of x) if (typeof b === 'string') text.push(b);
      } else if (typeof x === 'object') walk(x, depth + 1);
    }
  };
  walk(item, 0);
  return { titles, text };
}

/** What a loop's meeting is about, as plain data (the service reads it from the project). */
export interface LoopWords {
  /** The loop's folder name, and its plan's title. */
  loop: string;
  planTitle?: string;
  planGoal?: string;
  /** The charter's parts (what it is, goals, audience…). */
  charter?: Readonly<Record<string, string | undefined>>;
  /** The plan's phases and their tasks. */
  phases?: readonly {
    title: string;
    notes?: readonly string[];
    tasks?: readonly { text: string }[];
  }[];
  /** This meeting's script, once made: each segment's title, words and what's on stage. */
  segments?: readonly {
    title: string;
    section?: string;
    say?: string;
    script?: string;
    stage?: unknown;
    beats?: readonly { say: string }[];
  }[];
  story?: string;
  /** The person's pronunciation corrections: their words are names worth hearing right. */
  says?: readonly { word: string }[];
}

export function loopHears(l: LoopWords): string[] {
  const phrases: (string | undefined)[] = [l.planTitle];
  const text: (string | undefined)[] = [l.planGoal, l.story];
  for (const v of Object.values(l.charter ?? {})) text.push(v);
  for (const p of l.phases ?? []) {
    phrases.push(p.title);
    text.push(...(p.notes ?? []));
    // A task's own words, without the {attrs} the file keeps after them.
    for (const t of p.tasks ?? []) phrases.push(t.text);
  }
  for (const s of l.segments ?? []) {
    phrases.push(s.title, s.section);
    text.push(s.say, s.script, ...(s.beats ?? []).map((b) => b.say));
    const st = stageText(s.stage);
    phrases.push(...st.titles);
    text.push(...st.text);
  }
  return hearsList({
    // The loop's name first: the corrections are the whole account's and could fill the list.
    names: [spokenName(l.loop), ...(l.says ?? []).slice(-SAYS_MAX).map((s) => s.word)],
    phrases,
    text,
  });
}
