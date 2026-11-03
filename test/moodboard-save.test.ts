import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  inboxDir,
  MAX_SAVE_IMAGE_BYTES,
  readInbox,
  removeFromInbox,
  savePhoneItem,
  saveToInbox,
} from '../src/core/moodboard/inbox.js';
import { FIXTURES } from '../src/phone/fixtures.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, MoodboardSaved, type PhoneEnvelope } from '../src/phone/protocol.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('the save inbox (ADR-056)', () => {
  it('writes a phone save as JSON plus its picture, in the shared shape', () => {
    const home = tmp();
    const e = savePhoneItem(
      {
        from: 'share',
        target: null,
        kind: 'image',
        title: 'Bakery window',
        note: 'warm light',
        image: JPEG.toString('base64'),
      },
      home,
    );
    expect(e).toMatchObject({
      v: 1,
      from: 'share',
      target: null,
      kind: 'image',
      note: 'warm light',
    });
    expect(e.id).toMatch(/^mb_[0-9a-z]{26}$/);
    expect(e.asset).toBe(`${e.id}.jpg`);
    const disk = JSON.parse(readFileSync(join(inboxDir(home), `${e.id}.json`), 'utf8'));
    expect(disk).toEqual(e);
    expect(readFileSync(join(inboxDir(home), e.asset!))).toEqual(JPEG);
    expect(readInbox(home)).toEqual([e]);
    removeFromInbox(e, home);
    expect(readdirSync(inboxDir(home))).toEqual([]);
  });

  it('keeps targets, and checks what it is sent', () => {
    const home = tmp();
    const link = savePhoneItem(
      { kind: 'link', url: 'https://tartine.com', target: { project: 'crumb', sub: 'crumb-logo' } },
      home,
    );
    expect(link).toMatchObject({ from: 'phone', target: { project: 'crumb', sub: 'crumb-logo' } });
    expect(savePhoneItem({ kind: 'text', text: 'Never use Comic Sans' }, home).target).toBeNull();
    const bad: unknown[] = [
      null,
      { kind: 'image' },
      { kind: 'link' },
      { kind: 'link', url: 'javascript:alert(1)' },
      { kind: 'link', url: 'file:///etc/passwd' },
      { kind: 'text', text: '  ' },
      { kind: 'video', url: 'https://x.y' },
      { kind: 'text', text: 'x', target: { project: '../etc' } },
      { kind: 'text', text: 'x', target: { project: 'a', extra: 1 } },
      { kind: 'text', text: 'x', from: 'mac' },
      { kind: 'image', image: Buffer.from('GIF89a....').toString('base64') },
      { kind: 'image', image: '!!!not base64!!!' },
      {
        kind: 'image',
        image: PNG.toString('base64').repeat(1) + 'A'.repeat(MAX_SAVE_IMAGE_BYTES * 2),
      },
    ];
    for (const b of bad)
      expect(() => savePhoneItem(b, home), JSON.stringify(b).slice(0, 80)).toThrow();
    // Nothing half-written was left behind by the refusals.
    expect(readInbox(home)).toHaveLength(2);
    expect(readdirSync(inboxDir(home)).filter((n) => !n.endsWith('.json'))).toEqual([]);
  });

  it('reads entries other writers left, skipping broken ones and ones still missing a file', () => {
    const home = tmp();
    const dir = inboxDir(home);
    const ok = saveToInbox({ from: 'mac', kind: 'text', text: 'Kickoff: they love navy' }, home);
    writeFileSync(join(dir, 'junk.json'), '{not json');
    writeFileSync(
      join(dir, 'mb_waiting.json'),
      JSON.stringify({
        v: 1,
        id: 'mb_waiting',
        savedAt: '2026-10-31T00:00:00Z',
        from: 'phone',
        kind: 'image',
        asset: 'mb_waiting.jpg',
      }),
    );
    writeFileSync(
      join(dir, 'mb_wrongname.json'),
      JSON.stringify({
        v: 1,
        id: 'mb_other',
        savedAt: '2026-10-31T00:00:00Z',
        from: 'phone',
        kind: 'text',
        text: 'x',
      }),
    );
    expect(readInbox(home).map((e) => e.id)).toEqual([ok.id]);
  });

  it('the fixtures are valid saves', () => {
    for (const name of ['call-moodboard-save', 'call-moodboard-save-link']) {
      const body = FIXTURES[name]!.body as { method: string; args: unknown[] };
      expect(body.method).toBe('moodboard:save');
      const home = tmp();
      const e = savePhoneItem(body.args[0], home);
      expect(existsSync(join(inboxDir(home), `${e.id}.json`))).toBe(true);
    }
    const r = FIXTURES['result-moodboard-save']!.body as { result: unknown };
    expect(MoodboardSaved.safeParse(r.result).success).toBe(true);
  });
});

