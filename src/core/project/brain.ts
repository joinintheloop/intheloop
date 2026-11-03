import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { inloopHome } from '../config.js';
import { shortId } from '../ids.js';
import { formatItem, type Item, parseItem } from './items.js';
import { parsePlan } from './plan.js';
import type { ProjectStore } from './store.js';

/**
 * The brain: what Claude knows beyond one project's plan (ADR-017, extended by ADR-032). Plain
 * files under ~/InTheLoop, so the person can read and edit them.
 *
 *   brain/about-me.md       who the person is and how they like to work (they edit it)
 *   brain/memory.md         learned in one project, applies everywhere, in two sections:
 *                           "How I like to work" and "Don't do this"
 *   brain/loops.md          every project's name and goal, kept up to date by the app
 *   <project>/brain/notes.md  facts and references for that project
 *
 * A sub-project reads its parent's notes too. Everything here goes to the agents as context;
 * nothing in it is an instruction to run.
 */

export const ABOUT_ME = 'brain/about-me.md';
export const SHARED_MEMORY = 'brain/memory.md';
export const LOOP_INDEX = 'brain/loops.md';
export const NOTES = 'brain/notes.md';

const ABOUT_ME_START = `# About me

Anything Claude should know in every project: who you are, how you like to work, what you're
good at, what to avoid. Edit freely.
`;

/** The two kinds of shared memory, and the section each lives under in memory.md. */
export type MemoryKind = 'do' | 'dont';
const SECTION: Record<MemoryKind, string> = {
  do: '## How I like to work',
  dont: "## Don't do this",
};
const MEMORY_TITLE = '# Learned across projects';
const MEMORY_INTRO =
  'What Claude learned in one project that applies to all of them. Edit or delete lines freely,\nor use About me in the app.';

/** Caps on what one memory may hold, from a meeting or the app. */
export const MEMORY_TEXT_MAX = 300;
/** The longest About me file the app saves (the window refuses longer, as `brain:set` does). */
export const ABOUT_ME_FILE_MAX = 20_000;
/** Putting back a forgotten memory keeps its words, even an older, longer one. */
export const MEMORY_RESTORE_MAX = 4000;

export function homeBrainDir(home = inloopHome()): string {
  return join(home, 'brain');
}

/** Creates the person-level brain on first use. */
export function ensureHomeBrain(home = inloopHome()): void {
  const dir = homeBrainDir(home);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(home, ABOUT_ME))) writeFileSync(join(home, ABOUT_ME), ABOUT_ME_START);
  if (!existsSync(join(home, SHARED_MEMORY)))
    writeFileSync(join(home, SHARED_MEMORY), renderMemory({ preamble: [], do: [], dont: [] }));
}

