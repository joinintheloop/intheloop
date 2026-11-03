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

/**
 * Who commits in a loop: the app's builder identity, or in a shared loop (ADR-091) the person at
 * this Mac ("Jack (via In the Loop)") with trailers naming them and their Mac. Set by
 * `src/core/sharing/` only while shared loops are on; a loop on one Mac never gets one.
 */
export interface CommitIdentity {
  name: string;
  email: string;
  trailers: Record<string, string>;
}
let identityFor: ((dir: string) => CommitIdentity | undefined) | undefined;
export function setCommitIdentity(
  fn: ((dir: string) => CommitIdentity | undefined) | undefined,
): void {
  identityFor = fn;
}

/** Who's writing in this loop, in a shared loop: their person id, for `who=` on items. */
export function authorIn(dir: string): string | undefined {
  return identityFor?.(dir)?.trailers['InLoop-By'];
}

function identityEnv(dir: string): Record<string, string> {
  const id = identityFor?.(dir);
  if (!id) return {};
  return {
    GIT_AUTHOR_NAME: id.name,
    GIT_AUTHOR_EMAIL: id.email,
    GIT_COMMITTER_NAME: id.name,
    GIT_COMMITTER_EMAIL: id.email,
  };
}

async function git(dir: string, args: string[]): Promise<string> {
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  const { stdout } = await execa('git', [...config, '-C', dir, ...args], {
    env: { ...gitEnv(), ...identityEnv(dir) },
    extendEnv: false,
  });
  return stdout.trim();
}

/** The same, with `input` on stdin (a patch for `git apply`). */
async function gitWith(dir: string, args: string[], input: string): Promise<string> {
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  const { stdout } = await execa('git', [...config, '-C', dir, ...args], {
    env: { ...gitEnv(), ...identityEnv(dir) },
    extendEnv: false,
    input,
  });
  return stdout.trim();
}

/**
 * App-owned git for shared loops (ADR-091): the same safe config and scrubbed env, plus `env`
 * (an index file, a commit's dates, the GitHub token as env-only config so it never shows in
 * `ps`), `input` on stdin, and the exit code instead of a throw when `allowFail`.
 */
