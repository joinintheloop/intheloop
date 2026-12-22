import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tmp } from './helpers.js';

// scripts/export-public.sh makes the fresh-history copy for path B of docs/FLIP.md. What must
// stay true: it refuses to run inside a checkout or into one, it never pushes, and its checks
// fail when something private is left. The end-to-end cases need git-filter-repo and gitleaks
// (brew), so a machine without them skips those.
const root = join(import.meta.dirname, '..');
const script = join(root, 'scripts/export-public.sh');
const lib = join(root, 'scripts/export-public');
const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const tools = has('git-filter-repo') && has('gitleaks') && has('python3');

function run(cwd: string, args: string[]) {
  const r = spawnSync(script, args, { cwd, encoding: 'utf8', env: { ...process.env } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const identity = ['--name', 'Test Publisher', '--email', 'noreply@example.invalid'];

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
  });
}

/** A source repository with a personal author, a private phrase, old owner notes and "#3". */
function source(): string {
  const d = tmp('export-src-');
  git(d, 'init', '-q', '-b', 'main');
  mkdirSync(join(d, 'docs/brain'), { recursive: true });
  const commit = (msg: string) => {
    git(d, 'add', '-A');
    git(
      d,
      '-c',
      'user.name=Pat Person',
      '-c',
      'user.email=pat@personal-mail.com',
      'commit',
      '-q',
      '-m',
      msg,
    );
  };
  writeFileSync(join(d, 'README.md'), 'A tool. Built for the hush hush plan.\n');
  writeFileSync(join(d, 'docs/brain/owner-notes.md'), 'I live somewhere very particular indeed.\n');
  commit('First (#3)\n\nCo-authored-by: Pat Person <pat@personal-mail.com>');
  writeFileSync(join(d, 'README.md'), 'A tool. Built as a showcase.\n');
  writeFileSync(join(d, 'docs/brain/owner-notes.md'), 'The notes moved to a private repo.\n');
  // GitHub's squash merges credit the account's display name beside its no-reply address.
  commit(
    'Reword and move the notes\n\nClaude-Session: https://claude.ai/code/session_1\nClaude-Session:\n https://claude.ai/code/session_2\n\nCo-authored-by: Pat Q Person <noreply@example.invalid>\nCo-authored-by: Pat Person <noreply@anthropic.com>\nReviewed-by: Pat\n Signed-off-by: Pat <pat@users.noreply.github.com>\nCo-authored-by: Claude <noreply@anthropic.com>',
  );
  return d;
}

