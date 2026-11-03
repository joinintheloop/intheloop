import { randomBytes } from 'node:crypto';
import { b64url, deriveKey, fromB64url } from './crypto.js';

/**
 * Connect's shape in Firestore (ADR-041), shared by the Mac (`cloud.ts`) and the reference phone
 * client (`cloud-phone.ts`, which the Swift `CloudTransport` follows). `firebase/firestore.rules`
 * enforces the same paths, fields and limits; change them together.
 *
 *   U = the Mac's anonymous uid (the account), M = a random Mac id, P = a phone's own anonymous
 *   uid, I = an invite id, C = a command id (the envelope id), S = an opaque snapshot or meeting id.
 *
 *   users/{U}                                   owner record, created when Connect is turned on
 *   users/{U}/usage/{YYYY-MM}_{M}               operation counters (Mac writes, owner reads)
 *   users/{U}/macs/{M}                          the Mac: epoch, awake, lastSeen
 *   users/{U}/macs/{M}/devices/{P}              a phone's membership (active or revoked)
 *   users/{U}/macs/{M}/devices/{P}/keys/{e}     the space key for epoch e, wrapped for that phone
 *   users/{U}/macs/{M}/snapshots/{S}            home, loop-<id>: sealed snapshot envelopes
 *   users/{U}/macs/{M}/history/{S}              reserved for paged meeting history
 *   users/{U}/macs/{M}/mailbox/{P}/commands/{C} what the phone asked (sealed call envelope)
 *   users/{U}/macs/{M}/mailbox/{P}/receipts/{C} the Mac's answer (sealed result envelope)
 *   users/{U}/macs/{M}/meetings/{S}             a live meeting: live flag, sealed checkpoint
 *   users/{U}/macs/{M}/meetings/{S}/events/{n}  sealed batches of meeting events
 *   pairings/{I}                                a ten-minute invite
 *   pairings/{I}/claims/{P}                     a phone's sealed claim on it
 */

export const CONNECT_SCHEMA = 1;
export const INVITE_TTL_MS = 10 * 60_000;
/** A command a phone sends while a meeting is on: useless a minute later. */
export const LIVE_TTL_MS = 2 * 60_000;
/** Feedback and answers wait this long for a sleeping Mac. */
export const DURABLE_TTL_MS = 30 * 86_400_000;
export const RECEIPT_TTL_MS = 30 * 86_400_000;
export const EVENTS_TTL_MS = 24 * 3_600_000;
/** How often an awake Mac says so. The phone calls it asleep after 2.5 of these. */
export const HEARTBEAT_MS = 10 * 60_000;

/** Maximum length of a sealed blob's ciphertext (base64 characters), per purpose. */
export const LIMITS = {
  snapshot: 700_000,
  history: 350_000,
  meeting: 16_384,
  events: 131_072,
  command: 65_536,
  receipt: 65_536,
  claim: 8_192,
  wrap: 2_048,
  label: 2_048,
} as const;

export const paths = {
  user: (U: string) => `users/${U}`,
  usage: (U: string, month: string, M: string) => `users/${U}/usage/${month}_${M}`,
  mac: (U: string, M: string) => `users/${U}/macs/${M}`,
  device: (U: string, M: string, P: string) => `users/${U}/macs/${M}/devices/${P}`,
  wrap: (U: string, M: string, P: string, e: number) =>
    `users/${U}/macs/${M}/devices/${P}/keys/${e}`,
  snapshots: (U: string, M: string) => `users/${U}/macs/${M}/snapshots`,
  snapshot: (U: string, M: string, S: string) => `users/${U}/macs/${M}/snapshots/${S}`,
  commands: (U: string, M: string, P: string) => `users/${U}/macs/${M}/mailbox/${P}/commands`,
  command: (U: string, M: string, P: string, C: string) =>
    `users/${U}/macs/${M}/mailbox/${P}/commands/${C}`,
  receipts: (U: string, M: string, P: string) => `users/${U}/macs/${M}/mailbox/${P}/receipts`,
  receipt: (U: string, M: string, P: string, C: string) =>
    `users/${U}/macs/${M}/mailbox/${P}/receipts/${C}`,
  meetings: (U: string, M: string) => `users/${U}/macs/${M}/meetings`,
  meeting: (U: string, M: string, S: string) => `users/${U}/macs/${M}/meetings/${S}`,
  events: (U: string, M: string, S: string) => `users/${U}/macs/${M}/meetings/${S}/events`,
  eventBatch: (U: string, M: string, S: string, seq: number) =>
    `users/${U}/macs/${M}/meetings/${S}/events/${String(seq).padStart(8, '0')}`,
  pairing: (I: string) => `pairings/${I}`,
  claims: (I: string) => `pairings/${I}/claims`,
  claim: (I: string, P: string) => `pairings/${I}/claims/${P}`,
};

