import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { screenshotSite } from '../builder/screenshot.js';
import { changedFiles, commitsSince, exportPath, resolveRev, trailersOf } from '../project/git.js';
import type { Meeting } from '../project/store.js';
import { themeKey } from '../work/theme.js';
import type { StageItem } from './stage.js';

/**
 * "What changed since last time": the builder's commits since the last meeting, each with
 * before/after screenshots of the page it touched. Screenshots are rendered from git, not
 * stored as you go: the site at commit X is `git archive X -- site`, so any two points in
 * history can be compared, old projects included, and a shot keyed by commit sha never goes
 * stale (ADR-010).
 */

export interface Change {
  sha: string;
  subject: string;
  taskId?: string;
  /** The page under site/ the change is best seen on. */
  page: string;
}

const SHOTS_DIR = '.inloop/shots';

/**
 * Builder commits after the last meeting ended. The meeting's own commit, and the live edits
 * made during it (which the person already saw), are not "what changed".
 */
export async function changesSince(
  dir: string,
  last: Meeting,
  /** The commit to stop at (default HEAD): a later meeting's start, to see what it presented. */
  until?: string,
): Promise<Change[]> {
  const lines = (await commitsSince(dir, last.base_commit, until)).reverse();
  const changes: Change[] = [];
  for (const line of lines) {
    const [sha, ...rest] = line.split(' ') as [string, ...string[]];
    const trailers = await trailersOf(dir, sha);
    if (trailers['InLoop-Meeting']) {
      // Everything up to the last meeting's own commit happened during that meeting.
      if (trailers['InLoop-Meeting'] === last.id) changes.length = 0;
      continue;
    }
    if (!trailers['InLoop-Run']) continue;
    changes.push({
      sha,
      subject: rest.join(' '),
      ...(trailers['InLoop-Task'] && { taskId: trailers['InLoop-Task'] }),
      page: pageOf(await changedFiles(dir, sha)),
    });
  }
  return changes;
}

/** The first HTML page a commit touched, else the home page (a CSS-only change shows there). */
export function pageOf(files: string[]): string {
  const inSite = files.filter((f) => f.startsWith('site/'));
  // A page first; otherwise a deck, document or sheet (they render as pages too).
  const page =
    inSite.find((f) => f.endsWith('.html')) ??
    inSite.find((f) => /\.(slides\.md|md|csv)$/i.test(f));
  return page ? page.slice('site/'.length) : 'index.html';
}

/**
 * A desktop screenshot of `page` as it was at `rev`. Returns the PNG's path, or undefined if
 * the page didn't exist then (a new page has no "before"). Cached by full sha.
 */
export async function shotAt(dir: string, rev: string, page: string): Promise<string | undefined> {
  if (!/^[\w./-]+\.(html|md|csv)$/.test(page) || page.split('/').includes('..')) {
    throw new Error(`not a page: ${page}`);
  }
  const sha = await resolveRev(dir, rev);
  if (!sha) return undefined;
  // Hashed, so pages like a/b.html and a_b.html can't share a file.
  // The loop's look is part of the picture too (ADR-063): a new moodboard means new shots.
  const key = `${sha}-${createHash('sha256').update(page).digest('hex').slice(0, 12)}-${themeKey(dir)}`;
  const path = join(dir, SHOTS_DIR, `${key}.png`);
  if (existsSync(path)) return path;
  // The warm-up and the stage can ask for the same shot at once: render it once.
  const id = `${dir}\0${key}`;
  let job = rendering.get(id);
  if (!job) {
    job = render(dir, sha, page, path).finally(() => rendering.delete(id));
    rendering.set(id, job);
  }
  return job;
}

const rendering = new Map<string, Promise<string | undefined>>();

async function render(
  dir: string,
  sha: string,
  page: string,
  path: string,
): Promise<string | undefined> {
  const tmp = mkdtempSync(join(tmpdir(), 'inloop-shot-'));
  try {
    if (!(await exportPath(dir, sha, 'site', tmp))) return undefined;
    if (!existsSync(join(tmp, 'site', page))) return undefined;
    const [shot] = await screenshotSite({
      projectDir: tmp,
      page,
      viewports: ['desktop'],
      outDir: join(tmp, 'shots'),
      label: 'shot',
      // The exported copy isn't the loop: the work keeps the loop's look (ADR-063).
      themeFrom: dir,
    });
    // Written elsewhere and moved into place, so a file in the cache is always complete.
    mkdirSync(dirname(path), { recursive: true });
    const staged = `${path}.${process.pid}.tmp`;
    copyFileSync(shot!.path, staged);
    renameSync(staged, path);
    return path;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Before and after a commit. */
export async function changeShots(
  dir: string,
  change: Pick<Change, 'sha' | 'page'>,
): Promise<{ before?: string; after?: string }> {
  const before = await shotAt(dir, `${change.sha}^`, change.page);
  const after = await shotAt(dir, change.sha, change.page);
  return { ...(before && { before }), ...(after && { after }) };
}

/**
 * Screenshot paths for a stage item: `before`/`after` for a before_after, or one "after" per
 * change sha for the overview. `lastMeetingBase` resolves `before: "last-meeting"`.
 */
export async function stageShots(
  dir: string,
  item: StageItem,
  lastMeetingBase?: string,
): Promise<Record<string, string>> {
  if (item.kind === 'before_after') {
    const page = item.page ?? 'index.html';
    const before = item.before === 'last-meeting' ? lastMeetingBase : item.before;
    const shots: Record<string, string> = {};
    const b = before ? await shotAt(dir, before, page) : undefined;
    const a = await shotAt(dir, item.after ?? 'HEAD', page);
    if (b) shots.before = b;
    if (a) shots.after = a;
    return shots;
  }
  if (item.kind === 'changes') {
    const shots: Record<string, string> = {};
    for (const c of item.items) {
      // One change that can't be shot leaves its card without a picture, not the whole overview.
      const path = await shotAt(dir, c.sha, pageOf(await changedFiles(dir, c.sha))).catch(
        () => undefined,
      );
      if (path) shots[c.sha] = path;
    }
    return shots;
  }
  return {};
}
