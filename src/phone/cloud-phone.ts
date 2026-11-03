import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import {
  type ClaimPayload,
  type ConnectInvite,
  DURABLE_TTL_MS,
  keys,
  LIVE_TTL_MS,
  newChallenge,
  paths,
  type WrapPayload,
} from './cloud-model.js';
import { fromB64url, open, seal } from './crypto.js';
import { type CloudSession, type Emulators, openSession, retryOffline } from './firebase.js';
import { envelope, type PhoneEnvelope, type PhoneMethod, parseEnvelope } from './protocol.js';

/**
 * Connect, the phone side, in TypeScript: the reference the Swift `CloudTransport` follows
 * (ADR-041), and the "phone" in the end-to-end tests. Same crypto, same paths, its own
 * anonymous identity; it can only do what the rules let a paired phone do.
 */
export interface PhoneOptions {
  name: string;
  /** Where its identity persists (a test file); omit for in-memory. */
  file?: string;
  emulators?: Emulators;
}

export class ConnectPhone {
  private pairKey?: Buffer;
  private invite?: ConnectInvite;
  private challenge?: string;
  /** Space keys by epoch, from the Mac's wraps. On iOS: the Keychain. */
  readonly spaceKeys = new Map<number, Buffer>();
  /** Highest revision accepted per path: an older one is a replay. */
  private seen = new Map<string, number>();
  /** Last event batch accepted, per meeting. */
  private eventCursor = new Map<string, number>();
  macName?: string;

  private constructor(readonly session: CloudSession) {}

  static async open(o: PhoneOptions): Promise<ConnectPhone> {
    const s = await openSession({
      name: o.name,
      ...(o.file && { file: o.file }),
      ...(o.emulators && { emulators: o.emulators }),
      create: true,
    });
    return new ConnectPhone(s!);
  }

  get uid() {
    return this.session.user.uid;
  }
  private get db() {
    return this.session.db;
  }
  private get U() {
    return this.invite!.owner;
  }
  private get M() {
    return this.invite!.mac;
  }

  /** Claims an invite scanned from the Mac's QR code. The Mac still has to say yes. */
  async claim(invite: ConnectInvite, label: string): Promise<void> {
    this.invite = invite;
    this.pairKey = invite.pairKey;
    const p = await retryOffline(() => getDoc(doc(this.db, paths.pairing(invite.invite))));
    if (!p.exists() || p.data().state !== 'open') throw new Error('This invite is used or gone.');
    this.challenge = newChallenge();
    const payload: ClaimPayload = {
      uid: this.uid,
      owner: invite.owner,
      mac: invite.mac,
      invite: invite.invite,
      challenge: this.challenge,
      label: label.slice(0, 40),
      at: Date.now(),
    };
    const path = paths.claim(invite.invite, this.uid);
    await setDoc(doc(this.db, path), {
      uid: this.uid,
      createdAt: serverTimestamp(),
      // Same as the invite's, so the claim expires (TTL) with it even if nobody approves it.
      expiresAt: Timestamp.fromMillis(invite.expiresAt),
      sealed: seal(
        keys.claim(invite.pairKey, invite.owner, invite.mac, invite.invite),
        path,
        { p: 'claim', x: invite.expiresAt },
        payload,
      ),
    });
  }

