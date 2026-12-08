import { statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { PhoneBridge, phoneEvent } from '../src/phone/bridge.js';
import { DemoHome, demoStageRenderer } from '../src/phone/demo.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { addPhone, pairingLink, phoneFor, removePhone } from '../src/phone/pairing.js';
import { envelope, HomeSnapshot, LoopSnapshot, PhoneEnvelope } from '../src/phone/protocol.js';
import { MAX_STAGE_BYTES } from '../src/phone/stage.js';
import { tmp } from './helpers.js';

describe('the phone bridge (ADR-040)', () => {
  const saved = process.env.INLOOP_HOME;
  const home = tmp();
  const calls: [string, unknown[]][] = [];
  let bridge: PhoneBridge;
  let hub: PhoneHub;
  let base = '';
  let secret = '';

  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    secret = addPhone('Test iPhone').secret;
    const demo: DemoHome = new DemoHome((e) => hub.publish(e));
    hub = new PhoneHub({
      service: demo,
      snapshots: demo,
      mac: 'Demo Mac',
      ledger: new CommandLedger(join(home, 'phone-ledger.json')),
      stage: demoStageRenderer(),
      coalesceMs: 5,
      snapshotDelayMs: 5,
    });
    bridge = new PhoneBridge({
      hub,
      host: '127.0.0.1',
      port: 0,
      call: async (method, args) => {
        calls.push([method, args]);
        if (method === 'work:note') throw new Error('Write a note first.');
        return [{ name: 'crumb', title: 'Crumb and Co' }];
      },
    });
    base = `http://127.0.0.1:${await bridge.start()}`;
  });
  afterAll(async () => {
    hub.close();
    await bridge.stop();
    await closeBrowser();
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  const call = (body: unknown, token = secret) =>
    fetch(`${base}/v1/call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('keeps the pairing secret private and gives the phone a link with everything it needs', () => {
    expect(statSync(join(home, 'phone.json')).mode & 0o777).toBe(0o600);
    const phone = addPhone('Second');
    const link = new URL(pairingLink(phone, 47930));
    expect(link.protocol).toBe('inloop:');
    expect(link.searchParams.get('secret')).toBe(phone.secret);
    expect(link.searchParams.get('port')).toBe('47930');
    expect(phoneFor(phone.secret)?.name).toBe('Second');
    expect(removePhone(phone.id)).toBe(true);
    expect(phoneFor(phone.secret)).toBeUndefined();
    expect(phoneFor('x')).toBeUndefined();
  });

  it('answers only a paired phone', async () => {
    expect((await fetch(`${base}/v1/hello`)).status).toBe(401);
    expect((await call({ method: 'projects:list' }, 'wrong')).status).toBe(401);
    const hello = await fetch(`${base}/v1/hello`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(await hello.json()).toMatchObject({ phone: 'Test iPhone', protocol: 1 });
  });

  it('passes allowed calls to the service and refuses the rest', async () => {
    const ok = await call({ method: 'projects:list', args: [] });
    expect(await ok.json()).toEqual({ result: [{ name: 'crumb', title: 'Crumb and Co' }] });
    // A service error comes back as an error the phone can show.
    expect(await (await call({ method: 'work:note', args: ['crumb', ''] })).json()).toEqual({
      error: { message: 'Write a note first.' },
    });
    for (const method of ['brain:set', 'connectors:list', 'trace:promote', 'projects:create'])
      expect((await call({ method, args: [] })).status).toBe(403);
    expect(calls.map(([m]) => m)).toEqual(['projects:list', 'work:note']);
    // Too big a body is refused before it's parsed.
    expect((await call({ method: 'meeting:say', args: ['x'.repeat(70_000)] })).status).toBe(413);
  });

  it('streams what the window sees, without screenshots or the mic meter', async () => {
    const res = await fetch(`${base}/v1/events`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain('hello Test iPhone');
    bridge.publish({ type: 'mic', level: 0.4, hearing: true });
    bridge.publish({ type: 'spoken', text: 'The name is bigger now.' });
    expect(await read()).toBe(
      `data: ${JSON.stringify({ type: 'spoken', text: 'The name is bigger now.' })}\n\n`,
    );
    await reader.cancel();
  });

  it('makes events phone-sized', () => {
    const stage = {
      type: 'stage',
      item: { kind: 'before_after', before: 'a', after: 'b' },
      images: { before: 'data:image/png;base64,AAAA' },
    } as unknown as UiEvent;
    expect(phoneEvent(stage)).not.toHaveProperty('images');
    expect(phoneEvent({ type: 'mic', level: 1, hearing: true })).toBeNull();
  });

  // ── v2 ────────────────────────────────────────────────────────────────────────────────

  const v2 = (path: string, init: RequestInit = {}, token = secret) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  const post = (body: unknown) => v2('/v2/call', { method: 'POST', body: JSON.stringify(body) });
  const phoneCall = (method: string, args: unknown[]) =>
    envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body']);

  it('v2: answers only a paired phone, on every path', async () => {
    for (const path of [
      '/v2/hello',
      '/v2/events',
      '/v2/snapshot/home',
      '/v2/snapshot/loop/crumb',
      '/v2/stage',
    ])
      expect((await v2(path, {}, 'wrong')).status).toBe(401);
    expect((await v2('/v2/call', { method: 'POST', body: '{}' }, 'wrong')).status).toBe(401);
    const hello = PhoneEnvelope.parse(await (await v2('/v2/hello')).json());
    expect(hello.body).toMatchObject({ kind: 'hello', mac: 'Demo Mac', protocol: 2 });
  });

  it('v2: a call envelope in, a result envelope out; a retried command is a repeat', async () => {
    const note = phoneCall('work:note', ['crumb', 'Make the preorder button green.']);
    const first = PhoneEnvelope.parse(await (await post(note)).json());
    expect(first.body).toMatchObject({
      kind: 'result',
      for: note.id,
      ok: true,
      result: { id: 'fb_demo1' },
    });
    const again = PhoneEnvelope.parse(await (await post(note)).json());
    expect(again.body).toMatchObject({
      kind: 'result',
      ok: true,
      repeat: true,
      result: { id: 'fb_demo1' },
    });
    // The note is on Today once.
    const home = PhoneEnvelope.parse(await (await v2('/v2/snapshot/home')).json());
    if (home.body.kind !== 'snapshot' || home.body.name !== 'home') throw new Error('not home');
    expect(
      HomeSnapshot.parse(home.body.data).inbox.filter((i) => i.id === 'fb_demo1'),
    ).toHaveLength(1);
    // Refused methods and junk get a result envelope saying why.
    const refused = await post({
      ...note,
      id: 'r1',
      body: { kind: 'call', method: 'brain:set', args: [] },
    });
    expect(refused.status).toBe(200);
    expect((await refused.json()).body).toMatchObject({ ok: false, for: 'r1' });
    const junk = await v2('/v2/call', { method: 'POST', body: 'not json' });
    expect(junk.status).toBe(400);
    expect((await junk.json()).body).toMatchObject({ kind: 'result', ok: false });
  });

  it('v2: a moodboard save may carry a 1.5 MB picture; past the body limit it is refused', async () => {
    const jpeg = Buffer.alloc(1_500_000, 7);
    jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
    const save = phoneCall('moodboard:save', [
      { from: 'share', target: null, kind: 'image', image: jpeg.toString('base64') },
    ]);
    const r = PhoneEnvelope.parse(await (await post(save)).json());
    expect(r.body).toMatchObject({ kind: 'result', ok: true, result: { saved: true } });
    const huge = phoneCall('moodboard:save', [{ kind: 'image', image: 'A'.repeat(2_300_000) }]);
    expect((await post(huge)).status).toBe(413);
  });

  it('v2: snapshots of Today and of one loop', async () => {
    const loop = PhoneEnvelope.parse(await (await v2('/v2/snapshot/loop/crumb')).json());
    if (loop.body.kind !== 'snapshot' || loop.body.name !== 'loop') throw new Error('not loop');
    expect(LoopSnapshot.parse(loop.body.data).loop.name).toBe('crumb');
    expect((await v2('/v2/snapshot/loop/nope')).status).toBe(404);
    expect((await v2('/v2/snapshot/loop/..%2F..%2Fetc')).status).toBe(404);
    expect((await v2('/v2/snapshot/board/%E0')).status).toBe(404);
    expect((await v2('/v2/nothing')).status).toBe(404);
  });

  it('v2: the event stream starts with hello and Today, then batches with seq and boot', async () => {
    const res = await v2('/v2/events');
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    let buf = '';
    const next = async (): Promise<PhoneEnvelope> => {
      while (!buf.includes('\n\n')) buf += new TextDecoder().decode((await reader.read()).value);
      const i = buf.indexOf('\n\n');
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (frame.startsWith(':')) return next();
      expect(frame.startsWith('data: ')).toBe(true);
      return PhoneEnvelope.parse(JSON.parse(frame.slice(6)));
    };
    expect((await next()).body.kind).toBe('hello');
    expect((await next()).body).toMatchObject({ kind: 'snapshot', name: 'home' });
    // Meet now on the demo: the meeting's events arrive in batches, and Today follows.
    const start = PhoneEnvelope.parse(
      await (await post(phoneCall('meeting:start', ['crumb']))).json(),
    );
    expect(start.body).toMatchObject({ ok: true });
    const seen: PhoneEnvelope[] = [];
    while (
      !seen.some((e) => e.body.kind === 'events' && e.body.events.some((x) => x.type === 'stage'))
    )
      seen.push(await next());
    const batch = seen.find((e) => e.body.kind === 'events')!.body as { seq: number; boot: string };
    expect(batch.boot).toBe(hub.boot);
    expect(batch.seq).toBeGreaterThan(0);
    // The stage's picture follows: a real page at phone width, fetched by its key.
    expect((await v2('/v2/stage?key=0123456789abcdef&part=page')).status).toBe(404);
    const image = async () => {
      for (const e of seen)
        if (e.body.kind === 'events')
          for (const x of e.body.events) if (x.type === 'stage-image') return x;
      return undefined;
    };
    while (!(await image())) seen.push(await next());
    const pic = (await image()) as unknown as {
      key: string;
      parts: { name: string; target?: object }[];
    };
    expect(pic.parts[0]).toMatchObject({ name: 'page', target: expect.any(Object) });
    const res2 = await v2(`/v2/stage?key=${pic.key}&part=page`);
    expect(res2.status).toBe(200);
    expect(res2.headers.get('content-type')).toBe('image/jpeg');
    expect(res2.headers.get('x-stage-key')).toBe(pic.key);
    expect(res2.headers.get('cache-control')).toBe('private, max-age=600');
    const jpeg = Buffer.from(await res2.arrayBuffer());
    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(jpeg.length).toBeLessThanOrEqual(MAX_STAGE_BYTES);
    const now = await v2('/v2/stage');
    expect(now.status).toBe(200);
    expect(now.headers.get('cache-control')).toBe('no-store');
    const point = PhoneEnvelope.parse(
      await (await post(phoneCall('stage:point', [pic.key, 'page', 195, 290]))).json(),
    );
    expect(point.body).toMatchObject({ ok: true, result: { text: 'Preorder for Saturday' } });
    const leave = PhoneEnvelope.parse(await (await post(phoneCall('meeting:leave', []))).json());
    expect(leave.body).toMatchObject({ ok: true });
    await reader.cancel();
  });
});
