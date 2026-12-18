import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { cleanNickname } from '../app/shared/nickname.js';
import { inloopHome } from '../core/config.js';

/**
 * Pairing the phone with this Mac (ADR-040). The Mac holds one secret per paired phone in
 * `~/InTheLoop/phone.json` (mode 600). The phone gets it once, by scanning a QR code or opening
 * an `inloop://pair` link shown on the Mac, and sends it as a bearer token on every request.
 * Unpairing removes it. Nothing leaves the Mac except to the phone itself.
 */

export const PHONE_PORT = 47_930;

export interface PairedPhone {
  id: string;
  /** What the phone calls itself ("iPhone", "Jack's iPhone"), as it last said. */
  name: string;
  /**
   * The short name given it on this Mac (Settings › Your phone › Rename). It wins over `name` on
   * the Mac; the phone's own name stays underneath, for when it's cleared. Named as the
   * phone-parity track's protocol names it (ADR-067), where `nickname` is the phone's own.
   */
  macName?: string;
  secret: string;
  pairedAt: string;
  /**
   * Made by the Mac app's Pair a phone and not used yet: the code is on screen, no phone has
   * scanned it. Hidden from the list, and removed when the code expires or is cancelled.
   */
  pending?: boolean;
  /** When the phone last reached the bridge (written at most every few minutes). */
  lastSeen?: string;
  /** Its Connect identity (ADR-041), when it was approved for away from home too. */
  connect?: string;
  /** What the phone calls itself (ADR-067): from pairing, then each `phone:hello`. */
  nickname?: string;
  /** The nickname's revision: the phone's counter, else its message time. Higher wins. */
  nicknameRev?: number;
}

/** Names for a phone paired only through Connect (`c:<uid>`), which has no record above. */
export interface PhoneLabel {
  nickname?: string;
  nicknameRev?: number;
  macName?: string;
}

interface PhoneFile {
  phones: PairedPhone[];
  /** By `c:<uid>` (ADR-067). */
  labels?: Record<string, PhoneLabel>;
}

const file = () => join(inloopHome(), 'phone.json');

function read(): PhoneFile {
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8')) as Partial<PhoneFile>;
    return {
      phones: Array.isArray(raw.phones) ? raw.phones : [],
      ...(raw.labels && typeof raw.labels === 'object' && { labels: raw.labels }),
    };
  } catch {
    return { phones: [] };
  }
}

function write(f: PhoneFile): void {
  if (!existsSync(inloopHome())) mkdirSync(inloopHome(), { recursive: true });
  writeFileSync(file(), `${JSON.stringify(f, null, 2)}\n`, { mode: 0o600 });
  phonesCache = undefined;
}

/**
 * The paired phones as `phoneFor` checks them on every bridge request (#273): parsed once and
 * kept until phone.json changes. The key is the file's identity and change times to the
 * nanosecond, so an unpair here (`write` drops the copy) or a rewrite by another process (`inloop
 * phone --unpair`, a restore) is seen on the next request. Only the read-only lookup uses it;
 * every change reads the file fresh, so a stale copy can never be written back.
 */
let phonesCache: { key: string; phones: PairedPhone[] } | undefined;

