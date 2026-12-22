import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { inloopHome } from '../config.js';

/**
 * Which loops there are (ADR-145). Everything that lists the loops in a home asks here, so an
 * archived loop is left out of all of them at once: Home, the brain's index, moodboards, past
 * work, sharing, traces, reports, reminders and builds.
 *
 * An archived loop is one with `.inloop/archived.json` in it. `.inloop/` stays on this Mac, so
 * archiving a shared loop doesn't archive it for the other people in it.
 */

export const ARCHIVED = join('.inloop', 'archived.json');
const LOOP_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Work was asked of an archived loop. */
export class LoopArchived extends Error {
  constructor(title: string) {
    super(`“${title}” is archived. Restore it from Archived on Home to work on it again.`);
  }
}

/** A loop's title as Home shows it, or its folder name. */
export function loopTitle(store: { dir: string; readPlan(): { title: string } }): string {
  try {
    return store.readPlan().title || basename(store.dir);
  } catch {
    return basename(store.dir);
  }
}

/** What to do with archived loops: leave them out (the default), list only them, or both. */
export type ArchivedLoops = 'skip' | 'only' | 'include';

/** What archiving wrote down, so restoring puts it back. */
export interface ArchivedMark {
  /** When it was archived (ISO). Empty when the file can't be read. */
  at: string;
  /** It was kept out of the brain's list of loops. */
  leftOut?: boolean;
  /** The upcoming meeting that archiving cancelled. */
  booking?: string;
}

export const hasArchivedMark = (dir: string): boolean => existsSync(join(dir, ARCHIVED));

export function isArchived(name: string, home = inloopHome()): boolean {
  return hasArchivedMark(join(home, name));
}

/** The archive mark, or undefined for a loop that isn't archived. A broken file still counts. */
export function archivedMark(name: string, home = inloopHome()): ArchivedMark | undefined {
  if (!isArchived(name, home)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(join(home, name, ARCHIVED), 'utf8')) as ArchivedMark;
    return {
      at: typeof raw.at === 'string' ? raw.at : '',
      ...(raw.leftOut === true && { leftOut: true }),
      ...(typeof raw.booking === 'string' && { booking: raw.booking }),
    };
  } catch {
    return { at: '' };
  }
}

/** Every folder in the home that could be a loop: real folders (never a link), not hidden. */
export function loopFolders(home = inloopHome(), archived: ArchivedLoops = 'skip'): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .filter((n) => archived === 'include' || isArchived(n, home) === (archived === 'only'))
      .sort();
  } catch {
    // No home yet.
    return [];
  }
}

/** The loops in the home: those folders with a plan. */
export function loopNames(home = inloopHome(), archived: ArchivedLoops = 'skip'): string[] {
  return loopFolders(home, archived).filter((n) => existsSync(join(home, n, 'plan.md')));
}

/** A loop that's there and not archived. */
export function isActiveLoop(name: string, home = inloopHome()): boolean {
  return LOOP_NAME.test(name) && existsSync(join(home, name, 'plan.md')) && !isArchived(name, home);
}

/**
 * The folder of a loop that may be moved or removed: a real folder straight inside the home, with
 * a plan. Anything else (a path, a link to somewhere else, another folder) is refused.
 */
export function ownLoopDir(name: string, home = inloopHome()): string {
  const no = () => new Error('That isn’t one of your loops.');
  if (!LOOP_NAME.test(name)) throw no();
  const dir = join(home, name);
  let real = false;
  try {
    real = lstatSync(dir).isDirectory() && lstatSync(join(dir, 'plan.md')).isFile();
  } catch {
    // Not there.
  }
  if (!real) throw no();
  return dir;
}
