import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, rmSync, unwatchFile, watchFile } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { deleteUser } from 'firebase/auth';
import {
  collection,
  type DocumentData,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  type QueryDocumentSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  type Unsubscribe,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { inloopHome } from '../core/config.js';
import {
  type ClaimPayload,
  CONNECT_SCHEMA,
  type ConnectInvite,
  EVENTS_TTL_MS,
  HEARTBEAT_MS,
  INVITE_TTL_MS,
  keys,
  LIMITS,
  monthOf,
  newInviteId,
  newMacId,
  paths,
  RECEIPT_TTL_MS,
  type WrapPayload,
} from './cloud-model.js';
import { b64url, fromB64url, newKey, open, SealError, type Sealed, seal } from './crypto.js';
import {
  type CloudSession,
  type Emulators,
  openSession,
  retryOffline,
  writeJsonPrivate,
} from './firebase.js';
import type { PhoneHub, SnapshotRef } from './hub.js';
import {
  envelope,
  type LoopSummary,
  type PhoneEnvelope,
  type PhoneEvent,
  PROTOCOL,
  parseEnvelope,
  type SnapshotName,
} from './protocol.js';

/**
 * Connect, the Mac side (ADR-041): the opt-in, end-to-end encrypted Firebase relay that lets a
 * paired phone reach this Mac away from home, and still read what it last saw while the Mac is
 * off. The Mac stays the authority: every command a phone queues runs here, through the same
 * hub as the LAN bridge, once per command id.
 *
 * State lives in `~/InTheLoop/connect.json` (mode 600): the Firebase identity (uid and refresh
 * token), the Mac id, the space keys per epoch, and each paired phone's pairing key. Follow-up:
 * those keys belong in the Keychain through the native shell. Exactly-once is the hub's command
 * ledger (ADR-040), shared with the LAN bridge: a command delivered twice gets `repeat: true`.
 *
 * Nothing is created in Firebase until Connect is turned on (`enable`), and turning it off
 * (`disable`) deletes everything this Mac wrote, then the anonymous account itself.
 */

export interface PhoneRecord {
  /** The pairing key, base64url: keys this phone's claim, key wraps, commands and receipts. */
  pairKey: string;
  label: string;
  invite: string;
  pairedAt: string;
  revokedAt?: string;
}

export interface ConnectState {
  /** Firebase Auth's persisted user (uid, refresh token). Written by the SDK via firebase.ts. */
  auth?: Record<string, unknown>;
  enabled?: boolean;
  uid?: string;
  macId?: string;
  macName?: string;
  epoch?: number;
  /** Space keys by epoch, base64url. */
  spaceKeys?: Record<string, string>;
  /** Keys opaque document ids (loop snapshot ids), base64url. Never leaves the Mac. */
  idKey?: string;
  phones?: Record<string, PhoneRecord>;
  invites?: Record<string, { pairKey: string; expiresAt: number }>;
  /** Last published revision per document path. */
  revs?: Record<string, number>;
  /** Snapshot documents published, so revocation can republish and `disable` can delete. */
  published?: string[];
}

/** What Connect needs from the phone hub (src/phone/hub.ts). */
export type PhoneHubPort = Pick<PhoneHub, 'handle' | 'subscribe' | 'snapshot'> &
  Partial<Pick<PhoneHub, 'onPublish'>>;

export interface ConnectOptions {
  hub: PhoneHubPort;
  /** In the Loop's home (defaults to INLOOP_HOME or ~/InTheLoop). */
  home?: string;
  emulators?: Emulators;
  log?: (line: string) => void;
  now?: () => number;
  /** Debounce for snapshot publishing, ms. */
  debounceMs?: number;
  /** At most one write per snapshot document this often, ms (a build changes Today a lot). */
  snapshotEveryMs?: number;
  /** How long event batches gather, ms. */
  eventsMs?: number;
}

export interface Ops {
  reads: number;
  writes: number;
  deletes: number;
  bytes: number;
  commands: number;
}

export interface VerifiedClaim {
  phone: string;
  label: string;
  challenge: string;
}

const MEETING_EVENTS = new Set([
  'host',
  'spoken',
  'you',
  'stage',
  'plan',
  'ask',
  'answered',
  'phase',
  'presence',
  'note',
  'speaking',
  'meeting-ended',
]);

export class ConnectMac {
  private session: CloudSession | null = null;
  private state: ConnectState;
  private listeners = new Map<string, Unsubscribe>();
  private unsubscribeHub?: () => void;
  private heartbeat?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * Writes a phone asked for (publishNow), in order among themselves but not behind `queue`: the
   * read that asks runs on `queue` itself, so queueing behind it waited out the hub's timeout
   * (Codex review of #115, P1).
   */
  private asked: Promise<unknown> = Promise.resolve();
  private inFlight = new Set<string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private lastPublish = new Map<string, number>();
  /** Each loop's summary as last published, to republish only the loops that changed. */
  private loopHashes = new Map<string, string>();
  private beats = 0;
  private live?: { id: string; seq: number; rev: number; boot: string };
  private pending: PhoneEvent[] = [];
  private flushTimer?: NodeJS.Timeout;
  /** Operations since the last usage flush, and in total (for the cost model). */
  readonly ops: Ops = { reads: 0, writes: 0, deletes: 0, bytes: 0, commands: 0 };
  readonly total: Ops = { reads: 0, writes: 0, deletes: 0, bytes: 0, commands: 0 };

  constructor(private opts: ConnectOptions) {
    this.state = this.readState();
  }

  // ── files ──────────────────────────────────────────────────────────────────────────────

  private get home() {
    return this.opts.home ?? inloopHome();
  }
  get file() {
    return join(this.home, 'connect.json');
  }
  private now() {
    return this.opts.now?.() ?? Date.now();
  }
  private log(line: string) {
    this.opts.log?.(`[connect] ${line}`);
  }

  private readState(): ConnectState {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as ConnectState;
    } catch {
      return {};
    }
  }

  /** Picks up changes another process made (`inloop connect pair` while a relay runs). */
  private reload(): void {
    this.state = this.readState();
  }

  /**
   * Changes the state on disk: reads the file fresh, applies `fn`, writes it back, all
   * synchronously, so a running relay and a `connect pair` in another terminal never overwrite
   * each other's phones, keys or epochs (Codex review). The SDK's `auth` key rides along as is.
   */
  private mutate(fn: (s: ConnectState) => void): void {
    const disk = this.readState();
    fn(disk);
    writeJsonPrivate(this.file, disk);
    this.state = disk;
  }

  // ── identity ───────────────────────────────────────────────────────────────────────────

  private async signIn(create: boolean): Promise<CloudSession> {
    if (this.session) return this.session;
    const s = await openSession({
      name: `inloop-mac-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
      file: this.file,
      ...(this.opts.emulators && { emulators: this.opts.emulators }),
      create,
    });
    if (!s) throw new Error('Connect is off on this Mac. Turn it on first.');
    if (this.state.uid && this.state.uid !== s.user.uid) {
      // Never silently become a different account: phones are paired to the old one.
      await s.close();
      throw new Error(
        'This Mac signed in as a different Connect account. Turn Connect off and on.',
      );
    }
    this.session = s;
    return s;
  }

  private get db() {
    if (!this.session) throw new Error('Connect is not signed in.');
    return this.session.db;
  }
  private get U() {
    return this.state.uid!;
  }
  private get M() {
    return this.state.macId!;
  }
  private get epoch() {
    return this.state.epoch ?? 1;
  }
  private spaceKey(e = this.epoch): Buffer {
    const k = this.state.spaceKeys?.[String(e)];
    if (!k) throw new Error(`No space key for epoch ${e}.`);
    return fromB64url(k);
  }
  private pairKey(P: string): Buffer {
    const rec = this.state.phones?.[P];
    if (!rec) throw new Error('No such phone.');
    return fromB64url(rec.pairKey);
  }
  /** When this Mac last finished an operation with the relay (the Mac app's "last sync"). */
  lastSync: number | undefined;

  private count(kind: 'reads' | 'writes' | 'deletes' | 'commands', n = 1, bytes = 0) {
    this.lastSync = this.now();
    this.ops[kind] += n;
    this.total[kind] += n;
    this.ops.bytes += bytes;
    this.total.bytes += bytes;
  }

  /** Opaque, stable id for a loop's snapshot document: its name never reaches Firestore. */
  loopId(project: string): string {
    if (!this.state.idKey) throw new Error('Connect is off.');
    const h = createHmac('sha256', fromB64url(this.state.idKey)).update(project).digest('hex');
    return `loop-${h.slice(0, 24)}`;
  }

  // ── on and off ─────────────────────────────────────────────────────────────────────────

  get enabled(): boolean {
    return this.state.enabled === true;
  }

  /** Turns Connect on: signs in anonymously (once) and creates users/{U} and this Mac. */
  async enable(macName = hostname().replace(/\.local$/, '')): Promise<void> {
    const s = await this.signIn(true);
    this.mutate((st) => {
      st.uid = s.user.uid;
      st.macId ??= newMacId();
      st.macName = macName.slice(0, 80);
      st.epoch ??= 1;
      st.spaceKeys ??= { [String(st.epoch)]: b64url(newKey()) };
      st.idKey ??= b64url(newKey());
      st.phones ??= {};
      st.invites ??= {};
      st.revs ??= {};
      st.published ??= [];
    });
    const userRef = doc(this.db, paths.user(this.U));
    const macRef = doc(this.db, paths.mac(this.U, this.M));
    // The first request of a fresh client can report "offline" while it connects: retry it.
    const [user, mac] = await retryOffline(() => Promise.all([getDoc(userRef), getDoc(macRef)]));
    this.count('reads', 2);
    const batch = writeBatch(this.db);
    if (!user.exists())
      batch.set(userRef, {
        ownerUid: this.U,
        schema: CONNECT_SCHEMA,
        createdAt: serverTimestamp(),
      });
    if (!mac.exists())
      batch.set(macRef, {
        authUid: this.U,
        active: true,
        epoch: this.epoch,
        protocol: PROTOCOL,
        createdAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
        awake: true,
      });
    else batch.update(macRef, { active: true, awake: true, lastSeen: serverTimestamp() });
    await batch.commit();
    this.count('writes', user.exists() ? 1 : 2);
    this.mutate((st) => {
      st.enabled = true;
    });
    this.log(`on as ${this.U.slice(0, 6)}…, Mac ${this.M}`);
  }

  /**
   * Turns Connect off: stops, deletes every document this Mac wrote (snapshots, meetings,
   * mailboxes, memberships, key wraps, invites, usage, the Mac and the user), deletes the
   * anonymous account, and forgets the keys. Paired phones fall back to Wi-Fi.
   */
  async disable(): Promise<void> {
    if (!this.state.uid) return;
    await this.stop().catch(() => {});
    const s = await this.signIn(false);
    const db = this.db;
    const U = this.U;
    const M = this.M;
    const del = async (path: string, n = 100) => {
      const q = query(collection(db, path), limit(n));
      for (;;) {
        const snap = await getDocs(q);
        this.count('reads', Math.max(1, snap.size));
        if (snap.empty) return;
        const b = writeBatch(db);
        for (const d of snap.docs) b.delete(d.ref);
        await b.commit();
        this.count('deletes', snap.size);
        if (snap.size < n) return;
      }
    };
    if (M) {
      // A page of meetings at a time: each one's events first, then the meetings themselves
      // (Firestore doesn't cascade).
      for (;;) {
        const meetings = await getDocs(query(collection(db, paths.meetings(U, M)), limit(20)));
        this.count('reads', Math.max(1, meetings.size));
        if (meetings.empty) break;
        for (const m of meetings.docs) await del(`${m.ref.path}/events`);
        const b = writeBatch(db);
        for (const m of meetings.docs) b.delete(m.ref);
        await b.commit();
        this.count('deletes', meetings.size);
      }
      await del(paths.snapshots(U, M));
      await del(`${paths.mac(U, M)}/history`);
      const devices = await getDocs(
        query(collection(db, `${paths.mac(U, M)}/devices`), limit(100)),
      );
      const phones = new Set([
        ...devices.docs.map((d) => d.id),
        ...Object.keys(this.state.phones ?? {}),
      ]);
      for (const P of phones) {
        await del(paths.commands(U, M, P));
        await del(paths.receipts(U, M, P));
        await del(`${paths.device(U, M, P)}/keys`);
      }
      await del(`${paths.mac(U, M)}/devices`);
    }
    const invites = new Set([
      ...Object.keys(this.state.invites ?? {}),
      ...Object.values(this.state.phones ?? {}).map((p) => p.invite),
    ]);
    for (const I of invites) {
      await del(paths.claims(I), 20).catch(() => {});
      await deleteDoc(doc(db, paths.pairing(I))).catch(() => {});
      this.count('deletes');
    }
    await del(`${paths.user(U)}/usage`);
    const b = writeBatch(db);
    if (M) b.delete(doc(db, paths.mac(U, M)));
    b.delete(doc(db, paths.user(U)));
    await b.commit();
    await deleteUser(s.user);
    await s.close();
    this.session = null;
    rmSync(this.file, { force: true });
    this.state = {};
    // The namespace is gone: a later `enable` on this instance (the Mac app's switch) starts the
    // live meeting, snapshot throttles and loop hashes afresh (Codex review).
    this.live = undefined;
    this.pending = [];
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.loopHashes.clear();
    this.lastPublish.clear();
    this.inFlight.clear();
    this.log('off; cloud data and the anonymous account deleted');
  }

  status() {
    const st = this.state;
    return {
      enabled: this.enabled,
      uid: st.uid,
      mac: st.macId,
      epoch: st.epoch,
      running: Boolean(this.unsubscribeHub),
      phones: Object.entries(st.phones ?? {}).map(([uid, p]) => ({
        uid,
        label: p.label,
        pairedAt: p.pairedAt,
        ...(p.revokedAt && { revokedAt: p.revokedAt }),
      })),
    };
  }

  // ── pairing ────────────────────────────────────────────────────────────────────────────

  /** A ten-minute invite. Its id and pairing key travel only in the QR code. */
  async createInvite(): Promise<ConnectInvite> {
    this.requireOn();
    await this.signIn(false);
    const I = newInviteId();
    const pairKey = newKey();
    const expiresAt = this.now() + INVITE_TTL_MS;
    await setDoc(doc(this.db, paths.pairing(I)), {
      owner: this.U,
      mac: this.M,
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAt),
      state: 'open',
      phone: null,
    });
    this.count('writes');
    this.mutate((st) => {
      st.invites = { ...st.invites, [I]: { pairKey: b64url(pairKey), expiresAt } };
    });
    return { owner: this.U, mac: this.M, invite: I, pairKey, expiresAt };
  }

  /** The claims on an invite that open with its key and bind this Mac, invite and phone. */
  async claims(I: string): Promise<VerifiedClaim[]> {
    this.requireOn();
    await this.signIn(false);
    const snap = await getDocs(query(collection(this.db, paths.claims(I)), limit(20)));
    this.count('reads', Math.max(1, snap.size));
    const out: VerifiedClaim[] = [];
    for (const d of snap.docs) {
      try {
        out.push(this.verifyClaim(I, d.id, d.data()));
      } catch (err) {
        this.log(`claim ${d.id.slice(0, 6)}… rejected: ${(err as Error).message}`);
      }
    }
    return out;
  }

  private verifyClaim(I: string, P: string, data: DocumentData): VerifiedClaim {
    const inv = this.state.invites?.[I];
    if (!inv) throw new Error('No such invite on this Mac.');
    if (data.uid !== P) throw new Error('claim uid mismatch');
    const c = open<ClaimPayload>(
      keys.claim(fromB64url(inv.pairKey), this.U, this.M, I),
      paths.claim(I, P),
      data.sealed,
      { p: 'claim', now: this.now() },
    );
    if (c.uid !== P || c.owner !== this.U || c.mac !== this.M || c.invite !== I)
      throw new SealError('bindings');
    if (typeof c.challenge !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(c.challenge))
      throw new SealError('challenge');
    const label = typeof c.label === 'string' ? c.label.slice(0, 40) : 'Phone';
    return { phone: P, label, challenge: c.challenge };
  }

  /**
   * Admits the phone that claimed invite I, after the person said yes on the Mac. One
   * transaction consumes the invite for exactly that phone, creates its membership and writes
   * the space key wrapped for it; the rules accept the membership only alongside the consumed
   * invite, so no phone can admit itself and an invite admits one phone, once.
   */
  async approve(I: string, P: string): Promise<VerifiedClaim> {
    this.requireOn();
    await this.signIn(false);
    const inv = this.state.invites?.[I];
    if (!inv) throw new Error('No such invite on this Mac.');
    if (this.now() > inv.expiresAt) throw new Error('That invite expired. Make a new one.');
    const claimRef = doc(this.db, paths.claim(I, P));
    const snap = await getDoc(claimRef);
    this.count('reads');
    if (!snap.exists()) throw new Error('That phone has not claimed this invite.');
    const claim = this.verifyClaim(I, P, snap.data());
    const pairKey = fromB64url(inv.pairKey);
    const e = this.epoch;
    const space = this.spaceKey(e);
    const wrapPath = paths.wrap(this.U, this.M, P, e);
    const devicePath = paths.device(this.U, this.M, P);
    const wrap: WrapPayload = {
      epoch: e,
      key: b64url(space),
      challenge: claim.challenge,
      mac: this.state.macName ?? 'Mac',
    };
    const wrapSealed = seal(
      keys.wrap(pairKey, this.U, this.M, P),
      wrapPath,
      { p: 'wrap', e },
      wrap,
    );
    const labelSealed = seal(
      keys.label(space, this.U, this.M, e),
      devicePath,
      { p: 'label', e },
      {
        label: claim.label,
      },
    );
    const pairingRef = doc(this.db, paths.pairing(I));
    await runTransaction(this.db, async (tx) => {
      const p = await tx.get(pairingRef);
      const d = p.data();
      if (!p.exists() || d?.state !== 'open' || d.owner !== this.U || d.mac !== this.M)
        throw new Error('That invite was already used or withdrawn.');
      tx.update(pairingRef, { state: 'consumed', phone: P });
      tx.set(doc(this.db, devicePath), {
        uid: P,
        role: 'phone',
        invite: I,
        active: true,
        createdAt: serverTimestamp(),
        sealed: labelSealed,
      });
      tx.set(doc(this.db, wrapPath), {
        epoch: e,
        createdAt: serverTimestamp(),
        sealed: wrapSealed,
      });
    });
    this.count('reads');
    this.count('writes', 3);
    this.mutate((st) => {
      st.phones = {
        ...st.phones,
        [P]: {
          pairKey: inv.pairKey,
          label: claim.label,
          invite: I,
          pairedAt: new Date(this.now()).toISOString(),
        },
      };
      delete st.invites?.[I];
    });
    // Other claims on this invite can never be approved now; clear them all.
    const rest = await getDocs(query(collection(this.db, paths.claims(I)), limit(20)));
    const b = writeBatch(this.db);
    for (const d of rest.docs) b.delete(d.ref);
    await b.commit();
    this.count('reads', Math.max(1, rest.size));
    this.count('deletes', rest.size);
    if (this.unsubscribeHub) this.listen(P);
    this.log(`paired ${claim.label} (${P.slice(0, 6)}…)`);
    return claim;
  }

  /** Withdraws an unused invite, and deletes its claims before forgetting it. */
  async withdraw(I: string): Promise<void> {
    await this.signIn(false);
    await updateDoc(doc(this.db, paths.pairing(I)), { state: 'revoked', phone: null });
    this.count('writes');
    const claims = await getDocs(query(collection(this.db, paths.claims(I)), limit(20)));
    this.count('reads', Math.max(1, claims.size));
    const b = writeBatch(this.db);
    for (const d of claims.docs) b.delete(d.ref);
    b.delete(doc(this.db, paths.pairing(I)));
    await b.commit();
    this.count('deletes', claims.size + 1);
    this.mutate((st) => {
      delete st.invites?.[I];
    });
  }

  /**
   * Unpairs a phone: its membership goes inactive (the rules then refuse it everything), a new
   * epoch starts with a fresh space key wrapped for the phones that remain, and the snapshots
   * are republished under it. What the revoked phone already decrypted can't be recalled.
   */
  async revoke(P: string): Promise<void> {
    this.requireOn();
    await this.signIn(false);
    this.reload();
    const rec = this.state.phones?.[P];
    if (!rec || rec.revokedAt) throw new Error('No such paired phone.');
    const next = this.epoch + 1;
    const space = newKey();
    // The new key is on disk before the cloud moves to its epoch: a crash can't strand it.
    this.mutate((st) => {
      st.spaceKeys = { ...st.spaceKeys, [String(next)]: b64url(space) };
    });
    const b = writeBatch(this.db);
    b.update(doc(this.db, paths.device(this.U, this.M, P)), { active: false });
    b.update(doc(this.db, paths.mac(this.U, this.M)), { epoch: next });
    let writes = 2;
    for (const [Q, other] of Object.entries(this.state.phones ?? {})) {
      if (Q === P || other.revokedAt) continue;
      const path = paths.wrap(this.U, this.M, Q, next);
      const payload: WrapPayload = {
        epoch: next,
        key: b64url(space),
        challenge: '',
        mac: this.state.macName ?? 'Mac',
      };
      b.set(doc(this.db, path), {
        epoch: next,
        createdAt: serverTimestamp(),
        sealed: seal(
          keys.wrap(fromB64url(other.pairKey), this.U, this.M, Q),
          path,
          { p: 'wrap', e: next },
          payload,
        ),
      });
      writes++;
    }
    await b.commit();
    this.count('writes', writes);
    this.mutate((st) => {
      st.epoch = next;
      const r = st.phones?.[P];
      if (r) r.revokedAt = new Date(this.now()).toISOString();
    });
    this.listeners.get(P)?.();
    this.listeners.delete(P);
    // Its queued commands will never run; its receipts are no longer its to read.
    for (const path of [paths.commands(this.U, this.M, P), paths.receipts(this.U, this.M, P)]) {
      const snap = await getDocs(query(collection(this.db, path), limit(100)));
      this.count('reads', Math.max(1, snap.size));
      if (snap.empty) continue;
      const del = writeBatch(this.db);
      for (const d of snap.docs) del.delete(d.ref);
      await del.commit();
      this.count('deletes', snap.size);
    }
    await this.republish();
    this.log(`revoked ${rec.label}; epoch ${next}`);
  }

  // ── running ────────────────────────────────────────────────────────────────────────────

  /**
   * Starts relaying: marks the Mac awake, drains every phone's mailbox and keeps listening,
   * publishes the home snapshot, and forwards meeting events. Idempotent.
   */
  async start(): Promise<void> {
    this.requireOn();
    if (this.unsubscribeHub) return;
    await this.signIn(false);
    await updateDoc(doc(this.db, paths.mac(this.U, this.M)), {
      awake: true,
      lastSeen: serverTimestamp(),
    });
    this.count('writes');
    this.unsubscribeHub = this.opts.hub.subscribe((env) => this.onEvents(env));
    // A phone's read through Connect waits for its document (ADR-067).
    this.opts.hub.onPublish?.((ref) => this.publishNow(ref));
    for (const [P, rec] of Object.entries(this.state.phones ?? {}))
      if (!rec.revokedAt) this.listen(P);
    this.heartbeat = setInterval(() => void this.beat().catch(() => {}), HEARTBEAT_MS);
    this.heartbeat.unref?.();
    // `inloop connect pair` / `revoke` in another terminal change the file: follow them.
    watchFile(this.file, { interval: 2000 }, this.onStateFile).unref?.();
    await this.publish('home');
    // What the phone's other tabs read while the Mac sleeps (ADR-067): soon, not in the way.
    for (const name of ['moodboards', 'catalog', 'settings'] as const) this.schedule(name);
    this.log('running');
  }

  /** Stops relaying and says the Mac is asleep. Pending events and counters go first. */
  async stop(): Promise<void> {
    if (!this.session) return;
    // Only a relay says the Mac went to sleep: `connect pair` / `revoke` in another terminal
    // stop a management-only instance while the relay keeps running (Codex review, ios-connect).
    const relaying = Boolean(this.unsubscribeHub);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.unsubscribeHub?.();
    this.unsubscribeHub = undefined;
    this.opts.hub.onPublish?.(undefined);
    unwatchFile(this.file, this.onStateFile);
    for (const u of this.listeners.values()) u();
    this.listeners.clear();
    await this.queue.catch(() => {});
    await this.flushEvents().catch(() => {});
    // A meeting still open when the relay stops is over as far as the phone can tell: mark it
    // so, or it would sit in the phones' live-meeting query until its TTL.
    if (this.live) {
      await this.writeMeeting(false).catch(() => {});
      this.live = undefined;
    }
    if (relaying && this.state.enabled && this.state.macId) {
      await updateDoc(doc(this.db, paths.mac(this.U, this.M)), {
        awake: false,
        lastSeen: serverTimestamp(),
      }).catch(() => {});
      this.count('writes');
      await this.flushUsage().catch(() => {});
    }
    await this.session.close();
    this.session = null;
  }

  /**
   * The Mac is about to sleep (ADR-074): say so now, so a phone away from home reads "asleep
   * since 9:40" at once instead of after 2.5 missed heartbeats. Only while relaying.
   */
  async sleeping(): Promise<void> {
    if (!this.unsubscribeHub || !this.state.enabled || !this.state.macId) return;
    await updateDoc(doc(this.db, paths.mac(this.U, this.M)), {
      awake: false,
      lastSeen: serverTimestamp(),
    });
    this.count('writes');
  }

  /** Awake again: the next heartbeat could be ten minutes off, so say it now. */
  async woke(): Promise<void> {
    if (!this.unsubscribeHub) return;
    await this.beat();
  }

  private async beat(): Promise<void> {
    await updateDoc(doc(this.db, paths.mac(this.U, this.M)), {
      awake: true,
      lastSeen: serverTimestamp(),
    });
    this.count('writes');
    // Counters hourly, not every beat: they cost a write too.
    if (++this.beats % 6 === 0) await this.flushUsage();
  }

  /** Adds this period's operation counts to the month's usage document. */
  async flushUsage(): Promise<void> {
    const o = { ...this.ops };
    if (!o.reads && !o.writes && !o.deletes && !o.commands) return;
    for (const k of Object.keys(this.ops) as (keyof Ops)[]) this.ops[k] = 0;
    this.count('writes');
    await setDoc(
      doc(this.db, paths.usage(this.U, monthOf(this.now()), this.M)),
      {
        reads: increment(o.reads),
        writes: increment(o.writes + 1),
        deletes: increment(o.deletes),
        bytes: increment(o.bytes),
        commands: increment(o.commands),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  }

  private requireOn(): void {
    this.reload();
    if (!this.enabled || !this.state.uid || !this.state.macId)
      throw new Error('Connect is off on this Mac. Turn it on first.');
  }

  // ── the mailbox ────────────────────────────────────────────────────────────────────────

  /** Listens to newly paired phones and drops revoked ones after another process changed them. */
  private onStateFile = (): void => {
    if (!this.unsubscribeHub) return;
    this.reload();
    for (const [P, rec] of Object.entries(this.state.phones ?? {})) {
      if (!rec.revokedAt) this.listen(P);
      else {
        this.listeners.get(P)?.();
        this.listeners.delete(P);
      }
    }
  };

  private listen(P: string): void {
    if (this.listeners.has(P)) return;
    const q = query(
      collection(this.db, paths.commands(this.U, this.M, P)),
      orderBy('createdAt'),
      limit(100),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const added = snap.docChanges().filter((c) => c.type === 'added');
        this.count('reads', Math.max(1, added.length));
        for (const c of added) this.enqueue(P, c.doc);
      },
      (err) => this.log(`mailbox ${P.slice(0, 6)}…: ${err.message}`),
    );
    this.listeners.set(P, unsub);
  }

  private enqueue(P: string, d: QueryDocumentSnapshot): void {
    if (this.inFlight.has(d.id)) return;
    this.inFlight.add(d.id);
    this.queue = this.queue
      .then(() => this.process(P, d))
      .catch((err: Error) => this.log(`command ${d.id}: ${err.message}`))
      .finally(() => this.inFlight.delete(d.id));
  }

  /** Drains every paired phone's mailbox once (on wake, or without listeners). */
  async drain(): Promise<number> {
    this.requireOn();
    await this.signIn(false);
    let n = 0;
    for (const [P, rec] of Object.entries(this.state.phones ?? {})) {
      if (rec.revokedAt) continue;
      const snap = await getDocs(
        query(
          collection(this.db, paths.commands(this.U, this.M, P)),
          orderBy('createdAt'),
          limit(100),
        ),
      );
      this.count('reads', Math.max(1, snap.size));
      for (const d of snap.docs) {
        this.enqueue(P, d);
        n++;
      }
    }
    await this.queue;
    return n;
  }

  /**
   * One command: open it with that phone's command key, hand it to the hub (which applies a
   * command id once, LAN or cloud), then in one batch write the sealed receipt and delete it.
   */
  private async process(P: string, d: QueryDocumentSnapshot): Promise<void> {
    const C = d.id;
    // Checked here, not when it was queued: a phone revoked meanwhile gets nothing run.
    this.reload();
    const rec = this.state.phones?.[P];
    if (!rec || rec.revokedAt) {
      await deleteDoc(d.ref).catch(() => {});
      this.count('deletes');
      return;
    }
    const pairKey = this.pairKey(P);
    const now = this.now();
    let result: PhoneEnvelope;
    let env: PhoneEnvelope | null = null;
    let problem = "Your Mac couldn't read this. Pair the phone again.";
    try {
      env = parseEnvelope(
        open(keys.command(pairKey, this.U, this.M, P), d.ref.path, d.data().sealed, {
          p: 'command',
          now,
        }),
      );
    } catch (err) {
      if (err instanceof SealError && err.reason === 'expired')
        problem = 'This waited too long for your Mac, so it was not done.';
      this.log(`command ${C} from ${P.slice(0, 6)}…: ${(err as Error).message}`);
    }
    // The document id is the command id the hub de-duplicates on; the AAD already binds the
    // path, and this binds the envelope inside to it.
    if (!env || env.id !== C || env.from !== 'phone' || env.body.kind !== 'call') {
      result = envelope('mac', { kind: 'result', for: C, ok: false, error: { message: problem } });
    } else {
      result = await this.opts.hub.handle(env, { connect: P });
      this.count('commands');
    }
    // Revoked meanwhile (it left, `phone:leave`): its receipts are no longer its to read.
    if (this.state.phones?.[P]?.revokedAt) return;
    await this.writeReceipt(P, C, result);
  }

  private async writeReceipt(P: string, C: string, result: PhoneEnvelope): Promise<void> {
    const path = paths.receipt(this.U, this.M, P, C);
    const key = keys.receipt(this.pairKey(P), this.U, this.M, P);
    const expiresAt = this.now() + RECEIPT_TTL_MS;
    const header = { p: 'receipt' as const, e: this.epoch, x: expiresAt };
    let sealed = seal(key, path, header, result);
    if (sealed.c.length > LIMITS.receipt && result.body.kind === 'result') {
      // Too big to relay (a large listing): say so instead of failing the write.
      sealed = seal(key, path, header, {
        ...result,
        body: { kind: 'result', for: C, ok: result.body.ok, result: { tooLarge: true } },
      });
    }
    const b = writeBatch(this.db);
    b.set(doc(this.db, path), {
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAt),
      sealed,
    });
    b.delete(doc(this.db, paths.command(this.U, this.M, P, C)));
    await b.commit();
    this.count('writes', 1, sealed.c.length);
    this.count('deletes');
  }

  // ── snapshots ──────────────────────────────────────────────────────────────────────────

  /**
   * Publishes a snapshot soon: bursts coalesce into one write, and one document is written at
   * most once a minute (the latest state wins). `project`: the loop's name, or for a board its
   * key ('' or null: the account's).
   */
  schedule(name: SnapshotName | SnapshotRef, project?: string | null): void {
    if (!this.unsubscribeHub) return;
    const ref = toRef(name, project);
    const key = publishedId(ref);
    if (this.timers.has(key)) return;
    const every = this.opts.snapshotEveryMs ?? 60_000;
    const wait = Math.max(
      this.opts.debounceMs ?? 2000,
      (this.lastPublish.get(key) ?? 0) + every - this.now(),
    );
    const t = setTimeout(() => {
      this.timers.delete(key);
      this.queue = this.queue.then(() =>
        this.publish(ref).catch((err: Error) => this.log(`publish: ${err.message}`)),
      );
    }, wait);
    t.unref?.();
    this.timers.set(key, t);
  }

  /** Seals and writes one snapshot now. Returns the document id. */
  async publish(name: SnapshotName | SnapshotRef, project?: string | null): Promise<string> {
    this.requireOn();
    await this.signIn(false);
    this.reload();
    return this.publishEnvelope(await this.opts.hub.snapshot(toRef(name, project)));
  }

  /**
   * Writes a snapshot now, for a phone that asked for it through Connect, unless it was written
   * in the last few seconds (a phone refreshing over and over costs one write, not many).
   */
  async publishNow(ref: SnapshotRef): Promise<void> {
    if (this.now() - (this.lastPublish.get(publishedId(ref)) ?? 0) < 3000) return;
    const run = this.asked.then(() => this.publish(ref));
    this.asked = run.catch(() => undefined);
    await run;
  }

  /** Opaque, stable id for a board's snapshot document (ADR-067): its loop's name stays inside. */
  boardId(key: string | null): string {
    if (!this.state.idKey) throw new Error('Connect is off.');
    const h = createHmac('sha256', fromB64url(this.state.idKey))
      .update(`board:${key ?? ''}`)
      .digest('hex');
    return `board-${h.slice(0, 24)}`;
  }

  /** Seals and writes a snapshot envelope the hub made. Returns the document id. */
  private async publishEnvelope(env: PhoneEnvelope): Promise<string> {
    if (env.body.kind !== 'snapshot') throw new Error('Not a snapshot.');
    const body = env.body;
    const ref: SnapshotRef =
      body.name === 'loop'
        ? { name: 'loop', project: body.project }
        : body.name === 'board'
          ? { name: 'board', board: body.board }
          : { name: body.name };
    if (body.name === 'home') {
      // The phone finds each loop's document by this id; the name stays inside the ciphertext.
      const loops = body.data.loops.map((l: LoopSummary) => ({
        ...l,
        cloudId: this.loopId(l.name),
      }));
      env.body = { ...body, data: { ...body.data, loops } };
      // A loop whose summary changed gets its detail republished, so the phone can read it
      // (minutes, the shelf, questions) while the Mac is off.
      for (const l of loops) {
        const h = createHmac('sha256', 'loop').update(JSON.stringify(l)).digest('hex');
        if (this.loopHashes.get(l.name) === h) continue;
        this.loopHashes.set(l.name, h);
        this.schedule('loop', l.name);
      }
    }
    if (body.name === 'moodboards') {
      // Each board's document by an opaque id, as loops; a board whose pins changed is
      // republished, so a phone can open it while the Mac sleeps (ADR-067).
      const boards = body.data.boards.map((b) => ({ ...b, cloudId: this.boardId(b.key) }));
      env.body = { ...body, data: { ...body.data, boards } };
      const byKey = new Map(boards.map((b) => [b.key ?? '', b]));
      for (const b of boards) {
        const k = `board:${b.key ?? ''}`;
        // A sub-loop's board shows its loop's pins too: it changes when they do.
        const parent = b.parent ? byKey.get(b.parent) : undefined;
        const h = `${b.count}|${b.updatedAt ?? ''}|${b.title}|${parent?.updatedAt ?? ''}`;
        if (this.loopHashes.get(k) === h) continue;
        this.loopHashes.set(k, h);
        this.schedule({ name: 'board', board: b.key });
      }
    }
    const S =
      ref.name === 'loop'
        ? this.loopId(ref.project)
        : ref.name === 'board'
          ? this.boardId(ref.board)
          : ref.name;
    const path = paths.snapshot(this.U, this.M, S);
    const rev = Math.max((this.state.revs?.[path] ?? 0) + 1, this.now());
    const e = this.epoch;
    const key = keys.snapshot(this.spaceKey(e), this.U, this.M, e);
    const header = { p: 'snapshot' as const, e, r: rev };
    let sealed = seal(key, path, header, env);
    const sb = env.body;
    if (sealed.c.length > LIMITS.snapshot && sb.kind === 'snapshot') {
      // Pictures are the bulk; the phone can live without them (it asks for one when shown).
      if (sb.name === 'home') {
        // Each loop's picture (ADR-080) goes bare: the phone shows its colour and pattern.
        const loops = sb.data.loops.map((l: LoopSummary) =>
          l.visual?.jpeg ? { ...l, visual: { ...l.visual, jpeg: undefined } } : l,
        );
        sealed = seal(key, path, header, { ...env, body: { ...sb, data: { ...sb.data, loops } } });
      } else if (sb.name === 'loop') {
        const data = { ...sb.data, work: sb.data.work.map(({ thumb: _t, ...w }) => w) };
        sealed = seal(key, path, header, { ...env, body: { ...sb, data } });
      } else if (sb.name === 'board') {
        const bare = (p: (typeof sb.data.pins)[number]) => {
          const { thumb: _t, ...rest } = p;
          return rest;
        };
        const data = {
          ...sb.data,
          pins: sb.data.pins.map(bare),
          ...(sb.data.fromAbove && { fromAbove: sb.data.fromAbove.map(bare) }),
        };
        sealed = seal(key, path, header, { ...env, body: { ...sb, data } });
      } else if (sb.name === 'moodboards') {
        const data = { ...sb.data, boards: sb.data.boards.map(({ cover: _c, ...b }) => b) };
        sealed = seal(key, path, header, { ...env, body: { ...sb, data } });
      }
    }
    if (sealed.c.length > LIMITS.snapshot)
      throw new Error(`The ${ref.name} snapshot is too large.`);
    await setDoc(doc(this.db, path), {
      updatedAt: serverTimestamp(),
      size: sealed.c.length,
      sealed,
    });
    this.count('writes', 1, sealed.c.length);
    const id = publishedId(ref);
    this.mutate((st) => {
      st.revs = { ...st.revs, [path]: Math.max(st.revs?.[path] ?? 0, rev) };
      st.published = [...new Set([...(st.published ?? []), id])];
    });
    this.lastPublish.set(id, this.now());

    return S;
  }

  private async republish(): Promise<void> {
    for (const id of this.state.published ?? []) {
      const ref = fromPublishedId(id);
      if (!ref) continue;
      if (ref.name === 'home') await this.publish(ref);
      else await this.publish(ref).catch(() => {});
    }
    if (this.live) await this.writeMeeting(true);
  }

  // ── live meetings ──────────────────────────────────────────────────────────────────────

  private onEvents(env: PhoneEnvelope): void {
    if (env.body.kind === 'snapshot') {
      // The hub sends a fresh snapshot after something changes: write the latest, at most once a
      // minute per document.
      const b = env.body;
      this.schedule(
        b.name === 'loop'
          ? { name: 'loop', project: b.project }
          : b.name === 'board'
            ? { name: 'board', board: b.board }
            : { name: b.name },
      );
      return;
    }
    if (env.body.kind !== 'events') return;
    // `booked` belongs to the meeting it happens in (the phone's After card offers the next
    // one); it never opens a meeting document by itself.
    const events = env.body.events
      .filter((e) => MEETING_EVENTS.has(e.type) || (e.type === 'booked' && this.live))
      .map(trimEvent);
    if (!events.length) return;
    this.pending.push(...events);
    if (!this.live) {
      this.live = { id: newMacId(), seq: 0, rev: 0, boot: env.body.boot };
      const ready = this.writeMeeting(true).catch((err: Error) =>
        this.log(`meeting: ${err.message}`),
      );
      this.queue = this.queue.then(() => ready);
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        this.queue = this.queue.then(() =>
          this.flushEvents().catch((err: Error) => this.log(`events: ${err.message}`)),
        );
      }, this.opts.eventsMs ?? 750);
      this.flushTimer.unref?.();
    }
  }

  private async writeMeeting(isLive: boolean): Promise<void> {
    if (!this.live) return;
    const e = this.epoch;
    const path = paths.meeting(this.U, this.M, this.live.id);
    const rev = ++this.live.rev;
    const expiresAt = this.now() + EVENTS_TTL_MS;
    const sealed = seal(
      keys.meeting(this.spaceKey(e), this.U, this.M, e),
      path,
      { p: 'meeting', e, r: rev, x: expiresAt },
      { live: isLive, seq: this.live.seq, boot: this.live.boot },
    );
    const ref = doc(this.db, path);
    const data = {
      live: isLive,
      updatedAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAt),
      sealed,
    };
    if (rev === 1) await setDoc(ref, { ...data, startedAt: serverTimestamp() });
    else await updateDoc(ref, data);
    this.count('writes');
  }

  /** Writes what gathered as one sealed, immutable batch. */
  private async flushEvents(): Promise<void> {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const live = this.live;
    if (!live || !this.pending.length) return;
    const batch = this.pending.splice(0, 200);
    const seq = live.seq++;
    const e = this.epoch;
    const path = paths.eventBatch(this.U, this.M, live.id, seq);
    const expiresAt = this.now() + EVENTS_TTL_MS;
    const sealed: Sealed = seal(
      keys.events(this.spaceKey(e), this.U, this.M, e),
      path,
      { p: 'events', e, r: seq, x: expiresAt },
      envelope('mac', { kind: 'events', seq, boot: live.boot, events: batch }),
    );
    if (sealed.c.length > LIMITS.events) {
      this.log(`event batch ${seq} too large; dropped`);
      return;
    }
    await setDoc(doc(this.db, path), {
      seq,
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(expiresAt),
      sealed,
    });
    this.count('writes', 1, sealed.c.length);
    if (batch.some((ev) => ev.type === 'meeting-ended')) {
      await this.writeMeeting(false);
      this.live = undefined;
    }
    if (this.pending.length) await this.flushEvents();
  }
}

/** Keeps meeting events phone-sized: no screenshots, no local URLs, no long blobs. */
function trimEvent(e: PhoneEvent): PhoneEvent {
  const { images: _i, url: _u, ...rest } = e as PhoneEvent & { images?: unknown; url?: unknown };
  return rest;
}

/** True when `connect.json` says Connect is on, without touching the network. */
export function connectEnabled(home = inloopHome()): boolean {
  const f = join(home, 'connect.json');
  if (!existsSync(f)) return false;
  try {
    return (JSON.parse(readFileSync(f, 'utf8')) as ConnectState).enabled === true;
  } catch {
    return false;
  }
}

/** The id a snapshot is remembered by in connect.json (`published`): its name, and its loop or board. */
function publishedId(r: SnapshotRef): string {
  if (r.name === 'loop') return `loop:${r.project}`;
  if (r.name === 'board') return `board:${r.board ?? ''}`;
  return r.name;
}

function fromPublishedId(id: string): SnapshotRef | undefined {
  if (id.startsWith('loop:')) return { name: 'loop', project: id.slice(5) };
  if (id.startsWith('board:')) return { name: 'board', board: id.slice(6) || null };
  if (id === 'home' || id === 'moodboards' || id === 'catalog' || id === 'settings')
    return { name: id };
  return undefined;
}

function toRef(name: SnapshotName | SnapshotRef, project?: string | null): SnapshotRef {
  if (typeof name === 'object') return name;
  if (name === 'loop') return { name, project: project ?? '' };
  if (name === 'board') return { name, board: project || null };
  return { name };
}