function phonesForLookup(): PairedPhone[] {
  const path = file();
  let key: string;
  try {
    const s = statSync(path, { bigint: true });
    key = `${path}:${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    phonesCache = undefined;
    return [];
  }
  if (phonesCache?.key !== key) phonesCache = { key, phones: read().phones };
  return phonesCache.phones;
}

export function pairedPhones(): PairedPhone[] {
  return read().phones;
}

/**
 * A new secret for a phone about to pair. It works as soon as it's written. `pending`: made for
 * a code on screen, so it's hidden from the list until a phone uses it (see `PairedPhone`).
 */
export function addPhone(name = 'iPhone', opts: { pending?: boolean } = {}): PairedPhone {
  const f = read();
  const phone: PairedPhone = {
    id: randomBytes(4).toString('hex'),
    name: name.slice(0, 40),
    secret: randomBytes(32).toString('base64url'),
    pairedAt: new Date().toISOString(),
    ...(opts.pending && { pending: true }),
  };
  f.phones.push(phone);
  write(f);
  return phone;
}

export function removePhone(id: string): boolean {
  const f = read();
  const left = f.phones.filter((p) => p.id !== id);
  write({ ...f, phones: left });
  return left.length !== f.phones.length;
}

/** Changes one phone's record (its name, when it was seen, its Connect identity). */
export function updatePhone(
  id: string,
  patch: Partial<Pick<PairedPhone, 'name' | 'pending' | 'lastSeen' | 'connect'>>,
): PairedPhone | undefined {
  const f = read();
  const phone = f.phones.find((p) => p.id === id);
  if (!phone) return undefined;
  if (patch.name !== undefined) phone.name = patch.name.slice(0, 40);
  if (patch.lastSeen !== undefined) phone.lastSeen = patch.lastSeen;
  // An empty string forgets it (Connect was turned off).
  if (patch.connect) phone.connect = patch.connect;
  else if (patch.connect === '') delete phone.connect;
  if (patch.pending === false) delete phone.pending;
  write(f);
  return phone;
}

/** A short name as a phone or the Mac gives it: one line, no control characters, ≤ 40. */
export function cleanName(raw: string): string {
  return [...raw]
    .filter((c) => c >= ' ' && c !== '\u007f')
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

/** What the Mac shows: its own rename, else the phone's nickname, else what it was paired as. */
export function shownName(p: { name?: string; nickname?: string; macName?: string }): string {
  return p.macName || p.nickname || p.name || 'iPhone';
}

/**
 * What a phone calls itself (ADR-067), by its id: a Wi-Fi pairing's, or `c:<uid>` for one
 * paired only through Connect. Kept only if `rev` is newer than the last, so a hello that waited
 * in the relay never undoes a newer name. Returns whether anything changed.
 */
export function setNickname(id: string, nickname: string, rev: number): boolean {
  const name = cleanName(nickname);
  if (!name) return false;
  const f = read();
  const rec = recordFor(f, id);
  if (!rec) return false;
  if ((rec.nicknameRev ?? -1) >= rev && rec.nickname !== undefined) return false;
  const changed = rec.nickname !== name;
  rec.nickname = name;
  rec.nicknameRev = rev;
  if ('secret' in rec) (rec as PairedPhone).name = shownName(rec as PairedPhone);
  write(f);
  return changed;
}

/** The Mac's own name for a phone ('' forgets it: the phone's nickname shows again). */
export function renameOnMac(id: string, name: string): boolean {
  // A blank name clears it; any other is checked as the window checks it (nickname.ts).
  const clean = name.trim() ? cleanNickname(name) : '';
  const f = read();
  const rec = recordFor(f, id);
  if (!rec || ('pending' in rec && rec.pending)) return false;
  if (clean) rec.macName = clean;
  else delete rec.macName;
  if ('secret' in rec) (rec as PairedPhone).name = shownName(rec as PairedPhone);
  write(f);
  return true;
}

/** A phone's names: its Wi-Fi record, or (made if need be) a Connect-only phone's labels. */
function recordFor(f: PhoneFile, id: string): PhoneLabel | PairedPhone | undefined {
  if (!id.startsWith('c:')) return f.phones.find((p) => p.id === id);
  f.labels = f.labels ?? {};
  f.labels[id] = f.labels[id] ?? {};
  return f.labels[id];
}

/** Names kept for a phone paired only through Connect. */
export function phoneLabel(id: string): PhoneLabel | undefined {
  return read().labels?.[id];
}

/** Forgets a Connect-only phone's names (it was unpaired). */
export function forgetLabel(id: string): void {
  const f = read();
  if (!f.labels?.[id]) return;
  delete f.labels[id];
  write(f);
}

/** Removes codes that were shown and never used, older than `maxAgeMs`. Returns how many. */
export function prunePending(maxAgeMs: number, now = Date.now()): number {
  const f = read();
  const left = f.phones.filter((p) => !p.pending || now - Date.parse(p.pairedAt) < maxAgeMs);
  if (left.length !== f.phones.length) write({ ...f, phones: left });
  return f.phones.length - left.length;
}

/** The phone a bearer token belongs to, compared in constant time. */
export function phoneFor(token: string | undefined): PairedPhone | undefined {
  if (!token) return undefined;
  const given = Buffer.from(token);
  const phone = phonesForLookup().find((p) => {
    const want = Buffer.from(p.secret);
    return want.length === given.length && timingSafeEqual(want, given);
  });
  // A copy, so a caller that changes it can't change what the next request is checked against.
  return phone && { ...phone };
}

/** This Mac's addresses on the local network, for the pairing link (Bonjour finds it too). */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
}

/** The link the phone opens (or scans as a QR code) to pair. */
export function pairingLink(phone: PairedPhone, port = PHONE_PORT): string {
  const q = new URLSearchParams({
    mac: hostname().replace(/\.local$/, ''),
    hosts: lanAddresses().join(','),
    port: String(port),
    id: phone.id,
    secret: phone.secret,
  });
  return `inloop://pair?${q.toString()}`;
}