/**
 * The key schedule. Two kinds of root, both random 256-bit keys made on the Mac:
 * - the pairing key (one per invite, so per phone), which travels once in the QR code and keys
 *   everything between that phone and the Mac alone: its claim, its copy of the space key, its
 *   commands and their receipts;
 * - the space key (one per epoch), which keys what every paired phone reads: snapshots, meetings,
 *   labels. Revoking a phone starts a new epoch.
 */
export const keys = {
  claim: (pair: Uint8Array, U: string, M: string, I: string) => deriveKey(pair, 'claim', [U, M, I]),
  wrap: (pair: Uint8Array, U: string, M: string, P: string) => deriveKey(pair, 'wrap', [U, M, P]),
  command: (pair: Uint8Array, U: string, M: string, P: string) =>
    deriveKey(pair, 'command', [U, M, P]),
  receipt: (pair: Uint8Array, U: string, M: string, P: string) =>
    deriveKey(pair, 'receipt', [U, M, P]),
  snapshot: (space: Uint8Array, U: string, M: string, e: number) =>
    deriveKey(space, 'snapshot', [U, M, e]),
  meeting: (space: Uint8Array, U: string, M: string, e: number) =>
    deriveKey(space, 'meeting', [U, M, e]),
  events: (space: Uint8Array, U: string, M: string, e: number) =>
    deriveKey(space, 'events', [U, M, e]),
  label: (space: Uint8Array, U: string, M: string, e: number) =>
    deriveKey(space, 'label', [U, M, e]),
};

/** What a phone puts in its claim (sealed with the claim key). */
export interface ClaimPayload {
  uid: string;
  owner: string;
  mac: string;
  invite: string;
  /** Fresh random bytes (base64url); the Mac echoes them in the key wrap. */
  challenge: string;
  /** What the person calls the phone, shown on the Mac before it says yes. */
  label: string;
  at: number;
}

/** What the Mac writes for an approved phone (sealed with that phone's wrap key). */
export interface WrapPayload {
  epoch: number;
  /** The space key for this epoch, base64url. */
  key: string;
  challenge: string;
  /** The Mac's name, for the phone to show. */
  mac: string;
}

/** Random ids: invites are 256-bit capabilities; the rest only need to be unique. */
export const newInviteId = () => b64url(randomBytes(32));
export const newMacId = () => randomBytes(12).toString('hex');
export const newChallenge = () => b64url(randomBytes(16));

/** The Connect part of a pairing link, added to the LAN one (`inloop://pair?...`). */
export interface ConnectInvite {
  owner: string;
  mac: string;
  invite: string;
  pairKey: Buffer;
  expiresAt: number;
}

export function inviteParams(inv: ConnectInvite): Record<string, string> {
  return {
    cu: inv.owner,
    cm: inv.mac,
    ci: inv.invite,
    ck: b64url(inv.pairKey),
    cx: String(inv.expiresAt),
  };
}

/** Reads the Connect part of a pairing link; null when there isn't one or it's malformed. */
export function parseInvite(link: string): ConnectInvite | null {
  try {
    const q = new URL(link).searchParams;
    const [owner, mac, invite, k, x] = ['cu', 'cm', 'ci', 'ck', 'cx'].map((n) => q.get(n));
    if (!owner || !mac || !invite || !k || !x) return null;
    const ok = /^[A-Za-z0-9_-]{1,128}$/;
    if (![owner, mac, invite].every((s) => ok.test(s))) return null;
    const expiresAt = Number(x);
    if (!Number.isSafeInteger(expiresAt)) return null;
    return { owner, mac, invite, pairKey: fromB64url(k), expiresAt };
  } catch {
    return null;
  }
}

/** The month bucket for usage counters, in UTC. */
export const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7);
