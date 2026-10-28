import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide, stopHook } from '../src/core/guards/hooks.js';
import { checkPath } from '../src/core/guards/paths.js';
import { readTrace } from '../src/core/trace/reader.js';
import { testTrace, tmp } from './helpers.js';

function project() {
  const base = tmp();
  const root = join(base, 'proj');
  mkdirSync(join(root, 'site'), { recursive: true });
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(join(root, 'plan.md'), '# Plan');
  writeFileSync(join(root, 'site/index.html'), '');
  mkdirSync(join(base, 'proj-evil'));
  mkdirSync(join(base, 'outside'));
  // A symlink inside site/ pointing out of the project.
  symlinkSync(join(base, 'outside'), join(root, 'site/escape'));
  return { base, root };
}

describe('checkPath', () => {
  const { base, root } = project();
  const cases: [string, 'read' | 'write', boolean][] = [
    ['site/index.html', 'write', true],
    ['site/new/page.html', 'write', true], // new file, new dir
    [join(root, 'site/styles.css'), 'write', true], // absolute inside
    ['plan.md', 'read', true],
    ['plan.md', 'write', false], // managed file
    ['CLAUDE.md', 'write', false],
    ['.claude/settings.json', 'write', false], // would let the agent add hooks
    ['.claude/settings.json', 'read', true],
    ['.git/config', 'read', false],
    ['.env', 'read', false],
    ['site/.env.local', 'read', false],
    ['runs/run_x.jsonl', 'write', false],
    ['../outside/x', 'read', false], // traversal
    ['site/../../outside/x', 'write', false],
    [join(base, 'proj-evil/x'), 'read', false], // prefix trick
    ['site/escape/x.html', 'write', false], // symlinked dir
    ['site/escape', 'read', false],
    ['/etc/passwd', 'read', false],
    ['site/a\0b', 'write', false],
    ['', 'read', false],
  ];
  it.each(cases)('%s (%s) → %s', (p, access, ok) => {
    expect(checkPath(root, p, access).ok).toBe(ok);
  });
  it('explains managed-file denials in terms of the right tool', () => {
    const v = checkPath(root, 'plan.md', 'write');
    expect(!v.ok && v.reason).toMatch(/mark_task/);
  });
});

describe('guard decide', () => {
  const { root } = project();
  const cfg = {
    role: 'builder',
    projectRoot: root,
    allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'mcp__builder__'],
  };
  const cases: [string, unknown, boolean][] = [
    ['Bash', { command: 'git push' }, false],
    ['WebFetch', { url: 'https://x' }, false],
    ['Agent', {}, false],
    ['mcp__host__capture_feedback', {}, false], // another role's tools
    ['mcp__builder__mark_task', { task_id: 'task_aaaaaa' }, true],
    ['Skill', { skill: 'site-quality' }, true],
    ['Glob', { pattern: 'site/**/*.html' }, true],
    ['Glob', { pattern: '/Users/**' }, false],
    ['Glob', { pattern: '../**/*' }, false],
    ['Glob', { pattern: '*.md', path: '/' }, false],
    ['Grep', { pattern: 'x', glob: '../../*' }, false],
    ['Grep', { pattern: 'password', path: '.git' }, false],
    ['Edit', { file_path: 'site/index.html' }, true],
    ['Write', { file_path: 'feedback.md' }, false],
  ];
  it.each(cases)('%s %j → %s', (tool, input, ok) => {
    expect(decide(cfg, tool, input).ok).toBe(ok);
  });
});

describe('stop hook', () => {
  it('blocks once with a reason, then lets the run end', async () => {
    const trace = testTrace();
    const hook = stopHook({ trace, check: async () => 'no commit yet' });
    const input = {
      hook_event_name: 'Stop',
      stop_hook_active: false,
      session_id: 's',
      cwd: '/',
      transcript_path: '',
    } as never;
    const signal = new AbortController().signal;
    expect(await hook(input, undefined, { signal })).toEqual({
      decision: 'block',
      reason: 'no commit yet',
    });
    expect(await hook(input, undefined, { signal })).toEqual({});
    expect(readTrace(trace.path).filter((e) => e.type === 'hook')).toHaveLength(1);
  });
  it('does nothing when the contract is met', async () => {
    const hook = stopHook({ trace: testTrace(), check: async () => undefined });
    expect(await hook({} as never, undefined, { signal: new AbortController().signal })).toEqual(
      {},
    );
  });
});
