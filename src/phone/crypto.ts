import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Connect's end-to-end encryption (ADR-041). Firestore only ever holds what `seal` returns: the
 * Mac and its paired phones hold the keys, Google holds ciphertext.
 *
 * - AES-256-GCM, a fresh random 96-bit nonce for every seal, a 128-bit tag.
 * - Every key in use is an HKDF-SHA256 subkey of a root (the per-phone pairing key or the Mac's
 *   space key), with a fixed, versioned label per purpose and the ids it belongs to, so a key for
 *   one job can't open another job's documents.
 * - The additional data is the document's full path plus the plaintext header (purpose, key
 *   epoch, revision, expiry), so a blob copied to another document, or one whose revision or
 *   expiry was edited, doesn't open.
 *
 * `ios/Fixtures/crypto/*.json` (written by `scripts/crypto-vectors.ts`) holds shared vectors;
 * the Swift `EnvelopeCrypto` must open them byte for byte. Change nothing here without bumping
 * SEAL_VERSION and regenerating them.
 */

export const SEAL_VERSION = 1;

export const PURPOSES = [
  'claim',
  'wrap',
  'command',
  'receipt',
  'snapshot',
  'history',
  'meeting',
  'events',
  'label',
] as const;
export type Purpose = (typeof PURPOSES)[number];

/** The plaintext header every sealed blob carries, all bound into the AEAD. */
export interface SealHeader {
  /** What the blob is for; also picks the subkey. */
  p: Purpose;
  /** The key epoch (space-key generation; 0 for pairing-key purposes that don't rotate). */
  e: number;
  /** Revision or sequence number. Readers reject one lower than they have already seen. */
  r: number;
  /** Expiry, milliseconds since the epoch; 0 for none. */
  x: number;
}

/** A sealed blob, as stored in a Firestore document's `sealed` field. */
export interface Sealed extends SealHeader {
  v: typeof SEAL_VERSION;
  /** The nonce, base64 (12 bytes). */
  n: string;
  /** Ciphertext followed by the 16-byte tag, base64. */
  c: string;
}

export interface OpenExpect {
  p: Purpose;
  /** The epoch the reader expects, when it knows. */
  e?: number;
  /** The highest revision the reader has accepted for this path: anything lower is a replay. */
  minRev?: number;
  /** Now, to reject an expired blob. Leave out to skip the check. */
  now?: number;
}

/** Any failure to open. Deliberately vague: callers drop the blob, they don't explain it. */
export class SealError extends Error {
  constructor(readonly reason: string) {
    super(`sealed data rejected: ${reason}`);
    this.name = 'SealError';
  }
}

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const PART = /^[A-Za-z0-9_-]{1,128}$/;

/** A random 256-bit key (pairing key, space key). */
export function newKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** The HKDF `info` for a purpose and its context, e.g. `inloop/connect/v1/claim|U|M|I`. */
export function hkdfInfo(purpose: Purpose, context: readonly (string | number)[]): string {
  if (!PURPOSES.includes(purpose)) throw new SealError('unknown purpose');
  const parts = context.map(String);
  for (const p of parts) if (!PART.test(p)) throw new SealError('bad key context');
  return `inloop/connect/v${SEAL_VERSION}/${purpose}|${parts.join('|')}`;
}

/** A 256-bit subkey of `root` for one purpose and context (HKDF-SHA256, empty salt). */
export function deriveKey(
  root: Uint8Array,
  purpose: Purpose,
  context: readonly (string | number)[],
): Buffer {
  if (root.length !== KEY_BYTES) throw new SealError('bad root key');
  return Buffer.from(
    hkdfSync('sha256', root, Buffer.alloc(0), hkdfInfo(purpose, context), KEY_BYTES),
  );
}

/** Checks a Firestore document path: no leading slash, no empty segments, nothing odd. */
function checkPath(path: string): void {
  const segs = path.split('/');
  if (segs.length < 2 || segs.some((s) => !PART.test(s))) throw new SealError('bad path');
}

function checkHeader(h: SealHeader): void {
  if (!PURPOSES.includes(h.p)) throw new SealError('unknown purpose');
  for (const n of [h.e, h.r, h.x])
    if (!Number.isSafeInteger(n) || n < 0) throw new SealError('bad header');
}

