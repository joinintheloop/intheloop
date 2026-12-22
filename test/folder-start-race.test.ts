import { realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileText } from '../src/core/pastwork/file-text.js';
import { tmp } from './helpers.js';

/** Runs once, right before the reader resolves or opens the file: another program's bad timing. */
const swap = vi.hoisted(() => ({ before: '' as '' | 'realpath' | 'open', now: () => {} }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const hooked =
    <A extends unknown[], R>(name: string, fn: (...a: A) => R) =>
    (...a: A): R => {
      if (swap.before === name) {
        swap.before = '';
        swap.now();
      }
      return fn(...a);
    };
  return {
    ...real,
    realpath: hooked('realpath', real.realpath as (p: string) => Promise<string>),
    open: hooked('open', real.open),
  };
});
afterEach(() => {
  swap.before = '';
});

/** A folder with a plan and a file of keys; "plan.md" is what gets swapped. */
function folder(name = 'plan.md') {
  const dir = realpathSync(tmp());
  const plan = join(dir, name);
  writeFileSync(plan, 'Open in spring');
  writeFileSync(join(dir, '.env'), 'the shop floor code is swordfish');
  return { dir, plan, read: () => readFileText(plan, 1000, { dir, base: dir }) };
}

describe('a file swapped while it is being opened', () => {
  it('reads it when nothing happens', async () => {
    expect(await folder().read()).toMatchObject({ text: 'Open in spring' });
  });

  it('a link to .env, made after the check for links, is left alone', async () => {
    const f = folder();
    swap.before = 'realpath';
    swap.now = () => {
      rmSync(f.plan);
      symlinkSync(join(f.dir, '.env'), f.plan);
    };
    expect(await f.read()).toEqual({ skipped: 'may hold passwords or keys', left: true });
  });

  it.each(['plan.md', 'plan.rtf'])(
    'another file put in the place of %s is not read',
    async (name) => {
      const f = folder(name);
      swap.before = 'open';
      swap.now = () => renameSync(join(f.dir, '.env'), f.plan);
      expect(await f.read()).toEqual({ skipped: 'changed since the folder was looked at' });
    },
  );

  it('a link put there at the last moment is not followed', async () => {
    const f = folder();
    swap.before = 'open';
    swap.now = () => {
      rmSync(f.plan);
      symlinkSync(join(f.dir, '.env'), f.plan);
    };
    expect(await f.read()).toEqual({ skipped: 'a link to somewhere else' });
  });

  it('a link out of the folder is outside it', async () => {
    const f = folder();
    const out = join(realpathSync(tmp()), 'diary.md');
    writeFileSync(out, 'dear diary');
    swap.before = 'realpath';
    swap.now = () => {
      rmSync(f.plan);
      symlinkSync(out, f.plan);
    };
    expect(await f.read()).toEqual({ skipped: 'outside the folder you picked' });
  });

  it('a file that is not the one seen in the look is not read', async () => {
    const f = folder();
    const r = await readFileText(
      f.plan,
      1000,
      { dir: f.dir, base: f.dir },
      { seen: { dev: 1, ino: 2 } },
    );
    expect(r).toEqual({ skipped: 'changed since the folder was looked at' });
  });
});