describe('moodboard:save from a phone, through the hub and the service', () => {
  const saved = process.env.INLOOP_HOME;
  let home: string;
  beforeAll(() => {
    home = tmp();
    process.env.INLOOP_HOME = home;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('lands in the inbox exactly once, however many times it is sent', async () => {
    const events: string[] = [];
    const service = new InLoopService({
      emit: (e) => events.push(e.type),
      allowPromote: false,
      noSpeech: true,
    });
    const hub = new PhoneHub({
      service: {
        call: (m, a) => service.call(m, a),
        inMeeting: false,
        liveMeeting: () => undefined,
        summary: (n) => service.summary(n),
      },
      ledger: new CommandLedger(join(tmp(), 'ledger.json')),
    });
    expect(hub.hello().body).toMatchObject({ capabilities: expect.arrayContaining(['moodboard']) });
    const env = envelope('phone', {
      kind: 'call',
      method: 'moodboard:save',
      args: [{ kind: 'image', note: 'this green', image: JPEG.toString('base64') }],
    } as PhoneEnvelope['body']);
    const first = await hub.handle(env, { lan: 'p1' });
    const again = await hub.handle(env, { lan: 'p1' });
    const b1 = first.body as { ok: boolean; result: { id: string } };
    const b2 = again.body as { ok: boolean; repeat?: boolean; result: { id: string } };
    expect(b1.ok).toBe(true);
    expect(MoodboardSaved.safeParse(b1.result).success).toBe(true);
    expect(b2).toMatchObject({ ok: true, repeat: true, result: b1.result });
    const inbox = readInbox(home);
    expect(inbox.map((e) => e.id)).toEqual([b1.result.id]);
    expect(inbox[0]).toMatchObject({ from: 'phone', kind: 'image', note: 'this green' });
    expect(events).toContain('moodboard-changed');

    const bad = await hub.handle(
      envelope('phone', {
        kind: 'call',
        method: 'moodboard:save',
        args: [{ kind: 'link' }],
      } as PhoneEnvelope['body']),
    );
    expect(bad.body).toMatchObject({ ok: false });
    expect(readInbox(home)).toHaveLength(1);
  });
});

describe('the phone hears where its save was filed', () => {
  it('the keeper reports phone saves it filed, and Today carries them for a day', async () => {
    const home = tmp();
    const { createProject } = await import('../src/core/project/scaffold.js');
    const { MoodboardKeeper } = await import('../src/core/moodboard/keeper.js');
    const { phoneFilings } = await import('../src/phone/hub.js');
    await createProject('crumb', home, { title: 'Crumb and Co' });
    const share = savePhoneItem({ from: 'share', kind: 'text', text: 'Warm light' }, home);
    const mine = saveToInbox({ from: 'mac', kind: 'text', text: 'From the Mac' }, home);
    const filed: { id: string; boardTitle: string; by: string; reason: string }[] = [];
    const keeper = new MoodboardKeeper({
      onChange: () => {},
      onFiled: (r) => filed.push(r),
      home: () => home,
      model: () => async (req) => ({
        json: {
          placements: [share.id, mine.id].map((id) => ({
            id,
            board: 'crumb',
            reason: 'it is bakery',
          })),
        },
        costUsd: 0,
        ...(req && {}),
      }),
    });
    keeper.start();
    try {
      await keeper.fileNow();
    } finally {
      keeper.stop();
    }
    expect(filed).toEqual([
      expect.objectContaining({
        id: share.id,
        board: 'crumb',
        boardTitle: 'Crumb and Co',
        by: 'claude',
        reason: 'it is bakery',
        from: 'share',
      }),
    ]);
    const today = phoneFilings(new Date(), home);
    expect(today.map((f) => f.id)).toEqual([share.id]);
    expect(phoneFilings(new Date(Date.now() + 2 * 86_400_000), home)).toEqual([]);
  });

  it('the hub sends the event on, and a fresh Today after it', async () => {
    const svc = {
      call: async () => null,
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async () => ({}) as never,
    };
    const hub = new PhoneHub({
      service: svc,
      ledger: new CommandLedger(join(tmp(), 'l.json')),
      coalesceMs: 5,
      snapshotDelayMs: 5,
      snapshots: {
        home: async () => ({ moodboardFiled: [] }) as never,
        loop: async () => ({}) as never,
      },
    });
    const got: PhoneEnvelope[] = [];
    hub.subscribe((e) => got.push(e));
    hub.publish({
      type: 'moodboard-filed',
      id: 'mb_1',
      board: 'crumb',
      boardTitle: 'Crumb and Co',
      by: 'claude',
      reason: 'it is bakery',
      from: 'phone',
    });
    await new Promise((r) => setTimeout(r, 60));
    hub.close();
    const events = got.flatMap((e) => (e.body.kind === 'events' ? e.body.events : []));
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'moodboard-filed', id: 'mb_1', boardTitle: 'Crumb and Co' }),
    );
    expect(got.some((e) => e.body.kind === 'snapshot' && e.body.name === 'home')).toBe(true);
  });
});