/** The additional authenticated data: the path and the header, one per line. */
export function aadFor(path: string, h: SealHeader): Buffer {
  checkPath(path);
  checkHeader(h);
  return Buffer.from(
    `inloop/seal/v${SEAL_VERSION}\n${path}\n${h.p}\n${h.e}\n${h.r}\n${h.x}`,
    'utf8',
  );
}

/**
 * Encrypts `payload` (JSON) for the document at `path`. Each call draws a fresh nonce; a fixed
 * one is only for writing test vectors (`sealWithNonce`).
 */
export function seal(
  key: Uint8Array,
  path: string,
  header: Pick<SealHeader, 'p'> & Partial<SealHeader>,
  payload: unknown,
): Sealed {
  return sealWithNonce(key, path, header, payload, randomBytes(NONCE_BYTES));
}

/** `seal` with a caller-chosen nonce. Reusing a nonce under one key breaks GCM: vectors only. */
export function sealWithNonce(
  key: Uint8Array,
  path: string,
  header: Pick<SealHeader, 'p'> & Partial<SealHeader>,
  payload: unknown,
  nonce: Uint8Array,
): Sealed {
  if (key.length !== KEY_BYTES) throw new SealError('bad key');
  if (nonce.length !== NONCE_BYTES) throw new SealError('bad nonce');
  const h: SealHeader = { p: header.p, e: header.e ?? 0, r: header.r ?? 0, x: header.x ?? 0 };
  const plain = Buffer.from(JSON.stringify(payload) ?? 'null', 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadFor(path, h));
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return {
    v: SEAL_VERSION,
    ...h,
    n: Buffer.from(nonce).toString('base64'),
    c: ct.toString('base64'),
  };
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validates the shape of something that claims to be sealed. Untrusted input: never throws. */
export function isSealed(raw: unknown): raw is Sealed {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  return (
    s.v === SEAL_VERSION &&
    typeof s.p === 'string' &&
    (PURPOSES as readonly string[]).includes(s.p) &&
    [s.e, s.r, s.x].every((n) => Number.isSafeInteger(n) && (n as number) >= 0) &&
    typeof s.n === 'string' &&
    s.n.length === 16 &&
    B64.test(s.n) &&
    typeof s.c === 'string' &&
    s.c.length >= 24 &&
    s.c.length % 4 === 0 &&
    B64.test(s.c)
  );
}

/** Opens raw plaintext bytes. Fails closed: anything off is a SealError. */
export function openBytes(
  key: Uint8Array,
  path: string,
  sealed: unknown,
  expect: OpenExpect,
): Buffer {
  if (key.length !== KEY_BYTES) throw new SealError('bad key');
  if (!isSealed(sealed)) throw new SealError('malformed');
  if (sealed.p !== expect.p) throw new SealError('wrong purpose');
  if (expect.e !== undefined && sealed.e !== expect.e) throw new SealError('wrong epoch');
  if (expect.minRev !== undefined && sealed.r < expect.minRev) throw new SealError('rolled back');
  if (expect.now !== undefined && sealed.x !== 0 && expect.now > sealed.x)
    throw new SealError('expired');
  const nonce = Buffer.from(sealed.n, 'base64');
  const all = Buffer.from(sealed.c, 'base64');
  if (nonce.length !== NONCE_BYTES || all.length < TAG_BYTES) throw new SealError('malformed');
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    d.setAAD(aadFor(path, sealed));
    d.setAuthTag(all.subarray(all.length - TAG_BYTES));
    return Buffer.concat([d.update(all.subarray(0, all.length - TAG_BYTES)), d.final()]);
  } catch (err) {
    if (err instanceof SealError) throw err;
    throw new SealError('authentication failed');
  }
}

/** Opens and parses the JSON payload. */
export function open<T = unknown>(
  key: Uint8Array,
  path: string,
  sealed: unknown,
  expect: OpenExpect,
): T {
  const bytes = openBytes(key, path, sealed, expect);
  try {
    return JSON.parse(bytes.toString('utf8')) as T;
  } catch {
    throw new SealError('not JSON');
  }
}

/** base64url without padding, for keys in links. */
export const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
export function fromB64url(s: string, bytes = KEY_BYTES): Buffer {
  const b = Buffer.from(s, 'base64url');
  if (b.length !== bytes || b64url(b) !== s) throw new SealError('bad key encoding');
  return b;
}
