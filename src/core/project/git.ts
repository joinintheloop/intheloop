import { execa } from 'execa';

/**
 * App-owned git. Agents never run git themselves (ADR-003): hooks, filters, pagers, `-c` and
 * `--output` all turn git commands into arbitrary code execution. Every call here uses fixed
 * arguments, a scrubbed env, and config that disables executable integrations.
 */

const SAFE_CONFIG = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.pager=cat',
  'commit.gpgsign=false',
  'tag.gpgsign=false',
  'gc.auto=0',
  'init.defaultBranch=main',
];

export const BUILDER_IDENTITY = { name: 'In the Loop', email: 'builder@intheloop.local' };

/** Drops variables that could redirect git (GIT_*) or leak agent context into it (CLAUDE_*). */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || k.startsWith('GIT_') || k.startsWith('CLAUDE')) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: BUILDER_IDENTITY.name,
    GIT_AUTHOR_EMAIL: BUILDER_IDENTITY.email,
    GIT_COMMITTER_NAME: BUILDER_IDENTITY.name,
    GIT_COMMITTER_EMAIL: BUILDER_IDENTITY.email,
  };
}

async function git(dir: string, args: string[]): Promise<string> {
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  const { stdout } = await execa('git', [...config, '-C', dir, ...args], {
    env: gitEnv(),
    extendEnv: false,
  });
  return stdout.trim();
}

/** A fresh copy of a project repo, checked out at `sha` (for replays). */
export async function cloneAt(src: string, dest: string, sha: string): Promise<void> {
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  await execa('git', [...config, 'clone', '-q', '--no-hardlinks', src, dest], {
    env: gitEnv(),
    extendEnv: false,
  });
  await git(dest, ['checkout', '-q', '-B', 'main', sha]);
}

export async function gitInit(dir: string): Promise<void> {
  await git(dir, ['init', '-q']);
}

export async function head(dir: string): Promise<string | undefined> {
  try {
    return await git(dir, ['rev-parse', 'HEAD']);
  } catch {
    return undefined;
  }
}

export async function hasChanges(dir: string, paths: string[] = ['.']): Promise<boolean> {
  return (await git(dir, ['status', '--porcelain', '--', ...paths])).length > 0;
}

/**
 * Puts `paths` back as of the last commit, dropping uncommitted and untracked files. Used when
 * a build is paused mid-task, so half-done work doesn't end up in the meeting or its commit.
 */
export async function discardChanges(dir: string, paths: string[]): Promise<void> {
  await git(dir, ['checkout', '-q', 'HEAD', '--', ...paths]).catch(() => undefined);
  await git(dir, ['clean', '-fdq', '--', ...paths]);
}

export function formatTrailers(trailers: Record<string, string>): string {
  return Object.entries(trailers)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

/**
 * Stages exactly `paths` and commits with trailers. Returns the new sha, or undefined if there
 * was nothing to commit. Paths are pathspecs relative to the project root and have already been
 * checked by the caller.
 */
export async function commit(
  dir: string,
  message: string,
  trailers: Record<string, string>,
  paths: string[] = ['.'],
): Promise<string | undefined> {
  await git(dir, ['add', '-A', '--', ...paths]);
  const staged = await git(dir, ['diff', '--cached', '--name-only', '--', ...paths]);
  if (!staged) return undefined;
  const t = formatTrailers(trailers);
  // The pathspec limits the commit to `paths`, even if something else was already staged.
  await git(dir, [
    'commit',
    '-q',
    '-m',
    t ? `${message.trim()}\n\n${t}` : message.trim(),
    '--',
    ...paths,
  ]);
  return head(dir);
}

export async function commitsSince(dir: string, since?: string): Promise<string[]> {
  const log = async (range: string[]) => {
    const out = await git(dir, ['log', '--format=%H %s', ...range]);
    return out ? out.split('\n') : [];
  };
  if (!since) return log(['-n', '20']);
  try {
    return await log([`${since}..HEAD`]);
  } catch {
    // The commit isn't in this repo (a copied snapshot, or rewritten history): show recent work.
    return log(['-n', '20']);
  }
}

export async function trailersOf(dir: string, sha: string): Promise<Record<string, string>> {
  const out = await git(dir, ['show', '-s', '--format=%(trailers:only,unfold)', sha]);
  const trailers: Record<string, string> = {};
  for (const line of out.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) trailers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return trailers;
}

/** Files a commit touched, for the trace viewer's "why" view. */
export async function changedFiles(dir: string, sha: string): Promise<string[]> {
  // Shas can come from a model (a stage item); anything else could be read as an option.
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  const out = await git(dir, ['show', '--name-only', '--format=', sha]);
  return out ? out.split('\n').filter(Boolean) : [];
}

/** A full sha for a revision such as `abc1234^`, or undefined if it doesn't exist (a root's parent). */
export async function resolveRev(dir: string, rev: string): Promise<string | undefined> {
  if (!/^([0-9a-f]{7,40}|HEAD)\^?$/.test(rev)) throw new Error(`not a revision: ${rev}`);
  try {
    return await git(dir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]);
  } catch {
    return undefined;
  }
}

/**
 * Writes `path` as it was at commit `sha` into `dest` (for before/after screenshots). Returns
 * false if the path didn't exist then. `git archive` reads only the object store; no checkout,
 * so the working tree and any running build are untouched.
 */
export async function exportPath(
  dir: string,
  sha: string,
  path: string,
  dest: string,
): Promise<boolean> {
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  let tar: Uint8Array;
  try {
    const r = await execa(
      'git',
      [...config, '-C', dir, 'archive', '--format=tar', sha, '--', path],
      {
        env: gitEnv(),
        extendEnv: false,
        encoding: 'buffer',
      },
    );
    tar = r.stdout;
  } catch {
    return false;
  }
  await execa('tar', ['-x', '-C', dest], { input: tar });
  return true;
}
