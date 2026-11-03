import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteUser } from 'firebase/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { createProject } from '../src/core/project/scaffold.js';
import { ConnectMac, type ConnectState } from '../src/phone/cloud.js';
import { parseInvite } from '../src/phone/cloud-model.js';
import { ConnectPhone } from '../src/phone/cloud-phone.js';
import { emulatorsFromEnv } from '../src/phone/firebase.js';
import { PhoneHost } from '../src/phone/host.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { pairedPhones } from '../src/phone/pairing.js';
import { roundTrip } from './connect-flow.js';
import { tmp } from './helpers.js';

/**
 * Connect end to end against the Firebase emulators (ADR-041): `npm run test:rules`.
 * Skipped when the emulators aren't up, so `npm run check` needs no Java.
 */
const emulators = emulatorsFromEnv();

describe.skipIf(!emulators)('Connect end to end (emulator)', () => {
  const saved = process.env.INLOOP_HOME;
  let home: string;
  beforeAll(async () => {
    home = tmp('inloop-connect-');
    process.env.INLOOP_HOME = home;
    await createProject('crumb', home);
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('pairs, relays encrypted snapshots and a queued note exactly once, revokes, and cleans up', async () => {
    const r = await roundTrip({ home, project: 'crumb', emulators: emulators! });
    expect(r.noteCount).toBe(1);
    expect(r.steps).toHaveLength(9);
    // Nothing is left in the cloud: list every document as the emulator's owner.
    const host = emulators!.firestore;
    const res = await fetch(
      `http://${host}/v1/projects/demo-inloop/databases/(default)/documents:runQuery`,
      {
        method: 'POST',
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        body: JSON.stringify({ structuredQuery: { from: [{ allDescendants: true }] } }),
      },
    );
    const rows = (await res.json()) as { document?: { name: string } }[];
    // Only this run's documents: its user tree and its invite.
    const left = rows
      .filter((x) => x.document)
      .map((x) => x.document!.name.split('/documents/')[1]!)
      .filter(
        (p) =>
          p.startsWith(`users/${r.macUid}`) || r.invites.some((i) => p.startsWith(`pairings/${i}`)),
      );
    expect(left).toEqual([]);
  }, 120_000);

  it('a relay that is running follows pair and revoke done by another process', async () => {
    const h = tmp('inloop-connect-2-');
    await createProject('crumb', h);
    const notes: string[] = [];
    const hub = new PhoneHub({
      service: {
        inMeeting: false,
        liveMeeting: () => undefined,
        summary: async (name) => ({ name, title: name }) as ProjectSummary,
        async call(method, args) {
          if (method === 'work:note') notes.push(String(args[1]));
          if (method === 'projects:list') return [];
          if (method === 'projects:calendar') return [];
          return { ok: true };
        },
      },
      ledger: new CommandLedger(join(h, 'phone-ledger.json')),
    });
    const relay = new ConnectMac({ hub, home: h, emulators: emulators!, debounceMs: 50 });
    await relay.enable('Relay');
    await relay.start();
    // `inloop connect pair` in another terminal: its own instance, same files.
    const other = new ConnectMac({ hub, home: h, emulators: emulators! });
    const phone = await ConnectPhone.open({ name: `phone2-${Date.now()}`, emulators: emulators! });
    try {
      const inv = await other.createInvite();
      await phone.claim(inv, 'Second phone');
      const [claim] = await other.claims(inv.invite);
      await other.approve(inv.invite, claim!.phone);
      await phone.waitForApproval(20_000);
      const C = await phone.send('work:note', ['crumb', 'paired while running']);
      const r = await phone.waitForReceipt(C, 20_000);
      expect(r.body.kind === 'result' && r.body.ok).toBe(true);
      expect(notes).toEqual(['paired while running']);
      // `connect pair` exiting stops its own instance: that mustn't tell phones the Mac (whose
      // relay is still running) went to sleep.
      await other.stop();
      expect((await phone.presence()).awake).toBe(true);
      // The relay publishing (it writes revisions) must not erase the other's pairing.
      await relay.publish('home');
      await other.revoke(phone.uid);
      await relay.publish('home');
      const disk = JSON.parse(readFileSync(join(h, 'connect.json'), 'utf8')) as ConnectState;
      expect(disk.epoch).toBe(2);
      expect(Object.keys(disk.spaceKeys ?? {})).toEqual(['1', '2']);
      expect(disk.phones?.[phone.uid]?.revokedAt).toBeTruthy();
      await expect(phone.snapshot('home')).rejects.toMatchObject({ code: 'permission-denied' });
    } finally {
      await other.stop();
      await relay.stop();
      await new ConnectMac({ hub, home: h, emulators: emulators! }).disable();
      await deleteUser(phone.session.user).catch(() => {});
      await phone.close();
      hub.close();
    }
  }, 120_000);

  it('the Mac app: Connect on, Pair a phone, Approve on the Mac, unpair, off (PhoneHost)', async () => {
    const h = tmp('inloop-connect-3-');
    await createProject('crumb', h);
    process.env.INLOOP_HOME = h;
    const notes: string[] = [];
    const service = {
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async (name: string) => ({ name, title: name }) as ProjectSummary,
      async call(method: string, args: unknown[]) {
        if (method === 'work:note') notes.push(String(args[1]));
        if (method === 'projects:list' || method === 'projects:calendar') return [];
        return { ok: true };
      },
    };
    const hub = new PhoneHub({ service, ledger: new CommandLedger(join(h, 'phone-ledger.json')) });
    const host = new PhoneHost({
      service,
      hub,
      emit: () => undefined,
      bridge: { host: '127.0.0.1', port: 0, advertise: false },
      connect: (hb) => new ConnectMac({ hub: hb, home: h, emulators: emulators!, debounceMs: 50 }),
      claimPollMs: 200,
    });
    const phone = await ConnectPhone.open({ name: `phone3-${Date.now()}`, emulators: emulators! });
    try {
      expect((await host.setConnect(true)).connect).toMatchObject({ on: true, running: true });
      const code = await host.pair();
      const invite = parseInvite(code.pairing!.link)!;
      expect(invite).toBeTruthy();
      await phone.claim(invite, 'Jack’s iPhone');
      const end = Date.now() + 20_000;
      while (!host.status().approval && Date.now() < end)
        await new Promise((r) => setTimeout(r, 100));
      const approval = host.status().approval!;
      expect(approval.label).toBe('Jack’s iPhone');
      const after = await host.approve(approval.invite, approval.phone, true);
      expect(after.phones).toMatchObject([{ name: 'Jack’s iPhone', away: true }]);
      await phone.waitForApproval(20_000);
      const C = await phone.send('work:note', ['crumb', 'from the pocket']);
      const r = await phone.waitForReceipt(C, 20_000);
      expect(r.body.kind === 'result' && r.body.ok).toBe(true);
      expect(notes).toEqual(['from the pocket']);
      // Unpair cuts it off in the cloud too.
      await host.cancelPair();
      await host.unpair(after.phones[0]!.id);
      await expect(phone.snapshot('home')).rejects.toMatchObject({ code: 'permission-denied' });
      expect((await host.setConnect(false)).connect.on).toBe(false);
    } finally {
      await host.stop();
      await deleteUser(phone.session.user).catch(() => {});
      await phone.close();
      process.env.INLOOP_HOME = home;
    }
  }, 120_000);

  it('a phone that unpairs itself through the mailbox leaves the Mac’s list and Connect (ADR-050)', async () => {
    const h = tmp('inloop-connect-4-');
    await createProject('crumb', h);
    process.env.INLOOP_HOME = h;
    const service = {
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async (name: string) => ({ name, title: name }) as ProjectSummary,
      async call(method: string) {
        if (method === 'projects:list' || method === 'projects:calendar') return [];
        return { ok: true };
      },
    };
    const hub = new PhoneHub({ service, ledger: new CommandLedger(join(h, 'phone-ledger.json')) });
    const host = new PhoneHost({
      service,
      hub,
      emit: () => undefined,
      bridge: { host: '127.0.0.1', port: 0, advertise: false },
      connect: (hb) => new ConnectMac({ hub: hb, home: h, emulators: emulators!, debounceMs: 50 }),
      claimPollMs: 200,
    });
    const phone = await ConnectPhone.open({ name: `phone4-${Date.now()}`, emulators: emulators! });
    try {
      await host.setConnect(true);
      const invite = parseInvite((await host.pair()).pairing!.link)!;
      await phone.claim(invite, 'Mia’s iPhone');
      const end = Date.now() + 20_000;
      while (!host.status().approval && Date.now() < end)
        await new Promise((r) => setTimeout(r, 100));
      const a = host.status().approval!;
      await host.approve(a.invite, a.phone, true);
      await host.cancelPair();
      await phone.waitForApproval(20_000);
      expect(host.status().phones).toMatchObject([{ name: 'Mia’s iPhone', away: true }]);

      await phone.send('phone:leave', []);
      const gone = Date.now() + 20_000;
      while (host.status().phones.length && Date.now() < gone)
        await new Promise((r) => setTimeout(r, 100));
      expect(host.status().phones).toEqual([]);
      expect(pairedPhones()).toEqual([]);
      // Revoked in the cloud too: the relay refuses it everything.
      await expect(phone.snapshot('home')).rejects.toMatchObject({ code: 'permission-denied' });
    } finally {
      await host.stop();
      await deleteUser(phone.session.user).catch(() => {});
      await phone.close();
      process.env.INLOOP_HOME = home;
    }
  }, 120_000);
});
