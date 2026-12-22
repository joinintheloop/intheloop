import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeBlock } from '../src/app/renderer/src/account-ready.js';
import { friendlyError } from '../src/app/shared/errors.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

// A new person's Mac is missing things (Claude Code, a funded key, Apple's tools). Each one is
// said plainly, and none leaves something half-made behind.
describe('first run', () => {
  it('takes a half-made loop away when making it fails, so the same name works on a retry', async () => {
    const home = tmp();
    const fail = () => Promise.reject(new Error('xcrun: error: invalid active developer path'));
    await expect(createProject('bakery', home, { seed: fail })).rejects.toThrow(/xcrun/);
    expect(existsSync(join(home, 'bakery'))).toBe(false);
    const store = await createProject('bakery', home);
    expect(existsSync(join(store.dir, 'plan.md'))).toBe(true);
  });

  it('names what still stands between this Mac and a meeting, in the order to fix it', () => {
    const base = { keyHint: '', loginLikely: false, claudeCode: true };
    expect(claudeBlock({ ...base, mode: 'api-key', claudeCode: false })).toBe('install');
    expect(claudeBlock({ ...base, mode: 'none', outdated: '2.1.144' })).toBe('update');
    expect(claudeBlock({ ...base, mode: 'none' })).toBe('connect');
    expect(claudeBlock({ ...base, mode: 'login' })).toBe('sign-in');
    expect(claudeBlock({ ...base, mode: 'login', loginLikely: true })).toBeNull();
    expect(claudeBlock({ ...base, mode: 'api-key' })).toBeNull();
  });

  it("says a Claude Code that's too old in plain words, from Claude Code's own error", () => {
    // Word for word from Claude Code 2.1.200 with the builder's model, 2026-12-22.
    const old = friendlyError(
      "API Error: 400 Claude Code 2.1.200 does not support this model; version 2.1.280 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.",
    );
    expect(old.kind).toBe('outdated');
    expect(old.line).toMatch(/too old.*Settings › Claude account/);
  });

  it('says an out-of-credit account in plain words, and points sign-in at Settings', () => {
    const credit = friendlyError(
      '400 {"type":"error","error":{"message":"Your credit balance is too low to access the Anthropic API."}}',
    );
    expect(credit.kind).toBe('billing');
    expect(credit.line).toMatch(/out of credit/);
    expect(friendlyError('401 unauthorized').line).toMatch(/Settings › Claude account/);
  });
});
