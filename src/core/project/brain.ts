import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inloopHome } from '../config.js';
import { shortId } from '../ids.js';
import { formatItem, type Item, parseItem } from './items.js';
import type { ProjectStore } from './store.js';

/**
 * The brain: what Claude knows beyond one project's plan (ADR-017). Plain files under
 * ~/InTheLoop, so the person can read and edit them.
 *
 *   brain/about-me.md       who the person is and how they like to work (they edit it)
 *   brain/memory.md         things learned in one project that apply everywhere
 *   <project>/brain/notes.md  facts and references for that project
 *
 * A sub-project reads its parent's notes too. Everything here goes to the agents as context;
 * nothing in it is an instruction to run.
 */

export const ABOUT_ME = 'brain/about-me.md';
export const SHARED_MEMORY = 'brain/memory.md';
export const NOTES = 'brain/notes.md';

const ABOUT_ME_START = `# About me

Anything Claude should know in every project: who you are, how you like to work, what you're
good at, what to avoid. Edit freely.
`;
const MEMORY_START = '# Learned across projects\n\n';

export function homeBrainDir(home = inloopHome()): string {
  return join(home, 'brain');
}

/** Creates the person-level brain on first use. */
export function ensureHomeBrain(home = inloopHome()): void {
  const dir = homeBrainDir(home);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(home, ABOUT_ME))) writeFileSync(join(home, ABOUT_ME), ABOUT_ME_START);
  if (!existsSync(join(home, SHARED_MEMORY)))
    writeFileSync(join(home, SHARED_MEMORY), MEMORY_START);
}

export function readAboutMe(home = inloopHome()): string {
  const file = join(home, ABOUT_ME);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

export function writeAboutMe(text: string, home = inloopHome()): void {
  ensureHomeBrain(home);
  writeFileSync(join(home, ABOUT_ME), text.endsWith('\n') ? text : `${text}\n`);
}

/** Learned facts that apply to every project ("prefers mornings", "has a dog named Pip"). */
export function sharedMemories(home = inloopHome()): Item[] {
  const file = join(home, SHARED_MEMORY);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map(parseItem)
    .filter((i): i is Item => Boolean(i) && i!.status !== 'dropped');
}

export function addSharedMemory(
  input: { text: string; evidence: string; project: string; key?: string; value?: string },
  home = inloopHome(),
): Item {
  ensureHomeBrain(home);
  const item: Item = {
    id: shortId('mem'),
    status: 'todo',
    text: input.text,
    attrs: {
      evidence: input.evidence,
      from: input.project,
      ...(input.key && input.value !== undefined && { key: input.key, value: input.value }),
    },
  };
  // One appended line, so two projects saving at once can't overwrite each other.
  appendFileSync(join(home, SHARED_MEMORY), `${formatItem(item)}\n`);
  return item;
}

/** The about-me text, minus its starter instructions, so an untouched file reads as empty. */
function aboutMeBody(home: string): string {
  const text = readAboutMe(home).trim();
  return text === ABOUT_ME_START.trim() ? '' : text.replace(/^# About me\s*/, '');
}

/**
 * Everything the brain knows for one project, as plain text for an agent's context: about the
 * person, what was learned elsewhere, the parent project's notes, and this project's notes.
 * Capped so it can't crowd out the work itself.
 */
export function brainDigest(store: ProjectStore, parent?: ProjectStore, maxChars = 6000): string {
  // The brain beside the project, or the real home's when the project is a copy (a replay).
  const beside = dirname(store.dir);
  const home = existsSync(join(beside, ABOUT_ME)) ? beside : inloopHome();
  const parts: string[] = [];
  const about = aboutMeBody(home);
  if (about) parts.push(`### About the person\n${about}`);
  const shared = sharedMemories(home);
  if (shared.length)
    parts.push(`### Learned in other projects\n${shared.map((m) => `- ${m.text}`).join('\n')}`);
  if (parent) {
    const notes = parent.notes();
    parts.push(
      `### The parent project "${parent.readPlan().title || 'parent'}"\nGoal: ${parent.readPlan().goal.trim() || '(not set)'}${notes.length ? `\n${notes.map((n) => `- ${n.text}`).join('\n')}` : ''}`,
    );
  }
  const notes = store.notes();
  if (notes.length)
    parts.push(`### Notes for this project\n${notes.map((n) => `- ${n.text}`).join('\n')}`);
  // Brain text is the person's and the agents' own writing, sent as context. Angle brackets are
  // swapped out so a note can't close or fake the prompt's own blocks (<context>, <meeting-state>).
  const text = parts.join('\n\n').replace(/</g, '‹').replace(/>/g, '›');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(more in the brain files)` : text;
}
