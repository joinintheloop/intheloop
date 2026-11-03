import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PhoneStatus, UiEvent } from '../src/app/shared/ipc.js';
import type { VerifiedClaim } from '../src/phone/cloud.js';
import type { ConnectInvite } from '../src/phone/cloud-model.js';
import { type ConnectPort, PhoneHost } from '../src/phone/host.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { pairedPhones } from '../src/phone/pairing.js';
import { envelope, type PhoneEnvelope } from '../src/phone/protocol.js';
import { tmp } from './helpers.js';

/** Connect without Firebase: records what the host asks, and plays a phone's claim. */
class FakeConnect implements ConnectPort {
  enabled = false;
  lastSync: number | undefined;
  calls: string[] = [];
  phones = new Map<string, { label: string; pairedAt: string; revokedAt?: string }>();
  claim: VerifiedClaim | undefined;
  failStart = 0;
  async enable() {
    this.calls.push('enable');
    this.enabled = true;
  }
  async disable() {
    this.calls.push('disable');
    this.enabled = false;
    this.phones.clear();
  }
  async start() {
    this.calls.push('start');
    if (this.failStart > 0) {
      this.failStart--;
      throw new Error('Firebase: Error (auth/network-request-failed).');
    }
    this.lastSync = Date.now();
  }
  async stop() {
    this.calls.push('stop');
  }
  async sleeping() {
    this.calls.push('sleeping');
  }
  async woke() {
    this.calls.push('woke');
  }
  status() {
    return {
      enabled: this.enabled,
      uid: 'U',
      mac: 'M',
      epoch: 1,
      running: true,
      phones: [...this.phones].map(([uid, p]) => ({ uid, ...p })),
    };
  }
  async createInvite(): Promise<ConnectInvite> {
    this.calls.push('invite');
    return {
      owner: 'U',
      mac: 'M',
      invite: 'inviteinviteinvite01',
      pairKey: Buffer.alloc(32, 7),
      expiresAt: Date.now() + 600_000,
    };
  }
  async claims(): Promise<VerifiedClaim[]> {
    return this.claim ? [this.claim] : [];
  }
  async approve(I: string, P: string): Promise<VerifiedClaim> {
    this.calls.push(`approve ${I} ${P}`);
    const c = this.claim!;
    this.phones.set(P, { label: c.label, pairedAt: new Date().toISOString() });
    return c;
  }
  async withdraw(I: string) {
    this.calls.push(`withdraw ${I}`);
  }
  async revoke(P: string) {
    this.calls.push(`revoke ${P}`);
    const p = this.phones.get(P);
    if (p) p.revokedAt = new Date().toISOString();
  }
}

