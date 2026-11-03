import { aadFor, deriveKey, hkdfInfo, type Purpose, type Sealed, sealWithNonce } from './crypto.js';

/**
 * Shared test vectors for Connect's crypto (ADR-041), written to `ios/Fixtures/crypto/` by
 * `scripts/crypto-vectors.ts`. The Swift `EnvelopeCrypto` must derive the same keys and open
 * the same blobs, and refuse every `reject` case. Fixed keys and nonces: vectors only.
 */

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const bytes = (start: number) =>
  Buffer.from(Array.from({ length: 32 }, (_, i) => (start + i) & 0xff));
const nonce = (start: number) =>
  Buffer.from(Array.from({ length: 12 }, (_, i) => (start + i * 7) & 0xff));

const U = 'macUidAbc123';
const M = '0123456789abcdef01234567';
const P = 'phoneUidXyz789';
const I = `inv_${'A'.repeat(39)}`;

export interface HkdfVector {
  root: string;
  purpose: Purpose;
  context: string[];
  info: string;
  key: string;
}

export interface SealVector {
  name: string;
  /** The root key the subkey came from, and how (so Swift exercises HKDF too). */
  root: string;
  purpose: Purpose;
  context: string[];
  key: string;
  path: string;
  nonce: string;
  /** The exact plaintext bytes, as UTF-8 text (JSON). */
  plaintext: string;
  aad: string;
  sealed: Sealed;
}

export interface RejectVector {
  name: string;
  key: string;
  path: string;
  sealed: Sealed;
  expect: { p: Purpose; e?: number; minRev?: number; now?: number };
  /** Why it must fail (SealError.reason on the Mac). */
  reason: string;
}

export function hkdfVectors(): HkdfVector[] {
  const cases: [number, Purpose, (string | number)[]][] = [
    [0x00, 'claim', [U, M, I]],
    [0x10, 'wrap', [U, M, P]],
    [0x20, 'command', [U, M, P]],
    [0x30, 'receipt', [U, M, P]],
    [0x40, 'snapshot', [U, M, 1]],
    [0x40, 'snapshot', [U, M, 2]],
    [0x50, 'events', [U, M, 7]],
    [0x60, 'meeting', [U, M, 1]],
    [0x70, 'label', [U, M, 1]],
  ];
  return cases.map(([start, purpose, context]) => ({
    root: hex(bytes(start)),
    purpose,
    context: context.map(String),
    info: hkdfInfo(purpose, context),
    key: hex(deriveKey(bytes(start), purpose, context)),
  }));
}

function sealCase(
  name: string,
  start: number,
  purpose: Purpose,
  context: (string | number)[],
  path: string,
  header: { e?: number; r?: number; x?: number },
  payload: unknown,
  n: number,
): SealVector {
  const root = bytes(start);
  const key = deriveKey(root, purpose, context);
  const sealed = sealWithNonce(key, path, { p: purpose, ...header }, payload, nonce(n));
  return {
    name,
    root: hex(root),
    purpose,
    context: context.map(String),
    key: hex(key),
    path,
    nonce: hex(nonce(n)),
    plaintext: JSON.stringify(payload),
    aad: aadFor(path, sealed).toString('utf8'),
    sealed,
  };
}

