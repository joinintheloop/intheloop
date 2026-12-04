// Checkpoints for Undo. Before Claude starts on a piece of feedback, the server records the
// project's files as a git tree; when Claude replies, it records them again. The difference is
// the change that feedback made, and Undo puts exactly those files back, only if nobody has
// changed them since.
//
// It never touches the person's branch, index, stash or working files except to restore on
// Undo: a snapshot is `git add -A` into a throwaway index file (copied from the real one, so
// unchanged files aren't read again) and `git write-tree`. That writes ordinary objects into the
// repository's object store, which git's own housekeeping removes in time. Files git ignores are
// not recorded, so they can't be undone. No git, or not a repository: no checkpoints.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function git(cwd, args, { env, encoding = 'utf8' } = {}) {
  return new Promise((done, fail) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0' },
        encoding,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 30_000,
      },
      (error, stdout) => (error ? fail(error) : done(stdout)),
    );
  });
}

export function checkpoints(cwd) {
  let root;
  const top = async () => {
    root ??= (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
    return root;
  };

  /** The project's files right now, as a tree id, or null without git. */
  async function snapshot() {
    let dir;
    try {
      dir = await top();
    } catch {
      return null;
    }
    const scratch = join(
      tmpdir(),
      `intheloop-index-${process.pid}-${randomBytes(4).toString('hex')}`,
    );
    try {
      const index = resolve(dir, (await git(dir, ['rev-parse', '--git-path', 'index'])).trim());
      if (existsSync(index)) copyFileSync(index, scratch);
      const env = { GIT_INDEX_FILE: scratch };
      await git(dir, ['add', '--all', '--', '.'], { env });
      return (await git(dir, ['write-tree'], { env })).trim();
    } catch {
      return null;
    } finally {
      rmSync(scratch, { force: true });
      rmSync(`${scratch}.lock`, { force: true });
    }
  }

  /** The files that differ between two trees, relative to the repository's top. */
  async function changed(before, after) {
    if (!before || !after || before === after) return [];
    const out = await git(await top(), [
      'diff-tree',
      '-r',
      '--no-renames',
      '--name-only',
      '-z',
      before,
      after,
    ]);
    return out.split('\0').filter(Boolean);
  }

  // path → { mode, sha } for those paths in a tree.
  async function entries(tree, paths) {
    const map = new Map();
    if (!paths.length) return map;
    const out = await git(await top(), ['ls-tree', '-z', '--full-tree', tree, '--', ...paths]);
    for (const line of out.split('\0').filter(Boolean)) {
      const match = /^(\d+) (\w+) (\w+)\t(.*)$/s.exec(line);
      if (match) map.set(match[4], { mode: match[1], sha: match[3] });
    }
    return map;
  }

  /**
   * Put the files a change touched back to how they were before it. Refuses, changing nothing,
   * when any of them has changed since the change was recorded.
   */
  async function restore(before, after, files) {
    const dir = await top();
    const now = await snapshot();
    if (!now) return { ok: false, reason: 'no-git' };
    const [was, then, current] = await Promise.all([
      entries(before, files),
      entries(after, files),
      entries(now, files),
    ]);
    // Content and mode: a later chmod counts as a change too.
    const same = (a, b) => a?.sha === b?.sha && a?.mode === b?.mode;
    const moved = files.filter((file) => !same(then.get(file), current.get(file)));
    if (moved.length) return { ok: false, reason: 'changed-since', files: moved };
    // Read everything first, so a failure here changes nothing on disk. `--filters` gives the
    // file as it was in the working tree (line endings, LFS and other filters), not the blob.
    const plan = [];
    try {
      for (const file of files) {
        const path = resolve(dir, file);
        // Never outside the repository, whatever a tree says.
        const inside = relative(dir, path);
        if (!inside || inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside))
          continue;
        const entry = was.get(file);
        if (!entry) {
          plan.push({ file, path, entry: null });
          continue;
        }
        const content =
          entry.mode === '120000'
            ? await git(dir, ['cat-file', 'blob', entry.sha], { encoding: 'buffer' })
            : await git(dir, ['cat-file', '--filters', `--path=${file}`, entry.sha], {
                encoding: 'buffer',
              });
        plan.push({ file, path, entry, content });
      }
    } catch {
      return { ok: false, reason: 'read-failed', files: [] };
    }
    // Then write each file beside itself and rename it into place, so a file is never left
    // half-written or missing.
    const failed = [];
    for (const { file, path, entry, content } of plan) {
      const temp = `${path}.loop-undo-${randomBytes(4).toString('hex')}`;
      try {
        if (!entry) {
          rmSync(path, { force: true });
          continue;
        }
        mkdirSync(dirname(path), { recursive: true });
        if (entry.mode === '120000') symlinkSync(content.toString('utf8'), temp);
        else writeFileSync(temp, content, { mode: entry.mode === '100755' ? 0o755 : 0o644 });
        renameSync(temp, path);
      } catch {
        rmSync(temp, { force: true });
        failed.push(file);
      }
    }
    return failed.length
      ? { ok: false, reason: 'write-failed', files: failed }
      : { ok: true, files };
  }

  return { snapshot, changed, restore, root: top };
}
