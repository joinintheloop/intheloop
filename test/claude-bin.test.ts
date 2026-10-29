import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCodeForRun, findClaudeCode } from '../src/core/runtime/claude-bin.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeClaude(home: string, rel: string): string {
  const p = join(home, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, '#!/bin/sh\necho 2.1.0\n');
  chmodSync(p, 0o755);
  return p;
}

describe("the person's own Claude Code (ADR-021)", () => {
  it('finds the native installer’s copy, then one on PATH, and skips files it can’t run', () => {
    const home = mkdtempSync(join(tmpdir(), 'inloop-claude-'));
    dirs.push(home);
    const env = { PATH: join(home, 'bin') };
    expect(findClaudeCode(env, home)).toBeUndefined();

    const onPath = fakeClaude(home, 'bin/claude');
    expect(findClaudeCode(env, home)).toBe(onPath);

    const native = fakeClaude(home, '.local/bin/claude');
    expect(findClaudeCode(env, home)).toBe(native);

    chmodSync(native, 0o644);
    expect(findClaudeCode(env, home)).toBe(onPath);
  });

  it('the packaged app refuses to run without it, and says how to install it', () => {
    const env = { INLOOP_OWN_CLAUDE: '1', PATH: '/nonexistent' };
    expect(() => claudeCodeForRun(env, '/nonexistent')).toThrow(
      /isn't installed.*claude\.ai\/install\.sh/,
    );
    // Development keeps using the copy the SDK package brings.
    expect(claudeCodeForRun({ PATH: '/nonexistent' })).toBeUndefined();
  });

  it('the packaged app no longer ships Claude Code and tells the runtime to find it', () => {
    const pkg = readFileSync('scripts/package-mac.sh', 'utf8');
    expect(pkg).not.toMatch(/claude-agent-sdk-darwin/);
    const swift = readFileSync('mac/Sources/InLoop/Service.swift', 'utf8');
    expect(swift).toMatch(/INLOOP_OWN_CLAUDE/);
    expect(swift).not.toMatch(/claude-agent-sdk-darwin/);
  });
});