export function sealVectors(): SealVector[] {
  const B = `users/${U}/macs/${M}`;
  return [
    sealCase(
      'claim',
      0x00,
      'claim',
      [U, M, I],
      `pairings/${I}/claims/${P}`,
      { x: 1_793_000_000_000 },
      {
        uid: P,
        owner: U,
        mac: M,
        invite: I,
        challenge: 'Q2hhbGxlbmdlMTIzNDU2',
        label: "Jack's iPhone",
        at: 1_792_999_400_000,
      },
      1,
    ),
    sealCase(
      'wrap',
      0x10,
      'wrap',
      [U, M, P],
      `${B}/devices/${P}/keys/1`,
      { e: 1 },
      {
        epoch: 1,
        key: 'QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8',
        challenge: 'Q2hhbGxlbmdlMTIzNDU2',
        mac: "Jack's Mac mini",
      },
      2,
    ),
    sealCase(
      'command',
      0x20,
      'command',
      [U, M, P],
      `${B}/mailbox/${P}/commands/0mh0r2k00-00112233445566778899`,
      { e: 1, x: 1_795_000_000_000 },
      {
        v: 2,
        id: '0mh0r2k00-00112233445566778899',
        ts: 1_792_999_400_000,
        from: 'phone',
        body: {
          kind: 'call',
          method: 'work:note',
          args: ['crumb', 'Make the button green. ✓ «ok»'],
        },
      },
      3,
    ),
    sealCase(
      'snapshot',
      0x40,
      'snapshot',
      [U, M, 1],
      `${B}/snapshots/home`,
      { e: 1, r: 1_792_999_400_123 },
      {
        v: 2,
        id: 'snap',
        ts: 1,
        from: 'mac',
        body: { kind: 'snapshot', name: 'home', rev: 3, data: { loops: [] } },
      },
      4,
    ),
    sealCase(
      'empty-object',
      0x50,
      'events',
      [U, M, 7],
      `${B}/meetings/abc/events/00000000`,
      { e: 7, r: 0, x: 1 },
      {},
      5,
    ),
  ];
}

export function rejectVectors(): RejectVector[] {
  const [claim, , command, snapshot] = sealVectors() as [
    SealVector,
    SealVector,
    SealVector,
    SealVector,
  ];
  const flip = (s: Sealed, at: number): Sealed => {
    const b = Buffer.from(s.c, 'base64');
    const i = at < 0 ? b.length + at : at;
    b[i] = b[i]! ^ 0x01;
    return { ...s, c: b.toString('base64') };
  };
  const other = hex(deriveKey(bytes(0x99), 'snapshot', [U, M, 1]));
  return [
    {
      name: 'tampered ciphertext',
      key: snapshot.key,
      path: snapshot.path,
      sealed: flip(snapshot.sealed, 0),
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'tampered tag',
      key: snapshot.key,
      path: snapshot.path,
      sealed: flip(snapshot.sealed, -1),
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'wrong path',
      key: snapshot.key,
      path: snapshot.path.replace('home', 'loop-0000'),
      sealed: snapshot.sealed,
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'wrong key',
      key: other,
      path: snapshot.path,
      sealed: snapshot.sealed,
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'edited revision',
      key: snapshot.key,
      path: snapshot.path,
      sealed: { ...snapshot.sealed, r: snapshot.sealed.r + 1 },
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'edited epoch',
      key: snapshot.key,
      path: snapshot.path,
      sealed: { ...snapshot.sealed, e: 2 },
      expect: { p: 'snapshot' },
      reason: 'authentication failed',
    },
    {
      name: 'edited expiry',
      key: command.key,
      path: command.path,
      sealed: { ...command.sealed, x: command.sealed.x + 1 },
      expect: { p: 'command' },
      reason: 'authentication failed',
    },
    {
      name: 'replayed revision',
      key: snapshot.key,
      path: snapshot.path,
      sealed: snapshot.sealed,
      expect: { p: 'snapshot', minRev: snapshot.sealed.r + 1 },
      reason: 'rolled back',
    },
    {
      name: 'wrong purpose',
      key: claim.key,
      path: claim.path,
      sealed: claim.sealed,
      expect: { p: 'command' },
      reason: 'wrong purpose',
    },
    {
      name: 'wrong epoch',
      key: snapshot.key,
      path: snapshot.path,
      sealed: snapshot.sealed,
      expect: { p: 'snapshot', e: 2 },
      reason: 'wrong epoch',
    },
    {
      name: 'expired',
      key: command.key,
      path: command.path,
      sealed: command.sealed,
      expect: { p: 'command', now: command.sealed.x + 1 },
      reason: 'expired',
    },
    {
      name: 'short nonce',
      key: snapshot.key,
      path: snapshot.path,
      sealed: { ...snapshot.sealed, n: 'AAAAAAAAAAAA' },
      expect: { p: 'snapshot' },
      reason: 'malformed',
    },
    {
      name: 'unknown version',
      key: snapshot.key,
      path: snapshot.path,
      sealed: { ...snapshot.sealed, v: 2 as 1 },
      expect: { p: 'snapshot' },
      reason: 'malformed',
    },
  ];
}