const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('the phone, run by the Mac app (PhoneHost)', () => {
  const saved = process.env.INLOOP_HOME;
  let home = '';
  let host: PhoneHost;
  let events: UiEvent[] = [];
  let cloud: FakeConnect;
  let live: { project: string; startedAt: string; channel: string; title?: string } | undefined;

  const service = {
    inMeeting: false,
    liveMeeting: () => live,
    call: async () => [],
    summary: async () => {
      throw new Error('not here');
    },
  };
  const make = (o: { connectOn?: boolean; ttl?: number } = {}) => {
    cloud = new FakeConnect();
    cloud.enabled = o.connectOn ?? false;
    events = [];
    const hub = new PhoneHub({
      service,
      ledger: new CommandLedger(join(home, 'phone-ledger.json')),
      mac: 'Test Mac',
    });
    host = new PhoneHost({
      service,
      hub,
      emit: (e) => events.push(e),
      bridge: { host: '127.0.0.1', port: 0, advertise: false },
      connect: () => cloud,
      connectOn: () => cloud.enabled,
      claimPollMs: 10,
      ...(o.ttl && { pairTtlMs: o.ttl }),
    });
    return host;
  };
  const lastStatus = () =>
    (events.filter((e) => e.type === 'phone-status').at(-1) as { status: PhoneStatus }).status;
  const url = (s: PhoneStatus) => {
    const link = new URL(s.pairing!.link);
    return {
      base: `http://127.0.0.1:${link.searchParams.get('port')}`,
      secret: link.searchParams.get('secret')!,
      link,
    };
  };
  const hello = (base: string, secret: string, device?: string) =>
    fetch(`${base}/v2/hello`, {
      headers: {
        authorization: `Bearer ${secret}`,
        ...(device && { 'x-inloop-device': encodeURIComponent(device) }),
      },
    });

  beforeAll(() => {
    home = tmp();
    process.env.INLOOP_HOME = home;
  });
  afterEach(async () => {
    await host?.stop();
    live = undefined;
    writeFileSync(join(home, 'phone.json'), '{"phones":[]}\n', { mode: 0o600 });
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('serves nothing until a phone is paired, then shows a code that works once', async () => {
    make();
    await host.start();
    expect(host.status()).toMatchObject({ serving: false, phones: [] });
    const s = await host.pair();
    expect(s.serving).toBe(true);
    expect(s.pairing).toMatchObject({ connect: false, done: false });
    // The code's secret is written, but the phone isn't listed until it's used.
    expect(pairedPhones()).toHaveLength(1);
    expect(pairedPhones()[0]!.pending).toBe(true);
    expect(s.phones).toEqual([]);
    // Asking again while it's good shows the same code.
    expect((await host.pair()).pairing!.link).toBe(s.pairing!.link);

    const { base, secret } = url(s);
    expect((await hello(base, secret, 'Jack’s iPhone')).status).toBe(200);
    const after = host.status();
    expect(after.pairing).toMatchObject({ done: true, name: 'Jack’s iPhone' });
    expect(after.phones).toMatchObject([{ name: 'Jack’s iPhone', connected: false, away: false }]);
    expect(pairedPhones()[0]!.pending).toBeUndefined();
    expect(lastStatus().pairing?.done).toBe(true);

    // Done closes the code; the phone stays paired.
    expect((await host.cancelPair()).pairing).toBeUndefined();
    expect(host.status().phones).toHaveLength(1);
  });

  it('says which phone is connected, and unpairing cuts it off at once', async () => {
    make();
    const s = await host.pair();
    const { base, secret } = url(s);
    await hello(base, secret);
    const id = host.status().phones[0]!.id;
    const ctl = new AbortController();
    const res = await fetch(`${base}/v2/events`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    await until(() => host.status().phones[0]?.connected === true);
    expect(lastStatus().phones[0]!.connected).toBe(true);

    await host.cancelPair();
    const gone = await host.unpair(id);
    expect(gone.phones).toEqual([]);
    // Its open stream ends, its secret stops working, and with no phone left nothing is served.
    const drained = (async () => {
      for (;;) if ((await reader.read()).done) return true;
    })();
    const end = await Promise.race([
      drained,
      new Promise((r) => setTimeout(() => r('open'), 2000)),
    ]);
    expect(end).toBe(true);
    expect(gone.serving).toBe(false);
    await expect(hello(base, secret)).rejects.toThrow();
    ctl.abort();
    await expect(host.unpair(id)).rejects.toThrow('isn’t paired');
  });

  it('a phone that unpairs itself (phone:leave over the Wi-Fi) is gone from the list', async () => {
    make();
    const s = await host.pair();
    const { base, secret } = url(s);
    await hello(base, secret, 'Jack’s iPhone');
    await host.cancelPair();
    expect(host.status().phones).toHaveLength(1);
    // The answer comes back first; the phone is forgotten just after.
    const res = await fetch(`${base}/v2/call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(envelope('phone', { kind: 'call', method: 'phone:leave', args: [] })),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as PhoneEnvelope).body).toMatchObject({
      kind: 'result',
      ok: true,
      result: { left: true },
    });
    await until(() => lastStatus().phones.length === 0);
    expect(pairedPhones()).toEqual([]);
    await until(() => !host.status().serving);
    await expect(hello(base, secret)).rejects.toThrow();
  });

  it('through Connect, leaving revokes its membership and removes its Wi-Fi pairing too', async () => {
    make({ connectOn: true });
    await host.start();
    await host.pair();
    cloud.claim = { phone: 'phoneUid4', label: 'Mia’s iPhone', challenge: 'f'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    await host.approve('inviteinviteinvite01', 'phoneUid4', true);
    await host.cancelPair();
    expect(host.status().phones).toMatchObject([{ name: 'Mia’s iPhone', away: true }]);
    // As Connect's mailbox hands it over: the caller is the Connect identity.
    const r = await host.hub.handle(
      envelope('phone', { kind: 'call', method: 'phone:leave', args: [] }),
      { connect: 'phoneUid4' },
    );
    expect(r.body).toMatchObject({ kind: 'result', ok: true });
    await until(() => cloud.calls.includes('revoke phoneUid4'));
    await until(() => lastStatus().phones.length === 0);
    expect(pairedPhones()).toEqual([]);
    // Without a caller (a transport that didn't say who it was) nothing is removed.
    const anon = await host.hub.handle(
      envelope('phone', { kind: 'call', method: 'phone:leave', args: [] }),
    );
    expect(anon.body).toMatchObject({ kind: 'result', ok: false });
  });

  it('a relay that hangs doesn’t keep a leaving phone’s Wi-Fi pairing (Codex review)', async () => {
    make({ connectOn: true });
    await host.start();
    await host.pair();
    cloud.claim = { phone: 'phoneUid5', label: 'Theo’s iPhone', challenge: 'g'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    const done = await host.approve('inviteinviteinvite01', 'phoneUid5', true);
    await host.cancelPair();
    // On the Wi-Fi with no internet: the revoke never comes back.
    cloud.revoke = () => new Promise<void>(() => {});
    void host.leave({ lan: done.phones[0]!.id });
    await until(() => pairedPhones().length === 0, 1000);
    await until(() => !lastStatus().phones.some((p) => p.id === done.phones[0]!.id), 1000);
    // Its membership waits in the list, for an Unpair on the Mac once the relay answers.
    expect(lastStatus().phones).toMatchObject([{ id: 'c:phoneUid5', away: true }]);
  });

  it('a code closed unused, or left to expire, stops working', async () => {
    make({ ttl: 150 });
    const s = await host.pair();
    const { base, secret } = url(s);
    await host.cancelPair();
    expect(pairedPhones()).toEqual([]);
    expect(host.status().serving).toBe(false);

    const t = await host.pair();
    const again = url(t);
    await until(() => !host.status().pairing, 2000);
    expect(pairedPhones()).toEqual([]);
    await expect(hello(again.base, again.secret)).rejects.toThrow();
    expect(base).toBeTruthy();
    expect(secret).not.toBe(again.secret);
  });

  it('with Connect on, the code carries an invite, and a claim waits for Approve on the Mac', async () => {
    make({ connectOn: true });
    await host.start();
    expect(cloud.calls).toContain('start');
    const s = await host.pair();
    expect(s.pairing!.connect).toBe(true);
    const { link } = url(s);
    expect(link.searchParams.get('ci')).toBe('inviteinviteinvite01');
    expect(link.searchParams.get('ck')).toBeTruthy();

    // The phone claims the invite: nothing is admitted until the person says yes.
    cloud.claim = { phone: 'phoneUid1', label: 'Mia’s iPhone', challenge: 'c'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    expect(lastStatus().approval).toEqual({
      invite: 'inviteinviteinvite01',
      phone: 'phoneUid1',
      label: 'Mia’s iPhone',
    });
    expect(cloud.calls.some((c) => c.startsWith('approve'))).toBe(false);
    await expect(host.approve('other-invite-000000', 'phoneUid1', true)).rejects.toThrow(
      'no longer waiting',
    );

    const done = await host.approve('inviteinviteinvite01', 'phoneUid1', true);
    expect(cloud.calls).toContain('approve inviteinviteinvite01 phoneUid1');
    expect(done.approval).toBeUndefined();
    expect(done.pairing).toMatchObject({ done: true, name: 'Mia’s iPhone' });
    // One phone in the list: its LAN pairing and its Connect membership are tied together.
    expect(done.phones).toMatchObject([{ name: 'Mia’s iPhone', away: true }]);
    expect(pairedPhones()[0]).toMatchObject({ connect: 'phoneUid1', name: 'Mia’s iPhone' });

    // Unpairing it revokes its Connect membership too.
    await host.cancelPair();
    await host.unpair(done.phones[0]!.id);
    expect(cloud.calls).toContain('revoke phoneUid1');
  });

  it('a nickname given on the Mac is what the list, the code and Approve call the phone', async () => {
    make({ connectOn: true });
    await host.start();
    const s = await host.pair();
    const { base, secret } = url(s);
    await hello(base, secret, 'iPhone');
    const id = host.status().phones[0]!.id;
    events = [];
    const renamed = await host.rename(id, 'Kitchen');
    expect(renamed.phones).toMatchObject([
      { id, name: 'Kitchen', nickname: 'iPhone', renamed: true },
    ]);
    expect(renamed.pairing).toMatchObject({ done: true, name: 'Kitchen' });
    expect(lastStatus().phones[0]!.name).toBe('Kitchen');
    // The same phone asks to reach the Mac away from home: the card uses the Mac's name for it.
    cloud.claim = { phone: 'phoneUid9', label: 'iPhone', challenge: 'c'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    expect(host.status().approval!.label).toBe('Kitchen');
    // Approving keeps it: the claim's label is the phone's own name, underneath.
    const done = await host.approve('inviteinviteinvite01', 'phoneUid9', true);
    expect(done.phones).toMatchObject([{ name: 'Kitchen', nickname: 'iPhone', away: true }]);
    // Cleared, it's the phone's own name again.
    expect((await host.rename(id, '')).phones[0]).toMatchObject({ name: 'iPhone' });
    expect(host.status().phones[0]!.renamed).toBeUndefined();
    await expect(host.rename(id, '\u202eevil')).rejects.toThrow('can’t show');
    await expect(host.rename('00000000', 'Kitchen')).rejects.toThrow('isn’t paired');
    await expect(host.rename('c:phoneUid9', 'Kitchen')).rejects.toThrow('isn’t paired');
  });

  it('a failed Approve leaves the request waiting, to try again', async () => {
    make({ connectOn: true });
    await host.start();
    await host.pair();
    cloud.claim = { phone: 'phoneUid3', label: 'Jack’s iPhone', challenge: 'e'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    const real = cloud.approve.bind(cloud);
    cloud.approve = async () => {
      throw new Error('Firebase: Error (unavailable).');
    };
    await expect(host.approve('inviteinviteinvite01', 'phoneUid3', true)).rejects.toThrow(
      'can’t be reached',
    );
    expect(host.status().approval?.phone).toBe('phoneUid3');
    cloud.approve = real;
    const ok = await host.approve('inviteinviteinvite01', 'phoneUid3', true);
    expect(ok.phones).toMatchObject([{ name: 'Jack’s iPhone', away: true }]);
  });

  it('Deny withdraws the invite and removes the code’s LAN secret too', async () => {
    make({ connectOn: true });
    await host.start();
    const s = await host.pair();
    const { base, secret } = url(s);
    cloud.claim = { phone: 'phoneUid2', label: 'Stranger', challenge: 'd'.repeat(22) };
    await until(() => Boolean(host.status().approval));
    const after = await host.approve('inviteinviteinvite01', 'phoneUid2', false);
    expect(cloud.calls).toContain('withdraw inviteinviteinvite01');
    expect(after.pairing).toBeUndefined();
    expect(pairedPhones()).toEqual([]);
    expect(after.serving).toBe(false);
    await expect(hello(base, secret)).rejects.toThrow();
  });

  it('turns Connect on and off, and a phone paired only through Connect can be unpaired', async () => {
    make();
    const on = await host.setConnect(true);
    expect(cloud.calls).toEqual(['enable', 'start']);
    expect(on.connect).toMatchObject({ on: true, running: true });
    expect(on.connect.lastSync).toBeTruthy();
    // The pane hears "turning on" first.
    expect(events.some((e) => e.type === 'phone-status' && e.status.connect.busy === 'on')).toBe(
      true,
    );

    cloud.phones.set('cloudOnly', { label: 'Old iPhone', pairedAt: new Date().toISOString() });
    const listed = host.status().phones;
    expect(listed).toMatchObject([{ id: 'c:cloudOnly', name: 'Old iPhone', away: true }]);
    expect((await host.unpair('c:cloudOnly')).phones).toEqual([]);
    expect(cloud.calls).toContain('revoke cloudOnly');

    const off = await host.setConnect(false);
    expect(cloud.calls.at(-1)).toBe('disable');
    expect(off.connect).toEqual({ on: false, running: false });
  });

  it('keeps trying when the relay can’t be reached, and says so', async () => {
    make({ connectOn: true });
    cloud.failStart = 1;
    await host.start();
    expect(host.connectView()).toMatchObject({ on: true, running: false });
    expect(host.connectView().problem).toMatch(/Can’t reach the relay/);
    // Turning it on again tries now.
    const s = await host.setConnect(true);
    expect(s.connect).toMatchObject({ on: true, running: true });
    expect(s.connect.problem).toBeUndefined();
  });

  it('shows a meeting running from the phone, and never sends its own events to the phone', async () => {
    make();
    live = { project: 'crumb', startedAt: '', channel: 'phone', title: 'Crumb and Co' };
    expect(host.status().live).toEqual({ project: 'crumb', title: 'Crumb and Co' });
    live = { project: 'crumb', startedAt: '', channel: 'mac' };
    expect(host.status().live).toBeUndefined();
    const { phoneEvent } = await import('../src/phone/hub.js');
    expect(phoneEvent({ type: 'phone-status', status: host.status() })).toBeNull();
    expect(phoneEvent({ type: 'phone-meeting', project: 'crumb' })).toBeNull();
  });

  it('tells the phones the Mac is going to sleep or quitting, and Connect that it slept and woke (ADR-074)', async () => {
    make({ connectOn: true });
    await host.start();
    const heard: unknown[] = [];
    host.hub.subscribe((env) => {
      if (env.body.kind === 'events') heard.push(...env.body.events);
    });
    await host.power('sleep');
    expect(heard).toEqual([{ type: 'mac-away', why: 'sleep' }]);
    await host.power('wake');
    expect(cloud.calls).toEqual(['start', 'sleeping', 'woke']);
    await host.stop();
    expect(heard.at(-1)).toEqual({ type: 'mac-away', why: 'quit' });
    // Stopped: nothing more, and stopping twice says it once.
    await host.power('sleep');
    await host.stop();
    expect(heard.filter((e) => (e as { why?: string }).why === 'quit')).toHaveLength(1);
  });

  it('is off with INLOOP_PHONE=0', async () => {
    host = new PhoneHost({ service, emit: () => undefined, mode: 'off' });
    await host.start();
    expect(host.status().serving).toBe(false);
    await expect(host.pair()).rejects.toThrow('turned off');
  });
});
