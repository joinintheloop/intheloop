/**
 * How the kickoff's charter lays out on stage (ADR-106): a document being written with you, not
 * a form. Pure, so the rules are tested (test/charter-stage.test.ts):
 * - a part that's written, or the one being asked about now, is on the page;
 * - every other empty part waits in one quiet "still to talk about" list, in charter order;
 * - the part being asked is never compact, so its question and the orb's seat have room.
 */

/** The charter's big parts, on the left, in order. */
const MAIN = ['what', 'goals', 'done'] as const;
/** The small details, under them, two to a row. */
const DETAILS = ['audience', 'constraints', 'dates', 'budget', 'assets'] as const;

export interface CharterStagePart {
  field: string;
  heading: string;
  hint: string;
  text: string;
}

export interface CharterStageLayout {
  /** The big parts on the page, in order. */
  main: string[];
  /** The details on the page; the one in focus takes the whole row. */
  details: string[];
  /** The look is on the page (written, or being asked). */
  look: boolean;
  /** The moodboard zone shows: only while the look is being asked. */
  drop: boolean;
  /** Empty parts not asked yet, in charter order: one quiet list. */
  later: string[];
  /** How many of the parts are written. */
  written: number;
  total: number;
}

export function charterStage(
  parts: CharterStagePart[],
  focus: string | undefined,
): CharterStageLayout {
  const by = new Map(parts.map((p) => [p.field, p]));
  const on = (f: string) => Boolean(by.get(f)?.text.trim()) || focus === f;
  const known = new Set<string>([...MAIN, ...DETAILS, 'look']);
  const main = MAIN.filter((f) => by.has(f) && on(f));
  const details: string[] = DETAILS.filter((f) => by.has(f) && on(f));
  // A part the app doesn't place yet (a newer charter) still shows, after the details.
  for (const p of parts) if (!known.has(p.field) && on(p.field)) details.push(p.field);
  const look = by.has('look') && on('look');
  return {
    main,
    details,
    look,
    drop: focus === 'look',
    later: parts.filter((p) => !on(p.field)).map((p) => p.field),
    written: parts.filter((p) => p.text.trim()).length,
    total: parts.length,
  };
}

/**
 * Words for the fill-in, each with its place in the line, so they can arrive one after another.
 * Long parts arrive in the same time as short ones: the delay step shrinks, never past `maxMs`.
 */
export function fillWords(text: string, maxMs = 900): { word: string; delay: number }[] {
  const words = text.split(/(\s+)/).filter((w) => w.length > 0);
  const real = words.filter((w) => !/^\s+$/.test(w)).length;
  const step = real > 1 ? Math.min(55, maxMs / (real - 1)) : 0;
  let i = 0;
  return words.map((word) => {
    if (/^\s+$/.test(word)) return { word, delay: -1 };
    return { word, delay: Math.round(i++ * step) };
  });
}