  /** Waits for the Mac's approval, then unwraps the space key. */
  async waitForApproval(timeoutMs = 60_000): Promise<void> {
    const ref = doc(this.db, paths.device(this.U, this.M, this.uid));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error('The Mac did not approve this phone in time.'));
      }, timeoutMs);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (snap.exists() && snap.data().active === true) {
            clearTimeout(timer);
            unsub();
            resolve();
          }
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
    await this.refreshKeys(true);
  }

  /** Reads the Mac's epoch and unwraps its key if this phone doesn't have it yet. */
  async refreshKeys(first = false): Promise<number> {
    const mac = await getDoc(doc(this.db, paths.mac(this.U, this.M)));
    const e = mac.data()?.epoch as number;
    if (this.spaceKeys.has(e)) return e;
    const path = paths.wrap(this.U, this.M, this.uid, e);
    const w = await getDoc(doc(this.db, path));
    if (!w.exists()) throw new Error('No key for this phone yet.');
    const wrap = open<WrapPayload>(
      keys.wrap(this.pairKey!, this.U, this.M, this.uid),
      path,
      w.data().sealed,
      { p: 'wrap', e },
    );
    if (wrap.epoch !== e) throw new Error('Key wrap for the wrong epoch.');
    if (first && wrap.challenge !== this.challenge) throw new Error('Key wrap for another claim.');
    this.spaceKeys.set(e, fromB64url(wrap.key));
    this.macName = wrap.mac;
    return e;
  }

  private openContent(
    path: string,
    sealed: unknown,
    p: 'snapshot' | 'events' | 'meeting',
  ): PhoneEnvelope | null {
    const e = (sealed as { e?: number })?.e ?? -1;
    const space = this.spaceKeys.get(e);
    if (!space) throw new Error(`No key for epoch ${e}: refresh keys.`);
    const k = keys[p](space, this.U, this.M, e);
    const raw = open(k, path, sealed, { p, e, minRev: this.seen.get(path) ?? 0 });
    this.seen.set(path, (sealed as { r: number }).r);
    return p === 'meeting' ? (raw as PhoneEnvelope) : parseEnvelope(raw);
  }

  /** The Mac's last published snapshot (home, or a loop's opaque id from home's `cloudId`). */
  async snapshot(id = 'home'): Promise<PhoneEnvelope | null> {
    const path = paths.snapshot(this.U, this.M, id);
    const d = await getDoc(doc(this.db, path));
    if (!d.exists()) return null;
    return this.openContent(path, d.data().sealed, 'snapshot');
  }

  /** Whether the Mac says it's awake, and when it last said anything. */
  async presence(): Promise<{ awake: boolean; lastSeen: number }> {
    const d = (await getDoc(doc(this.db, paths.mac(this.U, this.M)))).data();
    return { awake: d?.awake === true, lastSeen: (d?.lastSeen as Timestamp)?.toMillis() ?? 0 };
  }

  /** Queues a call for the Mac. Its id is the command id; resend the same id to retry. */
  async send(
    method: PhoneMethod,
    args: unknown[],
    kind: 'durable' | 'live' = 'durable',
    env = envelope('phone', { kind: 'call', method, args }),
  ): Promise<string> {
    const e = (await this.refreshKeys()) ?? 0;
    const C = env.id;
    const path = paths.command(this.U, this.M, this.uid, C);
    const expiresAt = Date.now() + (kind === 'live' ? LIVE_TTL_MS : DURABLE_TTL_MS);
    const ref = doc(this.db, path);
    try {
      await setDoc(ref, {
        from: this.uid,
        class: kind,
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(expiresAt),
        sealed: seal(
          keys.command(this.pairKey!, this.U, this.M, this.uid),
          path,
          { p: 'command', e, x: expiresAt },
          env,
        ),
      });
    } catch (err) {
      // A retry of a command already queued (or already answered): commands are immutable, so
      // the rules refuse the rewrite. That's success, not failure (Codex review).
      if ((err as { code?: string }).code !== 'permission-denied') throw err;
      const [pending, answered] = await Promise.all([
        getDoc(ref).catch(() => null),
        getDoc(doc(this.db, paths.receipt(this.U, this.M, this.uid, C))).catch(() => null),
      ]);
      if (!pending?.exists() && !answered?.exists()) throw err;
    }
    return C;
  }

  /** The Mac's answer to a command, once it has one. */
  async receipt(C: string): Promise<PhoneEnvelope | null> {
    const path = paths.receipt(this.U, this.M, this.uid, C);
    const d = await getDoc(doc(this.db, path));
    if (!d.exists()) return null;
    return parseEnvelope(
      open(keys.receipt(this.pairKey!, this.U, this.M, this.uid), path, d.data().sealed, {
        p: 'receipt',
      }),
    );
  }

  async waitForReceipt(C: string, timeoutMs = 30_000): Promise<PhoneEnvelope> {
    const ref = doc(this.db, paths.receipt(this.U, this.M, this.uid, C));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error('No answer from the Mac yet.'));
      }, timeoutMs);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (snap.exists()) {
            clearTimeout(timer);
            unsub();
            resolve();
          }
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
    return (await this.receipt(C))!;
  }

  /** The live meeting's event batches since the last call, decrypted, in order. */
  async liveEvents(): Promise<PhoneEnvelope[]> {
    const live = await getDocs(
      query(
        collection(this.db, paths.meetings(this.U, this.M)),
        where('live', '==', true),
        limit(5),
      ),
    );
    const out: PhoneEnvelope[] = [];
    for (const m of live.docs) {
      // Pages of 200 from the last batch this phone accepted (Codex review).
      for (;;) {
        const after = this.eventCursor.get(m.id) ?? -1;
        const evs = await getDocs(
          query(
            collection(this.db, `${m.ref.path}/events`),
            where('seq', '>', after),
            orderBy('seq'),
            limit(200),
          ),
        );
        for (const d of evs.docs) {
          const env = this.openContent(d.ref.path, d.data().sealed, 'events');
          if (env) out.push(env);
          this.eventCursor.set(m.id, d.data().seq as number);
        }
        if (evs.size < 200) break;
      }
    }
    return out;
  }

  async close(): Promise<void> {
    await this.session.close();
  }
}