export async function runGit(
  dir: string,
  args: string[],
  opts: { env?: Record<string, string>; input?: string; allowFail?: boolean; raw?: boolean } = {},
): Promise<{ stdout: string; exitCode: number; stderr: string }> {
  const config = [...SAFE_CONFIG, 'protocol.ext.allow=never'].flatMap((c) => ['-c', c]);
  const r = await execa('git', [...config, '-C', dir, ...args], {
    env: { ...gitEnv(), ...identityEnv(dir), ...opts.env },
    extendEnv: false,
    reject: !opts.allowFail,
    stripFinalNewline: !opts.raw,
    ...(opts.input !== undefined && { input: opts.input }),
  });
  return {
    stdout: opts.raw ? String(r.stdout) : String(r.stdout).trim(),
    stderr: String(r.stderr ?? ''),
    exitCode: r.exitCode ?? 0,
  };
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
/**
 * One writer of a repo's index at a time, within this process: a builder's commit and a shared
 * loop's sync (ADR-091) would otherwise race for git's `index.lock`.
 */
const repoLocks = new Map<string, Promise<unknown>>();
export function withRepoLock<T>(dir: string, job: () => Promise<T>): Promise<T> {
  const prev = repoLocks.get(dir) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(job);
  repoLocks.set(dir, next);
  void next
    .finally(() => {
      if (repoLocks.get(dir) === next) repoLocks.delete(dir);
    })
    .catch(() => undefined);
  return next;
}

export function commit(
  dir: string,
  message: string,
  trailers: Record<string, string>,
  paths: string[] = ['.'],
): Promise<string | undefined> {
  return withRepoLock(dir, () => commitNow(dir, message, trailers, paths));
}

async function commitNow(
  dir: string,
  message: string,
  trailers: Record<string, string>,
  paths: string[],
): Promise<string | undefined> {
  await git(dir, ['add', '-A', '--', ...paths]);
  const staged = await git(dir, ['diff', '--cached', '--name-only', '--', ...paths]);
  if (!staged) return undefined;
  const t = formatTrailers({ ...trailers, ...identityFor?.(dir)?.trailers });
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

export async function commitsSince(dir: string, since?: string, until = 'HEAD'): Promise<string[]> {
  const log = async (range: string[]) => {
    const out = await git(dir, ['log', '--format=%H %s', ...range]);
    return out ? out.split('\n') : [];
  };
  if (!since) return log(['-n', '20', until]);
  try {
    return await log([`${since}..${until}`]);
  } catch {
    // The commit isn't in this repo (a copied snapshot, or rewritten history): show recent work.
    return log(['-n', '20']);
  }
}

/** A commit as the phone's minutes list it. */
export interface LoggedCommit {
  sha: string;
  /** Commit time, ms since the epoch. */
  at: number;
  subject: string;
  /** The builder run that made it (`InLoop-Run`), if any. */
  run?: string;
  /** The meeting it closed (`InLoop-Meeting`), if it was a meeting's own commit. */
  meeting?: string;
}

/** The newest `max` commits, with the two trailers the minutes need, in one git call. */
export async function commitLog(dir: string, max = 300): Promise<LoggedCommit[]> {
  const n = String(Math.min(Math.max(Math.floor(max), 1), 1000));
  const fmt =
    '%H%x1f%ct%x1f%s%x1f%(trailers:key=InLoop-Run,valueonly,separator=%x2C)%x1f%(trailers:key=InLoop-Meeting,valueonly,separator=%x2C)%x1e';
  let out: string;
  try {
    out = await git(dir, ['log', '-n', n, `--format=${fmt}`]);
  } catch {
    return []; // no commits yet, or not a repo
  }
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', ct = '0', subject = '', run = '', meeting = ''] = r.split('\x1f');
      return {
        sha,
        at: Number(ct) * 1000,
        subject,
        ...(run.trim() && { run: run.trim() }),
        ...(meeting.trim() && { meeting: meeting.trim() }),
      };
    });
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

/**
 * A file as it was at commit `sha`, or undefined if it didn't exist then. Read from the object
 * store, so the working tree is untouched.
 */
export async function fileAt(dir: string, sha: string, path: string): Promise<string | undefined> {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  if (!path || path.startsWith('-') || path.includes('..')) return undefined;
  try {
    return await git(dir, ['show', `${sha}:${path}`]);
  } catch {
    return undefined;
  }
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

/** A revision the app may hand git: a sha, HEAD, or either's parent. Never anything git reads as an option. */
const REV = /^([0-9a-f]{7,40}|HEAD)\^?$/;

/**
 * Undoes what changed from `from` to `to` under `paths`, on the working tree as it is now: the
 * change is applied in reverse, so later work elsewhere in the same files survives (#29, put it
 * back). Nothing is committed and history is never rewritten; the caller commits the result as a
 * new version. `empty`: nothing changed there; `conflict`: those lines have changed again since,
 * and nothing was touched; `undone`: it's already undone.
 */
export async function reverseChange(
  dir: string,
  from: string,
  to: string,
  paths: string[],
): Promise<{ files: string[] } | { empty: true } | { conflict: true } | { undone: true }> {
  if (!REV.test(from) || !REV.test(to)) throw new Error(`not a revision: ${from}..${to}`);
  const range = [`${from}^{commit}`, `${to}^{commit}`];
  const names = await git(dir, ['diff', '--name-only', '--no-renames', ...range, '--', ...paths]);
  if (!names) return { empty: true };
  // Read raw: trimming could cut a blank context line's single space off the last hunk.
  const config = SAFE_CONFIG.flatMap((c) => ['-c', c]);
  const { stdout: patch } = await execa(
    'git',
    [
      ...config,
      '-C',
      dir,
      'diff',
      '--binary',
      '--full-index',
      '--no-renames',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      ...range,
      '--',
      ...paths,
    ],
    { env: gitEnv(), extendEnv: false, stripFinalNewline: false },
  );
  const input = patch.endsWith('\n') ? patch : `${patch}\n`;
  try {
    await gitWith(dir, ['apply', '-R', '--check', '--whitespace=nowarn', '-'], input);
  } catch {
    // Already undone (it applies forwards again): say so, rather than "built on since".
    const again = await gitWith(dir, ['apply', '--check', '--whitespace=nowarn', '-'], input).then(
      () => true,
      () => false,
    );
    return again ? { undone: true } : { conflict: true };
  }
  await gitWith(dir, ['apply', '-R', '--whitespace=nowarn', '-'], input);
  return { files: names.split('\n').filter(Boolean) };
}
