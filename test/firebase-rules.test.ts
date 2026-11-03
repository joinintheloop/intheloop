import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  type Firestore,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newInviteId, paths } from '../src/phone/cloud-model.js';
import { newKey, type Purpose, seal } from '../src/phone/crypto.js';

/**
 * Connect's security rules (firebase/firestore.rules, ADR-041) against the Firestore emulator.
 * Runs only when the emulator is up: `npm run test:rules`.
 */
const host = process.env.FIRESTORE_EMULATOR_HOST;
const U = 'macOwnerUid';
const M = 'mac0123456789abcdef';
const P = 'phoneUidOne';
const Q = 'phoneUidTwo';
const EVIL = 'someoneElse';
const KEY = newKey();
const sealed = (
  p: Purpose,
  o: { e?: number; r?: number; x?: number } = {},
  body: unknown = { ok: 1 },
) => seal(KEY, 'a/b', { p, ...o }, body);
const big = (p: Purpose, chars: number, o: { e?: number; r?: number; x?: number } = {}) => ({
  ...sealed(p, o),
  c: 'A'.repeat(chars),
});

describe.skipIf(!host)('Connect security rules (emulator)', () => {
  let env: RulesTestEnvironment;
  const db = (ctx: RulesTestContext) => ctx.firestore() as unknown as Firestore;
  const as = (uid: string | null) =>
    db(uid ? env.authenticatedContext(uid) : env.unauthenticatedContext());
  const seed = (fn: (d: Firestore) => Promise<unknown>) =>
    env.withSecurityRulesDisabled((ctx) => fn(db(ctx)).then(() => {}));

  beforeAll(async () => {
    const [h, port] = host!.split(':');
    env = await initializeTestEnvironment({
      projectId: 'demo-inloop',
      firestore: {
        host: h!,
        port: Number(port),
        rules: readFileSync(join(import.meta.dirname, '..', 'firebase', 'firestore.rules'), 'utf8'),
      },
    });
  }, 60_000);
  afterAll(async () => {
    await env?.clearFirestore();
    await env?.cleanup();
  });
  beforeEach(async () => {
    await env.clearFirestore();
  });

  // ── the real flow, step by step ──────────────────────────────────────────────────────────

  async function turnOn() {
    const mac = as(U);
    const b = writeBatch(mac);
    b.set(doc(mac, paths.user(U)), { ownerUid: U, schema: 1, createdAt: serverTimestamp() });
    b.set(doc(mac, paths.mac(U, M)), {
      authUid: U,
      active: true,
      epoch: 1,
      protocol: 2,
      createdAt: serverTimestamp(),
      lastSeen: serverTimestamp(),
      awake: true,
    });
    await assertSucceeds(b.commit());
  }

  let inviteExpiry = Timestamp.now();
  async function invite(ttlMs = 10 * 60_000) {
    const I = newInviteId();
    inviteExpiry = Timestamp.fromMillis(Date.now() + ttlMs);
    await assertSucceeds(
      setDoc(doc(as(U), paths.pairing(I)), {
        owner: U,
        mac: M,
        createdAt: serverTimestamp(),
        expiresAt: inviteExpiry,
        state: 'open',
        phone: null,
      }),
    );
    return I;
  }

  /** Claims carry their invite's expiry (so a TTL clears them); `exp` must match it. */
  const claimDoc = (uid: string, exp = inviteExpiry) => ({
    uid,
    createdAt: serverTimestamp(),
    expiresAt: exp,
    sealed: sealed('claim', { x: exp.toMillis() }),
  });

  function approveTx(I: string, phone: string, e = 1) {
    const mac = as(U);
    return runTransaction(mac, async (tx) => {
      const ref = doc(mac, paths.pairing(I));
      await tx.get(ref);
      tx.update(ref, { state: 'consumed', phone });
      tx.set(doc(mac, paths.device(U, M, phone)), {
        uid: phone,
        role: 'phone',
        invite: I,
        active: true,
        createdAt: serverTimestamp(),
        sealed: sealed('label', { e }),
      });
      tx.set(doc(mac, paths.wrap(U, M, phone, e)), {
        epoch: e,
        createdAt: serverTimestamp(),
        sealed: sealed('wrap', { e }),
      });
    });
  }

  async function paired(phone = P) {
    await turnOn();
    const I = await invite();
    await assertSucceeds(getDoc(doc(as(phone), paths.pairing(I))));
    await assertSucceeds(setDoc(doc(as(phone), paths.claim(I, phone)), claimDoc(phone)));
    await assertSucceeds(approveTx(I, phone));
    return I;
  }

  const command = (from: string, o: { e?: number; ttl?: number; cls?: string } = {}) => {
    const x = Date.now() + (o.ttl ?? 86_400_000);
    return {
      from,
      class: o.cls ?? 'durable',
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(x),
      sealed: sealed('command', { e: o.e ?? 1, x }),
    };
  };

  const snapshot = (r: number, e = 1, chars?: number) => {
    const s = chars ? big('snapshot', chars, { e, r }) : sealed('snapshot', { e, r });
    return { updatedAt: serverTimestamp(), size: s.c.length, sealed: s };
  };

  it('allows the real pairing flow and the mailbox lifecycle', async () => {
    const I = await paired();
    const phone = as(P);
    const mac = as(U);
    // The phone reads its membership, its key wrap and the Mac's state.
    await assertSucceeds(getDoc(doc(phone, paths.device(U, M, P))));
    await assertSucceeds(getDoc(doc(phone, paths.wrap(U, M, P, 1))));
    await assertSucceeds(getDoc(doc(phone, paths.mac(U, M))));
    await assertSucceeds(getDoc(doc(phone, paths.pairing(I))));
    // The Mac publishes; the phone reads.
    await assertSucceeds(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(10)));
    await assertSucceeds(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(11)));
    await assertSucceeds(getDoc(doc(phone, paths.snapshot(U, M, 'home'))));
    await assertSucceeds(getDocs(query(collection(phone, paths.snapshots(U, M)), limit(50))));
    // The phone queues a command; the Mac lists, answers and deletes it in one batch.
    const C = 'cmd-0001';
    await assertSucceeds(setDoc(doc(phone, paths.command(U, M, P, C)), command(P)));
    await assertSucceeds(
      setDoc(
        doc(phone, paths.command(U, M, P, 'cmd-live')),
        command(P, { cls: 'live', ttl: 60_000 }),
      ),
    );
    await assertSucceeds(
      getDocs(query(collection(mac, paths.commands(U, M, P)), orderBy('createdAt'), limit(100))),
    );
    const x = Date.now() + 86_400_000;
    const b = writeBatch(mac);
    b.set(doc(mac, paths.receipt(U, M, P, C)), {
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(x),
      sealed: sealed('receipt', { e: 1, x }),
    });
    b.delete(doc(mac, paths.command(U, M, P, C)));
    await assertSucceeds(b.commit());
    await assertSucceeds(getDoc(doc(phone, paths.receipt(U, M, P, C))));
    await assertSucceeds(deleteDoc(doc(phone, paths.receipt(U, M, P, C))));
    // Live meeting events.
    const ex = Date.now() + 3_600_000;
    await assertSucceeds(
      setDoc(doc(mac, paths.meeting(U, M, 'mtg1')), {
        live: true,
        startedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(ex),
        sealed: sealed('meeting', { e: 1, r: 1, x: ex }),
      }),
    );
    await assertSucceeds(
      setDoc(doc(mac, paths.eventBatch(U, M, 'mtg1', 0)), {
        seq: 0,
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(ex),
        sealed: sealed('events', { e: 1, r: 0, x: ex }),
      }),
    );
    await assertSucceeds(
      getDocs(query(collection(phone, paths.meetings(U, M)), where('live', '==', true), limit(5))),
    );
    await assertSucceeds(
      getDocs(query(collection(phone, paths.events(U, M, 'mtg1')), orderBy('seq'), limit(200))),
    );
    // Usage: the Mac counts, the owner reads.
    const usage = doc(mac, paths.usage(U, '2026-10', M));
    await assertSucceeds(
      setDoc(
        usage,
        { reads: increment(3), writes: increment(2), updatedAt: serverTimestamp() },
        { merge: true },
      ),
    );
    await assertSucceeds(
      setDoc(usage, { reads: increment(1), updatedAt: serverTimestamp() }, { merge: true }),
    );
    await assertSucceeds(getDoc(usage));
    // Heartbeat.
    await assertSucceeds(
      updateDoc(doc(mac, paths.mac(U, M)), { awake: false, lastSeen: serverTimestamp() }),
    );
  });

  it('denies the unauthenticated everything', async () => {
    await paired();
    const anon = as(null);
    await assertFails(getDoc(doc(anon, paths.user(U))));
    await assertFails(getDoc(doc(anon, paths.mac(U, M))));
    await assertFails(getDoc(doc(anon, paths.snapshot(U, M, 'home'))));
    await assertFails(
      setDoc(doc(anon, paths.user('x')), {
        ownerUid: 'x',
        schema: 1,
        createdAt: serverTimestamp(),
      }),
    );
    const I = await invite();
    await assertFails(getDoc(doc(anon, paths.pairing(I))));
    await assertFails(setDoc(doc(anon, paths.claim(I, 'x')), claimDoc('x')));
  });

  it('denies a foreign uid: no reads, no writes, no account under someone else', async () => {
    await paired();
    await seed((d) =>
      setDoc(doc(d, paths.snapshot(U, M, 'home')), { ...snapshot(1), updatedAt: Timestamp.now() }),
    );
    const evil = as(EVIL);
    await assertFails(getDoc(doc(evil, paths.user(U))));
    await assertFails(getDoc(doc(evil, paths.mac(U, M))));
    await assertFails(getDoc(doc(evil, paths.snapshot(U, M, 'home'))));
    await assertFails(getDoc(doc(evil, paths.wrap(U, M, P, 1))));
    await assertFails(getDoc(doc(evil, paths.device(U, M, P))));
    await assertFails(setDoc(doc(evil, paths.snapshot(U, M, 'home')), snapshot(99)));
    await assertFails(updateDoc(doc(evil, paths.mac(U, M)), { epoch: 2 }));
    await assertFails(
      setDoc(doc(evil, paths.user(U)), { ownerUid: U, schema: 1, createdAt: serverTimestamp() }),
    );
    // Its own account can't claim someone else's uid either.
    await assertFails(
      setDoc(doc(evil, paths.user(EVIL)), { ownerUid: U, schema: 1, createdAt: serverTimestamp() }),
    );
    await assertFails(setDoc(doc(evil, paths.command(U, M, EVIL, 'c1')), command(EVIL)));
  });

  it('denies self-admission: a phone can never write its own membership or key', async () => {
    await turnOn();
    const I = await invite();
    const phone = as(P);
    // A claim only under the caller's own uid.
    await assertFails(setDoc(doc(phone, paths.claim(I, Q)), claimDoc(Q)));
    await assertFails(setDoc(doc(phone, paths.claim(I, Q)), claimDoc(P)));
    // A claim lives exactly as long as its invite.
    await assertFails(
      setDoc(
        doc(phone, paths.claim(I, P)),
        claimDoc(P, Timestamp.fromMillis(inviteExpiry.toMillis() + 60_000)),
      ),
    );
    await assertSucceeds(setDoc(doc(phone, paths.claim(I, P)), claimDoc(P)));
    await assertFails(updateDoc(doc(phone, paths.claim(I, P)), { uid: P }));
    const device = {
      uid: P,
      role: 'phone',
      invite: I,
      active: true,
      createdAt: serverTimestamp(),
    };
    await assertFails(setDoc(doc(phone, paths.device(U, M, P)), device));
    // Not even alongside consuming the invite itself.
    const b = writeBatch(phone);
    b.update(doc(phone, paths.pairing(I)), { state: 'consumed', phone: P });
    b.set(doc(phone, paths.device(U, M, P)), device);
    await assertFails(b.commit());
    await assertFails(
      setDoc(doc(phone, paths.wrap(U, M, P, 1)), {
        epoch: 1,
        createdAt: serverTimestamp(),
        sealed: sealed('wrap', { e: 1 }),
      }),
    );
    // And the Mac itself can't admit without consuming the invite in the same write.
    await assertFails(setDoc(doc(as(U), paths.device(U, M, P)), device));
    // Nor consume it for a phone without a claim.
    await assertFails(approveTx(I, Q));
  });

  it('denies a replayed invite: one invite admits one phone, once', async () => {
    const I = await paired(P);
    await assertFails(setDoc(doc(as(Q), paths.claim(I, Q)), claimDoc(Q)));
    await seed((d) =>
      setDoc(doc(d, paths.claim(I, Q)), {
        uid: Q,
        createdAt: Timestamp.now(),
        sealed: sealed('claim'),
      }),
    );
    await assertFails(approveTx(I, Q));
    const mac = as(U);
    const b = writeBatch(mac);
    b.set(doc(mac, paths.device(U, M, Q)), {
      uid: Q,
      role: 'phone',
      invite: I,
      active: true,
      createdAt: serverTimestamp(),
    });
    await assertFails(b.commit());
    // Never reopened, withdrawn after use, or re-pointed.
    await assertFails(updateDoc(doc(mac, paths.pairing(I)), { state: 'open', phone: null }));
    await assertFails(updateDoc(doc(mac, paths.pairing(I)), { state: 'revoked', phone: null }));
    await assertFails(updateDoc(doc(mac, paths.pairing(I)), { phone: Q }));
  });

  it('denies an expired invite and invites that live too long', async () => {
    await turnOn();
    const I = newInviteId();
    await seed((d) =>
      setDoc(doc(d, paths.pairing(I)), {
        owner: U,
        mac: M,
        createdAt: Timestamp.now(),
        expiresAt: Timestamp.fromMillis(Date.now() - 1000),
        state: 'open',
        phone: null,
      }),
    );
    await assertFails(getDoc(doc(as(P), paths.pairing(I))));
    await assertFails(setDoc(doc(as(P), paths.claim(I, P)), claimDoc(P)));
    await assertFails(invite(60 * 60_000));
    // Someone else's Mac id can't be used for an invite.
    await assertFails(
      setDoc(doc(as(EVIL), paths.pairing(newInviteId())), {
        owner: EVIL,
        mac: M,
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
        state: 'open',
        phone: null,
      }),
    );
  });

  it('denies a forged sender: a phone writes only its own mailbox, as itself', async () => {
    await paired(P);
    const I2 = await invite();
    await assertSucceeds(setDoc(doc(as(Q), paths.claim(I2, Q)), claimDoc(Q)));
    await assertSucceeds(approveTx(I2, Q));
    const phone = as(P);
    await assertFails(setDoc(doc(phone, paths.command(U, M, Q, 'c1')), command(Q)));
    await assertFails(setDoc(doc(phone, paths.command(U, M, Q, 'c1')), command(P)));
    await assertFails(setDoc(doc(phone, paths.command(U, M, P, 'c2')), command(Q)));
    // Nor read another phone's mailbox, membership or key.
    await assertFails(getDocs(query(collection(phone, paths.commands(U, M, Q)), limit(10))));
    await assertFails(getDoc(doc(phone, paths.device(U, M, Q))));
    await assertFails(getDoc(doc(phone, paths.wrap(U, M, Q, 1))));
    // Commands are immutable: no edits, no deletes by the phone.
    await assertSucceeds(setDoc(doc(phone, paths.command(U, M, P, 'c3')), command(P)));
    await assertFails(updateDoc(doc(phone, paths.command(U, M, P, 'c3')), { class: 'live' }));
    await assertFails(deleteDoc(doc(phone, paths.command(U, M, P, 'c3'))));
  });

  it('denies bad commands: stale epoch, too long a life, extra fields', async () => {
    await paired();
    const phone = as(P);
    await assertFails(setDoc(doc(phone, paths.command(U, M, P, 'c1')), command(P, { e: 2 })));
    await assertFails(
      setDoc(doc(phone, paths.command(U, M, P, 'c2')), command(P, { ttl: 40 * 86_400_000 })),
    );
    await assertFails(
      setDoc(doc(phone, paths.command(U, M, P, 'c3')), command(P, { cls: 'live', ttl: 3_600_000 })),
    );
    await assertFails(
      setDoc(doc(phone, paths.command(U, M, P, 'c4')), { ...command(P), role: 'mac' }),
    );
    const ok = command(P);
    await assertFails(
      setDoc(doc(phone, paths.command(U, M, P, 'c5')), {
        ...ok,
        sealed: { ...ok.sealed, x: ok.sealed.x + 1 },
      }),
    );
  });

  it('denies a revoked phone everything', async () => {
    await paired(P);
    const mac = as(U);
    await assertSucceeds(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(5)));
    const b = writeBatch(mac);
    b.update(doc(mac, paths.device(U, M, P)), { active: false });
    b.update(doc(mac, paths.mac(U, M)), { epoch: 2 });
    await assertSucceeds(b.commit());
    const phone = as(P);
    await assertSucceeds(getDoc(doc(phone, paths.device(U, M, P)))); // it may learn it was revoked
    await assertFails(getDoc(doc(phone, paths.snapshot(U, M, 'home'))));
    await assertFails(getDoc(doc(phone, paths.mac(U, M))));
    await assertFails(getDoc(doc(phone, paths.wrap(U, M, P, 1))));
    await assertFails(setDoc(doc(phone, paths.command(U, M, P, 'c1')), command(P, { e: 2 })));
    // Revocation is one-way, and no new key is wrapped for a revoked phone.
    await assertFails(updateDoc(doc(mac, paths.device(U, M, P)), { active: true }));
    await assertFails(
      setDoc(doc(mac, paths.wrap(U, M, P, 2)), {
        epoch: 2,
        createdAt: serverTimestamp(),
        sealed: sealed('wrap', { e: 2 }),
      }),
    );
  });

  it('denies phones writing snapshots, receipts, events, usage or the Mac', async () => {
    await paired();
    const phone = as(P);
    const x = Date.now() + 60_000;
    await assertFails(setDoc(doc(phone, paths.snapshot(U, M, 'home')), snapshot(5)));
    await assertFails(
      setDoc(doc(phone, paths.receipt(U, M, P, 'c1')), {
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(x),
        sealed: sealed('receipt', { e: 1, x }),
      }),
    );
    await assertFails(
      setDoc(doc(phone, paths.eventBatch(U, M, 's', 0)), {
        seq: 0,
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromMillis(x),
        sealed: sealed('events', { e: 1, r: 0, x }),
      }),
    );
    await assertFails(
      setDoc(doc(phone, paths.usage(U, '2026-10', M)), { reads: 1, updatedAt: serverTimestamp() }),
    );
    await assertFails(getDoc(doc(phone, paths.usage(U, '2026-10', M))));
    await assertFails(
      updateDoc(doc(phone, paths.mac(U, M)), { awake: true, lastSeen: serverTimestamp() }),
    );
    await assertFails(getDoc(doc(phone, paths.user(U))));
  });

  it('denies oversized payloads and rolled-back or wrong-epoch content', async () => {
    await paired();
    const mac = as(U);
    await assertFails(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(5, 1, 700_004)));
    await assertSucceeds(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(5)));
    await assertFails(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(4)));
    await assertFails(setDoc(doc(mac, paths.snapshot(U, M, 'home')), snapshot(6, 2)));
    const x = Date.now() + 86_400_000;
    await assertFails(
      setDoc(doc(as(P), paths.command(U, M, P, 'c1')), {
        ...command(P),
        expiresAt: Timestamp.fromMillis(x),
        sealed: big('command', 65_540, { e: 1, x }),
      }),
    );
    const I = await invite();
    await assertFails(
      setDoc(doc(as(Q), paths.claim(I, Q)), {
        uid: Q,
        createdAt: serverTimestamp(),
        sealed: big('claim', 8_196),
      }),
    );
    // Usage counters only go up.
    const usage = doc(mac, paths.usage(U, '2026-10', M));
    await assertSucceeds(setDoc(usage, { reads: 5, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(usage, { reads: 1, updatedAt: serverTimestamp() }));
  });

  it('denies illegal queries: no listing invites, unbounded lists or collection groups', async () => {
    await paired();
    const phone = as(P);
    const mac = as(U);
    await assertFails(getDocs(query(collection(phone, 'pairings'), limit(10))));
    await assertFails(getDocs(query(collection(mac, 'pairings'), limit(10))));
    await assertFails(getDocs(collection(phone, paths.snapshots(U, M))));
    await assertFails(getDocs(query(collection(phone, paths.snapshots(U, M)), limit(500))));
    await assertFails(getDocs(query(collectionGroup(mac, 'commands'), limit(10))));
    await assertFails(getDocs(query(collectionGroup(phone, 'snapshots'), limit(10))));
    await assertFails(getDocs(query(collection(phone, `${paths.mac(U, M)}/devices`), limit(10))));
    await assertFails(getDocs(query(collection(phone, 'users'), limit(10))));
    await assertFails(getDocs(query(collection(as(EVIL), `${paths.user(U)}/usage`), limit(10))));
    await assertFails(getDocs(query(collection(as(EVIL), `${paths.user(U)}/macs`), limit(10))));
    expect(true).toBe(true);
  });
});
