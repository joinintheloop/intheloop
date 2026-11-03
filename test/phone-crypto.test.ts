import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inviteParams, keys, parseInvite } from '../src/phone/cloud-model.js';
import {
  deriveKey,
  isSealed,
  newKey,
  open,
  openBytes,
  SealError,
  seal,
} from '../src/phone/crypto.js';
import { hkdfVectors, rejectVectors, sealVectors } from '../src/phone/crypto-vectors.js';

const vectorFile = (name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', 'ios', 'Fixtures', 'crypto', `${name}.json`),
      'utf8',
    ),
  );
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SealError);
    return (err as SealError).reason;
  }
  return 'opened';
};

describe('Connect crypto (ADR-041)', () => {
  const key = newKey();
  const path = 'users/U1/macs/M1/snapshots/home';

  it('round-trips, with a fresh nonce every seal', () => {
    const a = seal(key, path, { p: 'snapshot', e: 1, r: 5 }, { hello: 'world' });
    const b = seal(key, path, { p: 'snapshot', e: 1, r: 5 }, { hello: 'world' });
    expect(a.n).not.toBe(b.n);
    expect(a.c).not.toBe(b.c);
    expect(isSealed(a)).toBe(true);
    expect(open(key, path, a, { p: 'snapshot', e: 1, minRev: 5 })).toEqual({ hello: 'world' });
  });

  it('fails closed: tamper, wrong path, wrong key, edited header, replayed revision, expiry', () => {
    const s = seal(key, path, { p: 'snapshot', e: 1, r: 9, x: 2_000 }, { n: 1 });
    const flipped = Buffer.from(s.c, 'base64');
    flipped[3] = flipped[3]! ^ 0x80;
    expect(
      reason(() => open(key, path, { ...s, c: flipped.toString('base64') }, { p: 'snapshot' })),
    ).toBe('authentication failed');
    expect(reason(() => open(key, `${path}x`, s, { p: 'snapshot' }))).toBe('authentication failed');
    expect(reason(() => open(newKey(), path, s, { p: 'snapshot' }))).toBe('authentication failed');
    expect(reason(() => open(key, path, { ...s, r: 10 }, { p: 'snapshot' }))).toBe(
      'authentication failed',
    );
    expect(reason(() => open(key, path, s, { p: 'snapshot', minRev: 10 }))).toBe('rolled back');
    expect(reason(() => open(key, path, s, { p: 'command' }))).toBe('wrong purpose');
    expect(reason(() => open(key, path, s, { p: 'snapshot', now: 2_001 }))).toBe('expired');
    expect(open(key, path, s, { p: 'snapshot', now: 2_000 })).toEqual({ n: 1 });
    for (const junk of [null, 'x', 42, {}, { ...s, v: 2 }, { ...s, n: 'short' }, { ...s, c: '' }])
      expect(reason(() => openBytes(key, path, junk, { p: 'snapshot' }))).toBe('malformed');
    expect(reason(() => open(Buffer.alloc(16), path, s, { p: 'snapshot' }))).toBe('bad key');
  });

  it('separates keys by purpose and context', () => {
    const root = newKey();
    const k = (p: Parameters<typeof deriveKey>[1], c: (string | number)[]) =>
      deriveKey(root, p, c).toString('hex');
    const all = [
      k('claim', ['U', 'M', 'I']),
      k('wrap', ['U', 'M', 'P']),
      k('command', ['U', 'M', 'P']),
      k('receipt', ['U', 'M', 'P']),
      k('command', ['U', 'M', 'Q']),
      k('snapshot', ['U', 'M', 1]),
      k('snapshot', ['U', 'M', 2]),
    ];
    expect(new Set(all).size).toBe(all.length);
    // A context part can't smuggle a separator.
    expect(() => deriveKey(root, 'claim', ['U|M', 'I'])).toThrow(SealError);
  });

  it('a phone command sealed for one phone does not open as another phone', () => {
    const pair = newKey();
    const s = seal(keys.command(pair, 'U', 'M', 'P'), 'a/b', { p: 'command' }, { ok: 1 });
    expect(reason(() => open(keys.command(pair, 'U', 'M', 'Q'), 'a/b', s, { p: 'command' }))).toBe(
      'authentication failed',
    );
  });

  it('carries the invite in the pairing link and rejects a mangled one', () => {
    const inv = {
      owner: 'U1',
      mac: 'M1',
      invite: 'I'.repeat(43),
      pairKey: newKey(),
      expiresAt: 123,
    };
    const link = `inloop://pair?${new URLSearchParams({ mac: 'x', ...inviteParams(inv) })}`;
    expect(parseInvite(link)).toEqual(inv);
    expect(parseInvite(link.replace(/ck=[^&]+/, 'ck=short'))).toBeNull();
    expect(parseInvite('inloop://pair?mac=x')).toBeNull();
  });

  it('matches the shared vectors in ios/Fixtures/crypto, which are current', () => {
    expect(vectorFile('hkdf'), 'run npx tsx scripts/crypto-vectors.ts').toEqual(hkdfVectors());
    expect(vectorFile('seal')).toEqual(sealVectors());
    expect(vectorFile('reject')).toEqual(rejectVectors());
    for (const v of sealVectors()) {
      const k = Buffer.from(v.key, 'hex');
      expect(deriveKey(Buffer.from(v.root, 'hex'), v.purpose, v.context).toString('hex')).toBe(
        v.key,
      );
      expect(openBytes(k, v.path, v.sealed, { p: v.purpose }).toString('utf8')).toBe(v.plaintext);
    }
    for (const v of rejectVectors())
      expect(
        reason(() => openBytes(Buffer.from(v.key, 'hex'), v.path, v.sealed, v.expect)),
        v.name,
      ).toBe(v.reason);
  });
});
