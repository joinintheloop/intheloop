import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The public site's words (web/*.html, listed in .copy-check.json) pass the owner's shared copy check
// (~/jack-os/bin/copy-check, standard ~/jack-os/standards/voice.md): no em dashes, stock phrases or AI shapes.
// The checker lives in the owner's setup, not this repo, so a machine without it skips this test.
const bin = process.env.COPY_CHECK ?? join(homedir(), 'jack-os/bin/copy-check');
const root = join(import.meta.dirname, '..');

describe('public site copy', () => {
  it.skipIf(!existsSync(bin))('passes the shared copy check', () => {
    let out: string;
    try {
      out = execFileSync(bin, ['--json'], { cwd: root, encoding: 'utf8' });
    } catch (e) {
      const err = e as { status?: number; stdout?: string };
      if (err.status !== 1 || !err.stdout) throw e;
      out = err.stdout;
    }
    const r = JSON.parse(out) as {
      files: number;
      errors: { file: string; line: number; rule: string; excerpt: string }[];
    };
    expect(r.files).toBeGreaterThan(3);
    expect(r.errors.map((f) => `${f.file}:${f.line}: ${f.rule}: ${f.excerpt}`)).toEqual([]);
  });
});
