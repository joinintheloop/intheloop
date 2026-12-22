/**
 * The loop charter (ADR-055): what this loop is, what it's for and what's true about it, agreed
 * in the kickoff and editable by hand afterwards. It lives in the project as `charter.md`, one
 * `## ` heading per part, so a person can read and change it in any editor and every model reads
 * it as it is. How Claude is involved (the role, step size and involvement) lives in
 * `project.json` beside the mode, because code resolves it; the charter card shows both.
 *
 * Like `loop.md` and `standard.md`, the charter is guidance, never permission: it's capped and
 * its angle brackets are swapped before it reaches a prompt, and no guard reads it.
 */

export const CHARTER = 'charter.md';

export const CHARTER_FIELDS = [
  'what',
  'goals',
  'done',
  'look',
  'audience',
  'constraints',
  'dates',
  'budget',
  'assets',
] as const;
export type CharterField = (typeof CHARTER_FIELDS)[number];
export type Charter = Partial<Record<CharterField, string>>;

export const isCharterField = (v: unknown): v is CharterField =>
  typeof v === 'string' && (CHARTER_FIELDS as readonly string[]).includes(v);

/** Each part's heading in `charter.md` and on the card, and the hint the card shows when empty. */
export const CHARTER_PARTS: Record<CharterField, { heading: string; hint: string }> = {
  what: { heading: 'What it is', hint: 'What this loop is about, in a sentence' },
  goals: { heading: 'End goals', hint: 'What you want to have at the end' },
  done: { heading: 'Done when', hint: 'How you’ll know it’s finished' },
  look: { heading: 'Look and feel', hint: 'What you like the look of: links, names, images' },
  audience: { heading: 'Who it’s for', hint: 'The people it’s for' },
  constraints: { heading: 'Constraints', hint: 'What it must or mustn’t be' },
  dates: { heading: 'Dates', hint: 'Deadlines and key dates' },
  budget: { heading: 'Budget', hint: 'What you can spend, if anything' },
  assets: { heading: 'What you already have', hint: 'Logos, photos, files, accounts, drafts' },
};

/** The card's groups: the loop itself, then the details. */
export const CHARTER_GROUPS: { title: string; fields: CharterField[] }[] = [
  { title: 'The loop', fields: ['what', 'goals', 'done'] },
  { title: 'The look', fields: ['look'] },
  { title: 'Details', fields: ['audience', 'constraints', 'dates', 'budget', 'assets'] },
];

/** Caps on what reaches every prompt: a part, and the whole file. */
export const CHARTER_CAPS = { field: 500, file: 3600 } as const;

const EMPTY = '(not yet)';
const normal = (h: string) =>
  h
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();
const BY_HEADING = new Map(CHARTER_FIELDS.map((f) => [normal(CHARTER_PARTS[f].heading), f]));

/** Free text can't hold a heading, or it would split the file into new parts. */
export const flatPart = (t: string): string =>
  t
    .replace(/^\s*#+\s*/gm, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, CHARTER_CAPS.field);

/** Reads `charter.md`. Unknown headings and empty parts are ignored. */
export function parseCharter(text: string): Charter {
  const out: Charter = {};
  for (const section of text.split(/^## /m).slice(1)) {
    const nl = section.indexOf('\n');
    const heading = nl === -1 ? section : section.slice(0, nl);
    const field = BY_HEADING.get(normal(heading));
    const body = nl === -1 ? '' : section.slice(nl + 1).trim();
    if (field && body && body !== EMPTY) out[field] = body.slice(0, CHARTER_CAPS.field);
  }
  return out;
}

/**
 * A charter someone else drafted carries "Drafted from …" as its line under the title (a starting
 * point's, ADR-065; past work's or an idea's, ADR-064) until a person or the host saves it, which
 * writes the usual line. That line is the one "check it" mark, whatever the source.
 */
export const DRAFT_PREFIX = 'Drafted from';
export const isDraftCharter = (text: string): boolean => text.includes(`\n${DRAFT_PREFIX} `);

/** The draft line for a charter Claude wrote from past work or an idea (ADR-064). */
export function pastWorkNote(o: { kind: 'past-work'; folder?: string } | { kind: 'idea' }): string {
  return o.kind === 'past-work'
    ? `${DRAFT_PREFIX} your past work${o.folder ? ` in ${o.folder}` : ''}. Check it: Claude wrote these parts from your notes there, and that folder stays as it is.`
    : `${DRAFT_PREFIX} an idea Claude suggested. Check it: these parts are Claude’s draft until you agree them.`;
}

/** The draft line for a charter Claude wrote from a folder the person picked (ADR-146). */
export const folderNote = (name: string): string =>
  `${DRAFT_PREFIX} your folder “${name.replace(/\s+/g, ' ')}”. Check it: Claude wrote these parts from some of the files there, and that folder stays as it is.`;

/** Writes `charter.md`: every part in order, empty ones marked, so the file shows what's left. */
export function formatCharter(c: Charter, note?: string): string {
  return [
    '# Loop charter',
    '',
    note ??
      'What this loop is and what it’s for. Claude reads it before every meeting and build. Edit it here or in the app; Claude keeps it up to date in meetings.',
    '',
    ...CHARTER_FIELDS.flatMap((f) => [`## ${CHARTER_PARTS[f].heading}`, c[f] || EMPTY, '']),
  ].join('\n');
}

/**
 * Lays `patch` over `current`: a part given as text replaces that part, an empty string clears
 * it, and a part left out keeps what it had.
 */
export function mergeCharter(current: Charter, patch: Charter): Charter {
  const out: Charter = { ...current };
  for (const f of CHARTER_FIELDS) {
    if (!(f in patch) || patch[f] === undefined) continue;
    const v = flatPart(patch[f]!);
    if (v) out[f] = v;
    else delete out[f];
  }
  return out;
}

/** The parts that have something in them. */
export const filledParts = (c: Charter): CharterField[] => CHARTER_FIELDS.filter((f) => c[f]);

/**
 * The charter as the models read it: one line per part that's filled, capped, with angle
 * brackets swapped so it can't close or fake a prompt's own blocks. Empty when nothing is.
 */
export function charterForPrompt(c: Charter): string {
  const text = CHARTER_FIELDS.filter((f) => c[f])
    .map((f) => `- ${CHARTER_PARTS[f].heading}: ${c[f]!.replace(/\s*\n\s*/g, ' / ')}`)
    .join('\n');
  return text.slice(0, CHARTER_CAPS.file).replace(/</g, '‹').replace(/>/g, '›');
}