/** Runs the home path check on a folder, or on the given files in it. */
function homePaths(dir: string, files: string[] = []) {
  const r = spawnSync('python3', ['-I', '-B', join(lib, 'home_paths.py'), dir, ...files], {
    encoding: 'utf8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function maps(replace: string): string {
  const d = tmp('export-maps-');
  writeFileSync(join(d, 'replace.txt'), replace);
  writeFileSync(join(d, 'messages.txt'), '');
  writeFileSync(join(d, 'forbidden.txt'), 'hush hush\n');
  writeFileSync(join(d, 'forbidden-case.txt'), '');
  writeFileSync(join(d, 'emails-allowed.txt'), '');
  return d;
}

describe('the public export (scripts/export-public.sh)', () => {
  it('refuses to run inside a checkout, and writes nothing', () => {
    const out = join(tmp('export-out-'), 'x');
    const r = run(root, [...identity, '--out', out, '--maps', maps('')]);
    expect(r.status).toBe(2);
    expect(r.out).toContain('refusing to run inside a git checkout');
    expect(existsSync(out)).toBe(false);
  });

  it('refuses an --out inside a git repository, and a personal email', () => {
    const outside = tmp('export-cwd-');
    const r = run(outside, [...identity, '--out', join(root, 'export-test')]);
    expect(r.status).toBe(2);
    expect(r.out).toContain('--out must be outside any git repository');
    expect(existsSync(join(root, 'export-test'))).toBe(false);
    const e = run(outside, ['--name', 'X', '--email', 'someone@gmail.com']);
    expect(e.status).toBe(2);
    expect(e.out).toContain('no-reply');
  });

  it('has no command that pushes, creates a repository or adds a remote', () => {
    for (const f of [
      script,
      join(lib, 'rewrite.py'),
      join(lib, 'verify.py'),
      join(lib, 'maps.py'),
      join(lib, 'home_paths.py'),
    ]) {
      const code = readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => !/^\s*#/.test(l));
      for (const line of code) {
        expect(line, f).not.toMatch(
          /\bgit\s+(-\S+\s+\S+\s+)*push\b|--push\b|\bremote\s+add\b|\bgh\s+(repo|api)\b/,
        );
      }
    }
  });

  it.skipIf(!tools)(
    'rewrites a small repository, leaves no remote, and its checks pass',
    () => {
      const cwd = tmp('export-cwd-');
      const out = join(cwd, 'export');
      const r = run(cwd, [
        ...identity,
        '--out',
        out,
        '--source',
        source(),
        '--slug',
        'test/repo',
        '--home-user',
        'nobody-here',
        '--maps',
        maps('Built for the hush hush plan.==>Built as a showcase.\n'),
      ]);
      expect(r.out).toContain('ALL CHECKS PASSED');
      expect(r.status).toBe(0);
      expect(git(out, 'remote').trim()).toBe('');
      const messages = git(out, 'log', '--format=%B');
      expect(messages).not.toMatch(/Pat|Claude-Session|claude\.ai/);
      expect(messages).toContain('Co-authored-by: Claude <noreply@anthropic.com>');
      expect(git(out, 'for-each-ref', '--format=%(refname)').trim()).toBe('refs/heads/main');
      expect(statSync(join(out, '.git/hooks/pre-push')).mode & 0o111).toBeTruthy();
      expect(new Set(git(out, 'log', '--format=%an <%ae>%n%cn <%ce>').trim().split('\n'))).toEqual(
        new Set(['Test Publisher <noreply@example.invalid>']),
      );
      const first = git(out, 'log', '--reverse', '--format=%B').split('\n');
      expect(first[0]).toBe('First (old issue 3)');
      // every trailer left names Claude and nobody else
      for (const t of messages.match(/^[\w-]+-by:.*$/gim) ?? [])
        expect(t).toBe('Co-authored-by: Claude <noreply@anthropic.com>');
      // the notes' old version is gone from history; the pointer stays
      expect(
        git(out, 'log', '--format=%h', '--', 'docs/brain/owner-notes.md').trim().split('\n'),
      ).toHaveLength(1);
      expect(git(out, 'show', 'main:README.md')).toBe('A tool. Built as a showcase.\n');
    },
    60_000,
  );

  it.skipIf(!tools)(
    'fails when a private phrase is left in history',
    () => {
      const cwd = tmp('export-cwd-');
      const r = run(cwd, [
        ...identity,
        '--out',
        join(cwd, 'export'),
        '--source',
        source(),
        '--slug',
        'test/repo',
        '--home-user',
        'nobody-here',
        '--maps',
        maps(''),
      ]);
      expect(r.status).toBe(1);
      expect(r.out).toContain('FAIL  no forbidden phrase');
      expect(r.out).not.toContain('hush hush');
    },
    60_000,
  );
});

describe('the home folder path check (scripts/export-public/home_paths.py)', () => {
  // built at run time, so this file doesn't trip the repository-wide case below
  const home = ['', 'Users', 'quinn'].join('/');

  it.skipIf(!has('python3'))('flags a real account name, by file and line only', () => {
    const d = tmp('home-paths-');
    mkdirSync(join(d, 'docs'));
    writeFileSync(join(d, 'docs/session.txt'), `ok\nRead {"file_path": "${home}/site/a.tsx"}\n`);
    writeFileSync(join(d, 'fine.md'), '~/site, /Users/sam/x, /Users/you/crumb, /Users/me/a\n');
    const r = homePaths(d);
    expect(r.status).toBe(1);
    expect(r.out).toContain('docs/session.txt:2');
    expect(r.out).not.toContain('quinn');
    expect(r.out).not.toContain('fine.md');
  });

  it.skipIf(!has('python3'))('passes on placeholders and ~/', () => {
    const d = tmp('home-paths-');
    writeFileSync(join(d, 'fine.md'), '~/site, /Users/sam/x, /Users/NAME becomes /Users/sam\n');
    expect(homePaths(d).status).toBe(0);
  });

  it.skipIf(!has('python3'))("finds none in this repository's tracked files", () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
    const r = homePaths(root, files);
    expect(r.out).toBe('');
    expect(r.status).toBe(0);
  });

  it.skipIf(!tools)(
    'makes the export fail when main has one',
    () => {
      const src = tmp('export-src-');
      git(src, 'init', '-q', '-b', 'main');
      mkdirSync(join(src, 'docs/brain'), { recursive: true });
      writeFileSync(join(src, 'docs/brain/owner-notes.md'), 'The notes moved.\n');
      writeFileSync(join(src, 'session.txt'), `Edit {"file_path": "${home}/site/a.tsx"}\n`);
      git(src, 'add', '-A');
      git(src, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'One');
      const cwd = tmp('export-cwd-');
      const r = run(cwd, [
        ...identity,
        '--out',
        join(cwd, 'export'),
        '--source',
        src,
        '--slug',
        'test/repo',
        '--home-user',
        'nobody-here',
        '--maps',
        maps(''),
      ]);
      expect(r.status).toBe(1);
      expect(r.out).toContain('FAIL  no home folder path');
      expect(r.out).toContain('session.txt:1');
    },
    60_000,
  );
});
