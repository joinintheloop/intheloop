/**
 * The four modes (ADR-042), spelled out here because `modes.ts` reads files and the window can't
 * import it; `roles.ts` checks the two lists stay the same.
 */
export type Mode = 'report' | 'pair' | 'coach' | 'advise';

/**
 * The role Claude plays in a loop, like a role in a company (ADR-055): the words and the
 * defaults, with no file access, so the window draws its role cards from the same table the
 * agents read (`roles.ts` adds the prompt guidance on top).
 *
 * The stored ids never change: `collaborator` is shown as "A coworker" since the Oct 31 design
 * pass (ADR-055's addendum), and "collaborator" still works when it's said. `board` is shown as
 * "an advisory panel" since ADR-077, because "the board" now means the person: `ceo` ("You're the
 * board") is Claude taking big chunks and reporting back to them.
 */

export const ROLES = ['ceo', 'board', 'manager', 'collaborator', 'employee', 'intern'] as const;
export type Role = (typeof ROLES)[number];

/** How far Claude goes before the next check-in. */
export const STEPS = ['small', 'day', 'v1'] as const;
export type Step = (typeof STEPS)[number];

/** What the person wants to decide themselves. */
export const INVOLVES = ['taste', 'approve', 'everything'] as const;
export type Involve = (typeof INVOLVES)[number];

export const isRole = (v: unknown): v is Role =>
  typeof v === 'string' && (ROLES as readonly string[]).includes(v);
export const isStep = (v: unknown): v is Step =>
  typeof v === 'string' && (STEPS as readonly string[]).includes(v);
export const isInvolve = (v: unknown): v is Involve =>
  typeof v === 'string' && (INVOLVES as readonly string[]).includes(v);

/** When nothing says otherwise: Claude does the work and reports back. */
export const DEFAULT_ROLE: Role = 'employee';

export interface RoleInfo {
  /** The card's label: the role Claude plays, in a word. */
  label: string;
  /** The role on its own, for a card's title ("Coworker"). */
  name: string;
  /** The chip on Home and in the meeting header. */
  chip: string;
  /** One plain line on how Claude involves the person. */
  line: string;
  /** The role card, in four plain lines (ADR-055, Oct 31 addendum). */
  card: {
    /** What Claude does. */
    claude: string;
    /** What you do. */
    you: string;
    /** How often it checks in, in words. */
    checks: string;
    /** One example: "a pitch you want torn apart". */
    goodFor: string;
  };
  /**
   * The person's side of it, for the kickoff's "What is your role?" cards (the owner, Nov 7: "As
   * in - I want to be the board. Claude does everything"): their role in a word or two, and one
   * plain line.
   */
  you: { title: string; line: string };
  /** How much of the work is the person's, 1 (least) to 6: the cards run from least to most. */
  effort: 1 | 2 | 3 | 4 | 5 | 6;
  /** How often it checks in, 1 (rarely) to 5 (before every step): the card's dots. */
  rhythm: 1 | 2 | 3 | 4 | 5;
  /** Other words a person may say for it ("collaborator" for the coworker). */
  say: string[];
  mode: Mode;
  step: Step;
  involve: Involve;
}

