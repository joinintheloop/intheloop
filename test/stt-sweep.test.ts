import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepStaleSttDirs } from '../src/core/voice/providers.js';

describe('sweepStaleSttDirs', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'inloop-sweep-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const make = (name: string, ageMs: number) => {
    const p = join(dir, name);
    mkdirSync(p);
    const t = new Date(Date.now() - ageMs);
    utimesSync(p, t, t);
    return p;
  };

  it('removes old inloop-stt folders and leaves recent and unrelated ones', () => {
    const old = make('inloop-stt-old', 2 * 60 * 60 * 1000);
    const fresh = make('inloop-stt-fresh', 60 * 1000);
    const other = make('something-else', 2 * 60 * 60 * 1000);
    sweepStaleSttDirs(dir);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it('never throws when the directory is missing', () => {
    expect(() => sweepStaleSttDirs(join(dir, 'nope'))).not.toThrow();
  });
});
