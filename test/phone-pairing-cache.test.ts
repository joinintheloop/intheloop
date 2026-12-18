import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addPhone, phoneFor, removePhone, updatePhone } from '../src/phone/pairing.js';
import { tmp } from './helpers.js';

vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>();
  return { ...real, readFileSync: vi.fn(real.readFileSync) };
});

/** #273: the bridge checks phone.json on every request, so phoneFor keeps a parsed copy. */
describe('phoneFor keeps phone.json parsed between requests', () => {
  const saved = process.env.INLOOP_HOME;
  let home = '';
  const reads = () =>
    vi.mocked(fs.readFileSync).mock.calls.filter(([p]) => String(p) === join(home, 'phone.json'))
      .length;

  beforeEach(() => {
    home = tmp();
    process.env.INLOOP_HOME = home;
    vi.mocked(fs.readFileSync).mockClear();
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('reads the file once while it is unchanged', () => {
    const { secret } = addPhone('Cached');
    vi.mocked(fs.readFileSync).mockClear();
    for (let i = 0; i < 20; i++) expect(phoneFor(secret)?.name).toBe('Cached');
    expect(phoneFor('wrong')).toBeUndefined();
    expect(reads()).toBe(1);
  });

  it('forgets an unpaired phone on the very next request', () => {
    const phone = addPhone('Leaving');
    expect(phoneFor(phone.secret)?.id).toBe(phone.id);
    removePhone(phone.id);
    expect(phoneFor(phone.secret)).toBeUndefined();
  });

  it('sees a change made here, such as a pairing finished', () => {
    const phone = addPhone('New', { pending: true });
    expect(phoneFor(phone.secret)?.pending).toBe(true);
    updatePhone(phone.id, { pending: false });
    expect(phoneFor(phone.secret)?.pending).toBeUndefined();
  });

  it('sees phone.json rewritten by another process', () => {
    const phone = addPhone('Elsewhere');
    expect(phoneFor(phone.secret)?.id).toBe(phone.id);
    // `inloop phone --unpair` then a new pairing in a terminal, written without this module: a
    // record of the same length, so only the file's change times say it moved.
    const path = join(home, 'phone.json');
    const before = fs.statSync(path).size;
    const other = { ...phone, secret: 'x'.repeat(phone.secret.length) };
    fs.writeFileSync(path, `${JSON.stringify({ phones: [other] }, null, 2)}\n`, { mode: 0o600 });
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(path, later, later);
    expect(fs.statSync(path).size).toBe(before);
    expect(phoneFor(phone.secret)).toBeUndefined();
    expect(phoneFor(other.secret)?.id).toBe(phone.id);
  });

  it('answers nothing when phone.json is gone', () => {
    const phone = addPhone('Gone');
    expect(phoneFor(phone.secret)?.id).toBe(phone.id);
    fs.rmSync(join(home, 'phone.json'));
    expect(phoneFor(phone.secret)).toBeUndefined();
  });

  it('hands out a copy, so a caller cannot change what later requests are checked against', () => {
    const phone = addPhone('Steady');
    const got = phoneFor(phone.secret)!;
    got.secret = 'changed';
    got.name = 'Changed';
    expect(phoneFor(phone.secret)?.name).toBe('Steady');
  });
});