export const ROLE_INFO: Record<Role, RoleInfo> = {
  ceo: {
    label: 'You’re the board',
    name: 'You’re the board',
    chip: 'Reporting to you',
    line: 'You’re the board: Claude takes big chunks, decides the small things, and reports back with receipts; few check-ins.',
    card: {
      claude: 'Takes big chunks, decides the small things.',
      you: 'Set direction, read the report.',
      checks: 'When a big piece is done',
      goodFor: 'a project you want off your plate',
    },
    you: { title: 'The board', line: 'Claude does everything and reports back.' },
    effort: 1,
    rhythm: 1,
    // The label already covers "you're the board". Not "the board": a leading "the" is dropped
    // when matching, which would leave "board", the panel's word.
    say: [
      'ceo',
      'i’m the board',
      'i am the board',
      'i’ll be the board',
      'i will be the board',
      'me as the board',
      'report to me',
      'big chunks',
    ],
    mode: 'report',
    step: 'v1',
    involve: 'taste',
  },
  board: {
    label: 'An advisory panel',
    name: 'Advisory panel',
    chip: 'Your advisory panel',
    line: 'You present and decide; Claude voices an advisory panel that challenges you and holds you to what you commit.',
    card: {
      claude: 'Asks the hard questions.',
      you: 'Run it, present it, decide.',
      checks: 'When you present',
      goodFor: 'a pitch you want torn apart',
    },
    you: { title: 'The presenter', line: 'You do it and present; Claude asks the hard questions.' },
    effort: 5,
    rhythm: 1,
    // "Board" alone still picks it; "the board" or "I'm the board" is the person now (`ceo`,
    // ADR-077), and wins because the ceo card's own label says "board".
    // Bare "board" is the person's card now ("The board", Nov 7), so it's not one of these.
    say: [
      'advisory panel',
      'panel',
      'advisory board',
      'board of directors',
      'presenter',
      'advisor',
      'adviser',
    ],
    mode: 'advise',
    step: 'day',
    involve: 'taste',
  },
  manager: {
    label: 'Your manager',
    name: 'Manager',
    chip: 'Managing you',
    line: 'You do the work; Claude sets goals with you, checks in, and holds you to them.',
    card: {
      claude: 'Sets goals, keeps you on track.',
      you: 'Do the work, step by step.',
      checks: 'After every small step',
      goodFor: 'a goal you keep putting off',
    },
    you: { title: 'The doer', line: 'You do the work; Claude coaches and keeps you on track.' },
    effort: 6,
    rhythm: 4,
    say: ['manager', 'boss', 'coach'],
    mode: 'coach',
    step: 'small',
    involve: 'everything',
  },
  collaborator: {
    label: 'A coworker',
    name: 'Coworker',
    chip: 'Working alongside you',
    line: 'Side by side: Claude makes and suggests, and you decide together, often.',
    card: {
      claude: 'Makes things beside you.',
      you: 'Shape it together, often.',
      checks: 'As each piece takes shape',
      goodFor: 'a logo you want to shape together',
    },
    you: { title: 'A partner', line: 'You make it together, side by side.' },
    effort: 4,
    rhythm: 3,
    say: ['coworker', 'co-worker', 'collaborator', 'partner', 'side by side', 'together'],
    mode: 'pair',
    step: 'day',
    involve: 'approve',
  },
  employee: {
    label: 'An employee',
    name: 'Employee',
    chip: 'Working for you',
    line: 'Claude does the work and reports back with proof; you make the big calls.',
    card: {
      claude: 'Does the work, shows the proof.',
      you: 'Make the big calls.',
      checks: 'After a good chunk of work',
      goodFor: 'a website you want built for you',
    },
    you: { title: 'The client', line: 'Claude does the work; you make the big calls.' },
    effort: 2,
    rhythm: 2,
    say: ['employee', 'do it for me', 'just do it'],
    mode: 'report',
    step: 'day',
    involve: 'taste',
  },
  intern: {
    label: 'An intern',
    name: 'Intern',
    chip: 'Your intern',
    line: 'Claude takes small, clear steps and checks with you before each one.',
    card: {
      claude: 'Takes small, clear steps.',
      you: 'Say yes, or change it.',
      checks: 'Before every step',
      goodFor: 'trying something new, carefully',
    },
    you: { title: 'The supervisor', line: 'Claude takes small steps; you OK each one.' },
    effort: 3,
    rhythm: 5,
    say: ['intern', 'assistant', 'small steps'],
    mode: 'report',
    step: 'small',
    involve: 'approve',
  },
};

export const STEP_INFO: Record<Step, { label: string; line: string; short: string }> = {
  small: {
    label: 'A small step',
    short: 'A small step',
    line: 'One piece at a time, then Claude checks in.',
  },
  day: {
    label: 'A day’s work',
    short: 'A day’s work',
    line: 'About a day of work between check-ins.',
  },
  v1: {
    label: 'A finished first version',
    short: 'A first version',
    line: 'Claude keeps going until there’s a whole first version to show.',
  },
};

export const INVOLVE_INFO: Record<Involve, { label: string; line: string }> = {
  taste: {
    label: 'Taste and the big calls',
    line: 'You decide direction, money and taste; Claude decides the craft.',
  },
  approve: {
    label: 'Approve each piece',
    line: 'Claude shows each piece and gets your OK before building on it.',
  },
  everything: { label: 'Everything', line: 'Claude asks you about every real choice.' },
};