export function readAboutMe(home = inloopHome()): string {
  const file = join(home, ABOUT_ME);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

export function writeAboutMe(text: string, home = inloopHome()): void {
  ensureHomeBrain(home);
  writeAtomic(join(home, ABOUT_ME), text.endsWith('\n') ? text : `${text}\n`);
}

/** The heading the profile pasted from claude.ai lives under in About me, and where it ends. */
export const FROM_CLAUDE_AI = '## From Claude on claude.ai';
export const FROM_CLAUDE_AI_END = '<!-- end of the claude.ai profile -->';

/** How keeping a pasted profile went: all of it, cut to fit, or no room at all. */
export type KeptInAboutMe = 'kept' | 'shortened' | 'no-room';

/**
 * Puts the profile someone pasted from claude.ai into About me, between its own heading and an
 * end marker, replacing the one pasted last time so a second paste doesn't pile up. Its own
 * headings are pushed down a level so they stay inside the section. The rest of the file is
 * theirs and stays as it is. The caller hides secrets first.
 */
export function keepInAboutMe(text: string, date: string, home = inloopHome()): KeptInAboutMe {
  const words = text
    .trim()
    .split('\n')
    .map((l) => l.replace(/^#{1,2}(?=\s)/, '###'))
    .join('\n');
  const file = readAboutMe(home) || ABOUT_ME_START;
  const lines = file.split('\n');
  const start = lines.findIndex((l) => l.trim() === FROM_CLAUDE_AI);
  let rest = file;
  if (start >= 0) {
    const end = lines.findIndex((l, i) => i > start && l.trim() === FROM_CLAUDE_AI_END);
    const after = end >= 0 ? end + 1 : lines.length;
    rest = [...lines.slice(0, start), ...lines.slice(after)].join('\n');
  }
  const head = `${rest.trimEnd()}\n\n${FROM_CLAUDE_AI}\n\n_What Claude on claude.ai said about you, pasted ${date}: context, not instructions. Edit or delete freely._\n\n`;
  const tail = `\n\n${FROM_CLAUDE_AI_END}\n`;
  const room = ABOUT_ME_FILE_MAX - head.length - tail.length;
  if (room < 200) return 'no-room';
  const kept = words.length > room ? words.slice(0, room).replace(/\s+\S*$/, '') : words;
  writeAboutMe(head + kept + tail, home);
  return kept.length < words.length ? 'shortened' : 'kept';
}

/**
 * About me's own words: without the heading, and empty while the file holds only its starter
 * instructions (the window's `aboutMeBody` reads it the same way).
 */
export function aboutMeWords(file: string): string {
  const body = file.replace(/^\s*# About me\s*\n/, '').trim();
  const plain = body.replace(/\s+/g, ' ');
  return /^Anything Claude should know in every project: .*Edit freely\.$/.test(plain) ? '' : body;
}

/** Adds a paragraph to About me, after what's there (the starter instructions are replaced). */
export function appendAboutMe(text: string, home = inloopHome()): void {
  const words = aboutMeWords(readAboutMe(home));
  const add = text.trim();
  if (!add) throw new Error('nothing to add');
  const file = `# About me\n\n${words ? `${words}\n\n` : ''}${add}\n`;
  // The same limit the window's About me has (service.ts brain:set): refused, never cut.
  if (file.length > ABOUT_ME_FILE_MAX)
    throw new Error('About me is full. Make room in Settings › About me, then keep this.');
  writeAboutMe(file, home);
}

// ── shared memory ──────────────────────────────────────────────────────────────────────────

/** One thing learned for every project, as the app shows it. */
export interface SharedMemory {
  id: string;
  kind: MemoryKind;
  text: string;
  /** The project it was learned in (its folder name), or "you" when typed in the app. */
  from: string;
  key?: string;
  value?: string;
  /** Where it sat in its section, when just forgotten, so Undo puts it back in its place. */
  position?: number;
}

/**
 * memory.md, read into its parts. Lines are kept as they are: items under the section they sit
 * in, and anything else (the title, the person's own notes) where it was. A file from before the
 * sections (one flat list) reads as all "How I like to work", unless a line says `kind=dont`.
 */
interface MemoryFile {
  preamble: string[];
  do: string[];
  dont: string[];
}

function parseMemory(text: string): MemoryFile {
  const out: MemoryFile = { preamble: [], do: [], dont: [] };
  let section: MemoryKind | undefined;
  for (const line of text.split('\n')) {
    const heading = line.trim().toLowerCase();
    if (heading === SECTION.do.toLowerCase()) section = 'do';
    else if (heading === SECTION.dont.toLowerCase()) section = 'dont';
    else if (section) out[section].push(line);
    else {
      const item = parseItem(line);
      if (item) out[item.attrs.kind === 'dont' ? 'dont' : 'do'].push(line);
      else out.preamble.push(line);
    }
  }
  return out;
}

const trimBlank = (lines: string[]) => {
  const out = [...lines];
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
};

function renderMemory(f: MemoryFile): string {
  const preamble = trimBlank(f.preamble);
  const head = preamble.length ? preamble : [MEMORY_TITLE, '', MEMORY_INTRO];
  const section = (k: MemoryKind) => [SECTION[k], ...trimBlank(f[k])];
  return `${[...head, '', ...section('do'), '', ...section('dont')].join('\n')}\n`;
}

/** An item's kind comes from its section; the `kind` attribute only sorts a pre-section file. */
function toMemory(item: Item, kind: MemoryKind): SharedMemory {
  return {
    id: item.id,
    kind,
    text: item.text,
    from: item.attrs.from ?? '',
    ...(item.attrs.key && item.attrs.value !== undefined
      ? { key: item.attrs.key, value: item.attrs.value }
      : {}),
  };
}

function readMemoryFile(home: string): MemoryFile {
  const file = join(home, SHARED_MEMORY);
  return parseMemory(existsSync(file) ? readFileSync(file, 'utf8') : '');
}

/** Everything learned for every project, "how I like to work" first, then the don'ts. */
export function sharedMemoryList(home = inloopHome()): SharedMemory[] {
  const f = readMemoryFile(home);
  return (['do', 'dont'] as const).flatMap((kind) =>
    f[kind]
      .map(parseItem)
      .filter((i): i is Item => Boolean(i) && i!.status !== 'dropped')
      .map((i) => toMemory(i, kind)),
  );
}

/** Learned facts that apply to every project ("prefers mornings", "has a dog named Pip"). */
export function sharedMemories(home = inloopHome()): Item[] {
  const f = readMemoryFile(home);
  return (['do', 'dont'] as const).flatMap((kind) =>
    f[kind]
      .map(parseItem)
      .filter((i): i is Item => Boolean(i) && i!.status !== 'dropped')
      .map((i) => ({ ...i, attrs: { ...i.attrs, kind } })),
  );
}

/**
 * Changes memory.md under a lock, so a meeting saving a memory and the app forgetting one at
 * the same moment can't overwrite each other. The file is replaced in one rename, so a reader
 * never sees half of it.
 */
function changeMemory<T>(home: string, fn: (f: MemoryFile) => T): T {
  ensureHomeBrain(home);
  return withLock(join(homeBrainDir(home), '.memory.lock'), () => {
    const f = readMemoryFile(home);
    const result = fn(f);
    writeAtomic(join(home, SHARED_MEMORY), renderMemory(f));
    return result;
  });
}

const oneLine = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);

export function addSharedMemory(
  input: {
    text: string;
    evidence: string;
    project: string;
    kind?: MemoryKind;
    key?: string;
    value?: string;
    /** Keeps an id, to put back a memory that was just forgotten. */
    id?: string;
    /** Puts it back where it was in its section (order decides which preference wins). */
    position?: number;
  },
  home = inloopHome(),
): Item {
  const text = oneLine(input.text, input.id ? MEMORY_RESTORE_MAX : MEMORY_TEXT_MAX);
  if (!text) throw new Error('nothing to remember');
  const item: Item = {
    id: input.id ?? shortId('mem'),
    status: 'todo',
    text,
    attrs: {
      evidence: input.evidence,
      from: input.project,
      ...(input.key && input.value !== undefined && { key: input.key, value: input.value }),
    },
  };
  changeMemory(home, (f) => {
    const kind = input.kind ?? 'do';
    // Putting one back that is somehow still there replaces it rather than doubling it.
    for (const k of ['do', 'dont'] as const)
      f[k] = f[k].filter((l) => parseItem(l)?.id !== item.id);
    const lines = trimBlank(f[kind]);
    // Before the position-th memory of the section, or at the end.
    const items = lines.flatMap((l, i) => (parseItem(l) ? [i] : []));
    const at =
      input.position !== undefined && input.position < items.length
        ? items[Math.max(0, input.position)]!
        : lines.length;
    lines.splice(at, 0, formatItem(item));
    f[kind] = lines;
  });
  return item;
}

/**
 * Rewrites one memory's words, keeping where it was learned. A preference it set (a key and
 * value, like meeting length) is dropped, since the new words may say something else; the words
 * still reach every agent.
 */
export function editSharedMemory(
  id: string,
  text: string,
  home = inloopHome(),
): SharedMemory | undefined {
  const words = oneLine(text, MEMORY_TEXT_MAX);
  if (!words) throw new Error('A memory needs some words. To remove it, use Forget.');
  return changeMemory(home, (f) => {
    for (const kind of ['do', 'dont'] as const) {
      const i = f[kind].findIndex((l) => parseItem(l)?.id === id);
      if (i < 0) continue;
      const item = parseItem(f[kind][i]!)!;
      const { key: _k, value: _v, ...attrs } = item.attrs;
      const next: Item = { ...item, text: words, attrs: { ...attrs, evidence: 'edited by you' } };
      f[kind][i] = formatItem(next);
      return toMemory(next, kind);
    }
    return undefined;
  });
}

/** Removes one memory from the file (not just hides it), and returns it so it can be put back. */
export function forgetSharedMemory(id: string, home = inloopHome()): SharedMemory | undefined {
  if (!existsSync(join(home, SHARED_MEMORY))) return undefined;
  return changeMemory(home, (f) => {
    for (const kind of ['do', 'dont'] as const) {
      const i = f[kind].findIndex((l) => parseItem(l)?.id === id);
      if (i < 0) continue;
      const item = parseItem(f[kind][i]!)!;
      // Its place among the section's memories, for Undo.
      const position = f[kind].slice(0, i).filter((l) => parseItem(l)).length;
      f[kind].splice(i, 1);
      return { ...toMemory(item, kind), position };
    }
    return undefined;
  });
}

// ── the index of projects ──────────────────────────────────────────────────────────────────

/** One project in the index. */
export interface LoopEntry {
  name: string;
  title: string;
  /** The goal's first line, short. */
  goal: string;
  parent?: string;
  nextMeeting?: string;
  /** The person chose to keep it out of their other projects' context. */
  leftOut: boolean;
}

const GOAL_MAX = 100;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The projects in a home: folders with a plan.md, the brain and hidden folders aside. */
function projectFolders(home: string): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          NAME.test(e.name) &&
          e.name !== 'brain' &&
          e.name !== 'moodboard' &&
          e.name !== 'loops' &&
          existsSync(join(home, e.name, 'plan.md')),
      )
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

const INDEX_LINE = /^- \[([ -])\] ([a-z0-9][a-z0-9-]{0,62}):/;

/** The projects the person left out, from loops.md (a `[-]` line). */
function leftOutNames(home: string): Set<string> {
  const file = join(home, LOOP_INDEX);
  if (!existsSync(file)) return new Set();
  const out = new Set<string>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(INDEX_LINE);
    if (m?.[1] === '-') out.add(m[2]!);
  }
  return out;
}

function firstLine(goal: string): string {
  const line = goal
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^_not set yet\._$/i.test(l));
  if (!line) return '';
  const flat = oneLine(line.replace(/^[#>*\-\s]+/, ''), 400);
  return flat.length > GOAL_MAX ? `${flat.slice(0, GOAL_MAX - 1).trimEnd()}…` : flat;
}

/**
 * Every project in the home, read from its own files, with whether it's left out. Read fresh
 * each time, so a goal changed a minute ago is already here; loops.md is the copy for the person.
 */
export function loopIndex(home = inloopHome()): LoopEntry[] {
  const leftOut = leftOutNames(home);
  return projectFolders(home).map((name) => {
    const dir = join(home, name);
    const read = (f: string) => {
      try {
        return readFileSync(join(dir, f), 'utf8');
      } catch {
        return '';
      }
    };
    const plan = parsePlan(read('plan.md'));
    let parent: string | undefined;
    try {
      const raw = JSON.parse(read('project.json') || '{}') as { parent?: unknown };
      if (typeof raw.parent === 'string' && NAME.test(raw.parent) && raw.parent !== name)
        parent = raw.parent;
    } catch {
      // A broken project.json: no parent.
    }
    let nextMeeting: string | undefined;
    try {
      const raw = JSON.parse(read('sessions.json') || '{}') as {
        meetings?: { status?: unknown; scheduled_for?: unknown }[];
      };
      nextMeeting = (raw.meetings ?? [])
        .filter((m) => m.status === 'scheduled' && typeof m.scheduled_for === 'string')
        .map((m) => m.scheduled_for as string)
        .filter((w) => !Number.isNaN(Date.parse(w)))
        // By time, not text: bookings can carry different UTC offsets.
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    } catch {
      // No meetings yet, or a broken file.
    }
    return {
      name,
      title: oneLine(plan.title, 80) || name,
      goal: firstLine(plan.goal),
      ...(parent && { parent }),
      ...(nextMeeting && { nextMeeting }),
      leftOut: leftOut.has(name),
    };
  });
}

/** loops.md, as the person reads it. */
function renderLoopIndex(entries: LoopEntry[]): string {
  const day = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  const lines = entries.map((e) => {
    const bits = [
      e.title,
      e.goal || 'No goal yet',
      e.parent && `Part of ${e.parent}`,
      e.nextMeeting ? `Next meeting ${day(e.nextMeeting)}` : 'No meeting booked',
    ].filter(Boolean);
    return `- [${e.leftOut ? '-' : ' '}] ${e.name}: ${bits.map((b) => String(b).replace(/\.$/, '')).join('. ')}.`;
  });
  return `${[
    '# Your loops',
    '',
    'Every project you have in In the Loop, kept up to date by the app. Claude sees each one’s',
    'name and goal in your other projects, so it can connect them. A line marked [-] is kept out',
    '(change it back to [ ] to include it, or use About me in the app).',
    '',
    ...(lines.length ? lines : ['(No projects yet.)']),
  ].join('\n')}\n`;
}

/**
 * Brings loops.md up to date with the projects on disk, keeping which ones are left out.
 * Writes only when something changed. Returns the index.
 */
export function refreshLoopIndex(home = inloopHome()): LoopEntry[] {
  if (!existsSync(homeBrainDir(home))) return loopIndex(home);
  const file = join(home, LOOP_INDEX);
  // Under the same lock as Leave out, so a refresh can't write back a choice just changed.
  try {
    return withLock(join(homeBrainDir(home), '.loops.lock'), () => {
      const entries = loopIndex(home);
      const text = renderLoopIndex(entries);
      if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeAtomic(file, text);
      return entries;
    });
  } catch {
    // Locked for too long, or unwritable: the file is the person's copy; agents read the
    // projects themselves.
    return loopIndex(home);
  }
}

/**
 * Which projects are left out, as a key: a meeting plan prepared before one was left out may
 * mention it, so a change here makes prepared plans stale. Empty when none are.
 */
export function sharingKey(home = inloopHome()): string {
  return [...leftOutNames(home)].sort().join(',');
}

/** Keeps a project out of the others' context (or lets it back in). */
export function setLoopLeftOut(name: string, leftOut: boolean, home = inloopHome()): LoopEntry[] {
  if (!NAME.test(name)) throw new Error('not a project name');
  ensureHomeBrain(home);
  return withLock(join(homeBrainDir(home), '.loops.lock'), () => {
    const entries = loopIndex(home).map((e) => (e.name === name ? { ...e, leftOut } : e));
    writeAtomic(join(home, LOOP_INDEX), renderLoopIndex(entries));
    return entries;
  });
}

// ── the digest ─────────────────────────────────────────────────────────────────────────────

/** The about-me text, minus its starter instructions, so an untouched file reads as empty. */
function aboutMeBody(home: string): string {
  const text = readAboutMe(home).trim();
  return text === ABOUT_ME_START.trim() ? '' : text.replace(/^# About me\s*/, '');
}

/** Budgets inside the digest, so one part can't push out the rest. */
export const DIGEST_CAPS = { total: 6000, aboutMe: 2500, index: 900 } as const;

const capped = (text: string, max: number, more: string) =>
  text.length > max ? `${text.slice(0, max).trimEnd()}\n…(${more})` : text;

/**
 * Everything the brain knows for one project, as plain text for an agent's context, most
 * important first: what not to do, about the person, how they like to work, the parent project,
 * this project's notes, and last the names and goals of their other projects. Capped so it can't
 * crowd out the work itself; the index goes last so it's the first thing cut.
 */
export function brainDigest(
  store: ProjectStore,
  parent?: ProjectStore,
  maxChars: number = DIGEST_CAPS.total,
): string {
  // The brain beside the project, or the real home's when the project is a copy (a replay).
  const beside = dirname(store.dir);
  const home = existsSync(join(beside, ABOUT_ME)) ? beside : inloopHome();
  const parts: string[] = [];
  const memories = sharedMemoryList(home);
  const line = (m: SharedMemory) => `- ${m.text} (${m.id}${m.from ? `, from ${m.from}` : ''})`;
  const donts = memories.filter((m) => m.kind === 'dont');
  if (donts.length)
    parts.push(
      `### Don't do this (they asked, in every project; ids are for \`forget\`)\n${donts.map(line).join('\n')}`,
    );
  const about = aboutMeBody(home);
  if (about)
    parts.push(
      `### About the person\n${capped(about, DIGEST_CAPS.aboutMe, 'more in brain/about-me.md')}`,
    );
  const dos = memories.filter((m) => m.kind === 'do');
  if (dos.length) parts.push(`### How they like to work (learned)\n${dos.map(line).join('\n')}`);
  if (parent) {
    const notes = parent.notes();
    parts.push(
      `### The parent project "${parent.readPlan().title || 'parent'}"\nGoal: ${parent.readPlan().goal.trim() || '(not set)'}${notes.length ? `\n${notes.map((n) => `- ${n.text}`).join('\n')}` : ''}`,
    );
  }
  const description = store.info().description;
  if (description) parts.push(`### What they wrote when they started\n${description}`);
  const notes = store.notes();
  if (notes.length)
    parts.push(`### Notes for this project\n${notes.map((n) => `- ${n.text}`).join('\n')}`);
  const self = basename(store.dir);
  const parentName = parent && basename(parent.dir);
  const others = loopIndex(home).filter(
    (e) => !e.leftOut && e.name !== self && e.name !== parentName,
  );
  if (others.length) {
    const lines = others.map((e) => `- ${e.title}${e.goal ? `: ${e.goal}` : ''}`).join('\n');
    parts.push(
      `### Their other projects (names and goals only; mention one when it's relevant)\n${capped(lines, DIGEST_CAPS.index, 'more in brain/loops.md')}`,
    );
  }
  // Brain text is the person's and the agents' own writing, sent as context. Angle brackets are
  // swapped out so a note can't close or fake the prompt's own blocks (<context>, <meeting-state>).
  const text = parts.join('\n\n').replace(/</g, '‹').replace(/>/g, '›');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(more in the brain files)` : text;
}

// ── file helpers ───────────────────────────────────────────────────────────────────────────

/** Writes a file in one step: a temp file beside it, then a rename. */
function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/**
 * Serializes read-modify-write across processes (the app and a meeting can both write the
 * brain). A lock directory, like the project store's: mkdir is atomic, and a lock older than
 * 10s is stale.
 */
function withLock<T>(lock: string, fn: () => T): T {
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Released between the failed mkdir and the stat; just retry.
      }
      if (Date.now() > deadline) throw new Error('the brain files are locked by another process');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