/** The role a project that only has a mode (before roles) plays. `report` is an employee. */
const ROLE_FOR_MODE: Record<Mode, Role> = {
  report: 'employee',
  pair: 'collaborator',
  coach: 'manager',
  advise: 'board',
};
export const roleForMode = (mode: Mode): Role => ROLE_FOR_MODE[mode];

/** The kickoff's question, word for word. */
export const ROLE_QUESTION =
  'What’s your role here: the board, where I do everything and report back; the client; the supervisor; a partner; the presenter; or the doer?';
/** The card's title; the picker sets "your" in italics. */
export const ROLE_CARD_QUESTION = 'What is your role?';
export const STEP_QUESTION = 'How far should I go before checking in with you?';

/**
 * The decision cards the kickoff shows, built from the tables above so they can't drift. Each is
 * the person's role ("The board"), from the least work for them to the most (the owner, Nov 7:
 * "Left align for least amount of work"); the suggestion is marked, so the card can ring it.
 * `say` carries the other words for each, so "collaborator" still picks the partner.
 */
export const roleOptions = (suggested?: Role) =>
  [...ROLES]
    .sort((a, b) => ROLE_INFO[a].effort - ROLE_INFO[b].effort)
    .map((r) => ({
      id: r,
      label: ROLE_INFO[r].you.title,
      detail: ROLE_INFO[r].you.line,
      say: ROLE_INFO[r].say,
      ...(r === suggested && { recommended: true }),
    }));
export const stepOptions = (suggested?: Step) =>
  [...STEPS]
    .sort((a, b) => Number(b === suggested) - Number(a === suggested))
    .map((s) => ({
      id: s,
      label: STEP_INFO[s].label,
      detail: STEP_INFO[s].line,
      ...(s === suggested && { recommended: true }),
    }));

export interface RoleSetting {
  role: Role;
  step: Step;
  involve: Involve;
  /** Where the role came from: the person, an older project's mode, the loop, or the app. */
  source: 'set' | 'mode' | 'loop' | 'default';
}

/**
 * Resolves the role, step size and involvement for a project from what's stored. The person's
 * own choice wins; an older project with only a mode plays that mode's role; a loop's defaults
 * come next; then the app's. A step size or involvement the person set holds even when the role
 * changes; otherwise they follow the role (or, while the role is the loop's, the loop).
 */
export function resolveRole(
  stored: { role?: unknown; step?: unknown; involve?: unknown; mode?: Mode },
  loop: { role?: Role; step?: Step; involve?: Involve; mode?: Mode } = {},
): RoleSetting {
  let role: Role;
  let source: RoleSetting['source'];
  if (isRole(stored.role)) {
    role = stored.role;
    source = 'set';
  } else if (stored.mode) {
    role = roleForMode(stored.mode);
    source = 'mode';
  } else if (loop.role) {
    role = loop.role;
    source = 'loop';
  } else if (loop.mode) {
    role = roleForMode(loop.mode);
    source = 'loop';
  } else {
    role = DEFAULT_ROLE;
    source = 'default';
  }
  // Picking the role the loop suggests takes the loop's step size and involvement with it: a
  // learning loop suggests a manager working in a day's steps, and accepting that card mustn't
  // shrink it to the manager's usual small step (Codex review, ADR-103).
  const fromLoop = source === 'loop' || (source === 'set' && role === loop.role);
  const step = isStep(stored.step)
    ? stored.step
    : ((fromLoop ? loop.step : undefined) ?? ROLE_INFO[role].step);
  const involve = isInvolve(stored.involve)
    ? stored.involve
    : ((fromLoop ? loop.involve : undefined) ?? ROLE_INFO[role].involve);
  return { role, step, involve, source };
}

/** One line for a person: "An intern · a small step · approve each piece". */
export function roleSummary(r: Pick<RoleSetting, 'role' | 'step' | 'involve'>): string {
  return `${ROLE_INFO[r.role].label} · ${STEP_INFO[r.step].label.toLowerCase()} · ${INVOLVE_INFO[r.involve].label.toLowerCase()}`;
}
