import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { loadConfig } from '../src/core/config.js';
import { addItem } from '../src/core/moodboard/store.js';
import { isDraftCharter } from '../src/core/project/charter.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { ProjectStore } from '../src/core/project/store.js';
import { FIXTURES } from '../src/phone/fixtures.js';
import { PhoneHost } from '../src/phone/host.js';
import { LIVE_ONLY_MS, PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import {
  addPhone,
  pairedPhones,
  renameOnMac,
  setNickname,
  shownName,
} from '../src/phone/pairing.js';
import { aboutMeRev, PIN_BYTES } from '../src/phone/parity.js';
import {
  BoardSnapshot,
  CatalogSnapshot,
  envelope,
  HomeSnapshot,
  LoopSnapshot,
  MoodboardsSnapshot,
  type PhoneEnvelope,
  PhoneIntro,
  PhoneStartingReview,
  PhoneWelcome,
  PinPicture,
  SettingsSnapshot,
} from '../src/phone/protocol.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/**
 * ADR-067: the phone does everything the Mac window does. The new snapshots on a scratch home,
 * the new calls through the hub (strict arguments, the ledger, live-only refusals, Connect's
 * pointers), and the phone's nickname.
 */

const call = (method: string, args: unknown[], ts = Date.now()) =>
  envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body'], ts);

const resultOf = (env: PhoneEnvelope) => {
  if (env.body.kind !== 'result') throw new Error(`not a result: ${env.body.kind}`);
  return env.body;
};

/** A 64×48 orange PNG, made by `sips` from a tiny PPM (macOS), or none. */
function picture(dir: string): Buffer | undefined {
  if (process.platform !== 'darwin') return undefined;
  const ppm = join(dir, 'p.ppm');
  const px = Buffer.alloc(64 * 48 * 3);
  for (let i = 0; i < px.length; i += 3) px.set([232, 163, 61], i);
  writeFileSync(ppm, Buffer.concat([Buffer.from('P6\n64 48\n255\n'), px]));
  const png = join(dir, 'p.png');
  execFileSync('sips', ['-s', 'format', 'png', ppm, '--out', png], { stdio: 'ignore' });
  return existsSync(png) ? readFileSync(png) : undefined;
}

describe('the fixtures for the new screens match the protocol', () => {
  it('validates every ADR-067 result and argument against its schema', () => {
    const result = (name: string) => {
      const b = FIXTURES[name]!.body;
      if (b.kind !== 'result') throw new Error(name);
      return b.result;
    };
    expect(PhoneWelcome.safeParse(result('result-hello')).success).toBe(true);
    expect(PinPicture.safeParse(result('result-pin')).success).toBe(true);
    expect(PhoneStartingReview.safeParse(result('result-starting-review')).success).toBe(true);
    const hello = FIXTURES['call-hello']!.body;
    if (hello.kind !== 'call') throw new Error('call-hello');
    expect(PhoneIntro.safeParse(hello.args[0]).success).toBe(true);
  });
});

describe('the phone’s new reads and writes, on a scratch home (ADR-067)', () => {
  const saved = process.env.INLOOP_HOME;
  const home = tmp();
  let store: ProjectStore;
  let service: InLoopService;
  let hub: PhoneHub;
  let png: Buffer | undefined;

  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    store = await createProject('crumb', home);
    store.addDecision({ question: 'Which header?', choice: 'B', via: 'click', meetingId: 'mtg_a' });
    store.addFeedback({ text: 'Make the button green.', meetingId: 'between-meetings' });
    png = picture(home);
    addItem('crumb', { kind: 'note', text: 'No stock photos.', addedBy: 'you' }, home);
    if (png)
      addItem('crumb', { kind: 'image', addedBy: 'phone', bytes: png, title: 'Crust' }, home);
    addItem(null, { kind: 'color', color: '#E8A33D', addedBy: 'you' }, home);
    service = new InLoopService({ emit: () => undefined, allowPromote: false, noSpeech: true });
    hub = new PhoneHub({
      service,
      ledger: new CommandLedger(join(home, 'phone-ledger.json')),
      mac: 'Test Mac',
    });
  });
  afterAll(() => {
    hub.close();
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('Today says what this Mac can serve; a loop carries its charter, plan, decisions and feedback', async () => {
    const h = await hub.snapshot('home');
    if (h.body.kind !== 'snapshot' || h.body.name !== 'home') throw new Error('home');
    expect(HomeSnapshot.parse(h.body.data).mac.capabilities).toContain('moodboards');

    const env = await hub.snapshot('loop', 'crumb');
    if (env.body.kind !== 'snapshot' || env.body.name !== 'loop') throw new Error('loop');
    const loop = LoopSnapshot.parse(env.body.data);
    expect(loop.charter?.parts.length).toBeGreaterThan(3);
    expect(loop.charter?.role).toBeTruthy();
    expect(loop.plan?.title).toBeTruthy();
    expect(loop.decisions?.[0]).toMatchObject({ text: 'Which header? → B', meeting: 'mtg_a' });
    expect(loop.feedback?.[0]).toMatchObject({ text: 'Make the button green.', state: 'queued' });
    expect(JSON.stringify(loop)).not.toContain(home);
  });

  it('lists the moodboards and opens one, with small pictures and nothing from the disk', async () => {
    const r = resultOf(await hub.handle(call('phone:moodboards', [])));
    expect(r.ok).toBe(true);
    const list = MoodboardsSnapshot.parse(r.result);
    expect(list.boards.map((b) => b.key)).toEqual(expect.arrayContaining([null, 'crumb']));
    const crumb = list.boards.find((b) => b.key === 'crumb')!;
    expect(crumb.updatedAt).toBeTruthy();
    if (png) expect(crumb.cover).toMatch(/^data:image\/jpeg;base64,/);

    const b = resultOf(await hub.handle(call('phone:board', ['crumb'])));
    const board = BoardSnapshot.parse(b.result);
    expect(board.pins[0]!.kind).toBe(png ? 'image' : 'note');
    if (png) {
      expect(board.pins[0]!.thumb).toMatch(/^data:image\/jpeg;base64,/);
      // A larger picture, sized for the way it travels.
      const pin = board.pins[0]!.id;
      const lan = PinPicture.parse(
        resultOf(await hub.handle(call('phone:pin', ['crumb', pin]))).result,
      );
      const away = PinPicture.parse(
        resultOf(await hub.handle(call('phone:pin', ['crumb', pin]), { connect: 'P1' })).result,
      );
      expect(Buffer.from(away.jpeg.split(',')[1]!, 'base64').length).toBeLessThanOrEqual(
        PIN_BYTES.connect,
      );
      expect(lan.jpeg.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(board)).not.toContain(home);
    // The account's board, by null; a key that isn't a loop is refused.
    expect(
      BoardSnapshot.parse(resultOf(await hub.handle(call('phone:board', [null]))).result).key,
    ).toBe(null);
    expect(resultOf(await hub.handle(call('phone:board', ['../etc']))).ok).toBe(false);
  });

  it('through Connect, a read answers where its snapshot is rather than the whole thing', async () => {
    const r = resultOf(await hub.handle(call('phone:board', ['crumb']), { connect: 'P1' }));
    expect(r).toMatchObject({ ok: true, result: { snapshot: { name: 'board', board: 'crumb' } } });
  });

  it('adds and moves pins with strict arguments: no files, no paths, nothing extra', async () => {
    const add = resultOf(
      await hub.handle(
        call('moodboard:add', [null, { kind: 'note', text: 'Warm light', why: 'Mood' }]),
      ),
    );
    expect(add).toMatchObject({ ok: true, result: { kind: 'note', text: 'Warm light' } });
    const id = (add.result as { id: string }).id;
    // A picture's bytes from the phone go through moodboard:save, never here.
    const file = resultOf(
      await hub.handle(call('moodboard:add', [null, { kind: 'image', base64: 'AAAA' }])),
    );
    expect(file.ok).toBe(false);
    const extra = resultOf(
      await hub.handle(
        call('moodboard:add', [null, { kind: 'note', text: 'x', name: '/etc/passwd' }]),
      ),
    );
    expect(extra.ok).toBe(false);
    const moved = resultOf(
      await hub.handle(call('moodboard:change', [null, { op: 'move', id, to: 'crumb' }])),
    );
    expect(moved).toMatchObject({ ok: true, result: { changed: true } });
    const board = BoardSnapshot.parse(
      resultOf(await hub.handle(call('phone:board', ['crumb']))).result,
    );
    expect(board.pins.some((p) => p.id === id)).toBe(true);
  });

  it('starts a loop From scratch once, and refuses one that waited too long', async () => {
    const c = call('projects:create', [
      'newsletter',
      { title: 'Newsletter', description: 'Weekly.' },
    ]);
    const first = resultOf(await hub.handle(c));
    expect(first).toMatchObject({ ok: true, result: { name: 'newsletter', title: 'Newsletter' } });
    const again = resultOf(await hub.handle(c));
    expect(again.repeat).toBe(true);
    const late = call('projects:create', ['later', {}], Date.now() - LIVE_ONLY_MS - 1000);
    expect(resultOf(await hub.handle(late))).toMatchObject({ ok: false });
    expect(existsSync(join(home, 'later'))).toBe(false);
    const bad = resultOf(
      await hub.handle(call('projects:create', ['x', { loop: 'open', path: '/tmp' }])),
    );
    expect(bad.ok).toBe(false);
  });

  it('edits the charter and answers it as the phone shows it', async () => {
    const r = resultOf(
      await hub.handle(
        call('charter:set', ['crumb', { parts: { done: 'Preorders on a phone.' } }]),
      ),
    );
    expect(r.ok).toBe(true);
    const parts = (r.result as { parts: { field: string; text: string }[] }).parts;
    expect(parts.find((p) => p.field === 'done')?.text).toBe('Preorders on a phone.');
  });

  it('a role on its own leaves a drafted charter to check; saving the parts, even unchanged, checks it', async () => {
    const draft = await createProject('drafted', home);
    draft.saveCharter(
      { what: 'A shared grocery list.' },
      { by: 'past-work', note: 'Drafted from your past work, check it.' },
    );
    expect(isDraftCharter(draft.read('charter.md'))).toBe(true);
    const role = resultOf(await hub.handle(call('charter:set', ['drafted', { role: 'intern' }])));
    expect(role.ok).toBe(true);
    expect(isDraftCharter(draft.read('charter.md'))).toBe(true);
    expect((role.result as { role: string }).role).toBe('intern');
    expect(resultOf(await hub.handle(call('charter:set', ['drafted', { parts: {} }]))).ok).toBe(
      true,
    );
    expect(isDraftCharter(draft.read('charter.md'))).toBe(false);
  });

  it('serves the catalog and settings, without pairing codes; About me refuses a stale edit', async () => {
    const cat = CatalogSnapshot.parse(resultOf(await hub.handle(call('phone:catalog', []))).result);
    expect(cat.starters.length).toBeGreaterThan(0);
    expect(cat.choices.roles.map((r) => r.id)).toContain('employee');

    const set = SettingsSnapshot.parse(
      resultOf(await hub.handle(call('phone:settings', []))).result,
    );
    expect(set.mac).toBe('Test Mac');
    expect(set.phones).toEqual([]);
    expect(set.voice.says).toEqual([]);
    expect(JSON.stringify(set)).not.toContain('inloop://pair');
    const stale = resultOf(await hub.handle(call('brain:set', ['New words.', 'not-the-rev'])));
    expect(stale.ok).toBe(false);
    expect(stale.error?.message).toContain('changed on your Mac');
    const ok = resultOf(await hub.handle(call('brain:set', ['New words.', set.aboutMeRev])));
    // The revision is of what the Mac kept (with its final newline), so a second edit from it
    // isn't taken for a change made on the Mac.
    const after = SettingsSnapshot.parse(
      resultOf(await hub.handle(call('phone:settings', []))).result,
    );
    expect(ok).toMatchObject({ ok: true, result: { aboutMeRev: after.aboutMeRev } });
    const again = resultOf(
      await hub.handle(
        call('brain:set', ['Newer words.', (ok.result as { aboutMeRev: string }).aboutMeRev]),
      ),
    );
    expect(again.ok).toBe(true);
    // The voice the Mac meeting uses; the presenter style stays the Mac window's.
    expect(resultOf(await hub.handle(call('voice:set', [{ claude: 'bf_emma' }]))).ok).toBe(true);
    expect(resultOf(await hub.handle(call('voice:set', [{ presenter: 'orb' }]))).ok).toBe(false);
    // Who hosts (ADR-076): offered with the choices, set from the phone, and only a listed model.
    expect(set.voice.host).toBe('claude-haiku-5-5');
    expect(set.voice.hosts?.map((h) => h.name)).toEqual(['Haiku', 'Sonnet']);
    expect(resultOf(await hub.handle(call('voice:set', [{ host: 'claude-sonnet-5-5' }]))).ok).toBe(
      true,
    );
    const hosted = SettingsSnapshot.parse(
      resultOf(await hub.handle(call('phone:settings', []))).result,
    );
    expect(hosted.voice.host).toBe('claude-sonnet-5-5');
    expect(loadConfig().models.host).toBe('claude-sonnet-5-5');
    expect(resultOf(await hub.handle(call('voice:set', [{ host: 'gpt-9' }]))).ok).toBe(false);
    // More hosts (ADR-101): one not set up on the Mac can't be picked from the phone.
    expect(resultOf(await hub.handle(call('voice:set', [{ host: 'gemini' }]))).ok).toBe(false);
    // Set up on the Mac and agreed to there: the phone sees it as the current host, one more
    // choice, and a Claude takes it back to Claude.
    const file = join(process.env.INLOOP_HOME!, 'config.json');
    const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    writeFileSync(
      file,
      JSON.stringify({
        ...before,
        hosts: {
          use: 'gemini',
          gemini: { model: 'gemini-3.5-flash', consentFor: 'v1:gemini', consentAt: '2026-11-03' },
        },
      }),
    );
    const other = SettingsSnapshot.parse(
      resultOf(await hub.handle(call('phone:settings', []))).result,
    );
    expect(other.voice.host).toBe('gemini');
    expect(other.voice.hosts?.map((h) => h.name)).toEqual(['Haiku', 'Sonnet', 'Gemini']);
    expect(resultOf(await hub.handle(call('voice:set', [{ host: 'claude-haiku-5-5' }]))).ok).toBe(
      true,
    );
    expect(loadConfig().hosts.use).toBe('claude');
    // Still a choice after going back to Claude, so it can be picked again.
    const back = SettingsSnapshot.parse(
      resultOf(await hub.handle(call('phone:settings', []))).result,
    );
    expect(back.voice.host).toBe('claude-haiku-5-5');
    expect(back.voice.hosts?.map((h) => h.id)).toContain('gemini');
    expect(resultOf(await hub.handle(call('voice:set', [{ host: 'gemini' }]))).ok).toBe(true);
    expect(loadConfig().hosts.use).toBe('gemini');
    // Keys and setting one up stay on the Mac.
    for (const m of ['hosts:get', 'hosts:key', 'hosts:use', 'hosts:test'])
      expect(resultOf(await hub.handle(call(m, []))).ok).toBe(false);
  });

  it('keeps what stays on the Mac off the phone', async () => {
    for (const m of ['phone:pair', 'phone:rename', 'connect:set', 'pastwork:read', 'trace:runs'])
      expect(resultOf(await hub.handle(call(m, []))).ok).toBe(false);
  });

  it('sends a fresh board and the moodboards after a phone’s change', async () => {
    const got: PhoneEnvelope[] = [];
    const h = new PhoneHub({
      service,
      ledger: new CommandLedger(join(home, 'phone-ledger-2.json')),
      mac: 'Test Mac',
      snapshotDelayMs: 10,
    });
    h.subscribe((e) => got.push(e));
    await h.handle(call('moodboard:add', ['crumb', { kind: 'color', color: '#3B2A1E' }]));
    const end = Date.now() + 5000;
    while (got.filter((e) => e.body.kind === 'snapshot').length < 2 && Date.now() < end)
      await new Promise((r) => setTimeout(r, 20));
    const names = got.flatMap((e) => (e.body.kind === 'snapshot' ? [e.body.name] : []));
    expect(names).toEqual(expect.arrayContaining(['moodboards', 'board']));
    h.close();
  });
});

describe('keeping the phone’s copies fresh (Codex review)', () => {
  const saved = process.env.INLOOP_HOME;
  const home = tmp();
  let service: InLoopService;
  const events: { type: string }[] = [];
  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    await createProject('crumb', home);
    service = new InLoopService({
      emit: (e) => events.push(e),
      allowPromote: false,
      noSpeech: true,
    });
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  const until = async (ok: () => boolean) => {
    const end = Date.now() + 5000;
    while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  };

  it('carries the words the person corrected, and a new one sends a fresh copy (ADR-111, B22)', async () => {
    const got: PhoneEnvelope[] = [];
    const h = new PhoneHub({ service, ledger: new CommandLedger(), mac: 'M', snapshotDelayMs: 10 });
    h.subscribe((e) => got.push(e));
    events.splice(0);
    await service.call('says:set', ['Julianne', 'Julian']);
    await until(() => events.some((e) => e.type === 'settings-changed'));
    for (const e of events.splice(0)) h.publish(e as never);
    await until(() => got.some((e) => e.body.kind === 'snapshot'));
    const snap = got.find((e) => e.body.kind === 'snapshot')?.body;
    if (snap?.kind !== 'snapshot' || snap.name !== 'settings') throw new Error('no settings');
    expect(SettingsSnapshot.parse(snap.data).voice.says).toEqual([
      { word: 'Julianne', like: 'Julian' },
    ]);
    // Removing it is a change too; removing one that isn't there isn't.
    await service.call('says:remove', ['Julianne']);
    await service.call('says:remove', ['Nobody']);
    await until(() => events.some((e) => e.type === 'settings-changed'));
    expect(events.splice(0).filter((e) => e.type === 'settings-changed')).toHaveLength(1);
    h.close();
  });

  it('a charter or settings edit made on the Mac sends the phone a fresh copy', async () => {
    const got: PhoneEnvelope[] = [];
    const h = new PhoneHub({ service, ledger: new CommandLedger(), mac: 'M', snapshotDelayMs: 10 });
    h.subscribe((e) => got.push(e));
    await service.call('charter:set', ['crumb', { parts: { done: 'Ten orders.' } }]);
    await service.call('brain:set', ['From the Mac.']);
    for (const e of events.splice(0)) h.publish(e as never);
    await until(() => got.filter((e) => e.body.kind === 'snapshot').length >= 2);
    const names = got.flatMap((e) => (e.body.kind === 'snapshot' ? [e.body.name] : []));
    expect(names).toEqual(expect.arrayContaining(['loop', 'settings']));
    // Neither event goes to a phone itself.
    expect(got.some((e) => e.body.kind === 'events')).toBe(false);
    h.close();
  });

  it('two phones editing About me from the same revision: one wins, one is told', async () => {
    const h = new PhoneHub({ service, ledger: new CommandLedger(), mac: 'M' });
    const rev = aboutMeRev((await service.call('brain:get', [])) as string);
    const [a, b] = await Promise.all([
      h.handle(call('brain:set', ['From phone A.', rev])),
      h.handle(call('brain:set', ['From phone B.', rev])),
    ]);
    expect([resultOf(a).ok, resultOf(b).ok].sort()).toEqual([false, true]);
    h.close();
  });

  it('through Connect, a read answers once its document is written', async () => {
    const h = new PhoneHub({ service, ledger: new CommandLedger(), mac: 'M' });
    const written: string[] = [];
    h.onPublish(async (ref) => {
      await new Promise((r) => setTimeout(r, 30));
      written.push(ref.name);
    });
    const r = resultOf(await h.handle(call('phone:settings', []), { connect: 'P1' }));
    expect(r.result).toEqual({ snapshot: { name: 'settings' } });
    expect(written).toEqual(['settings']);
    h.close();
  });

  it('sends the board again when Claude has finished reading it', async () => {
    const got: PhoneEnvelope[] = [];
    let finish: () => void = () => undefined;
    const slow = {
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async () => ({}) as ProjectSummary,
      call: (m: string, args: unknown[]) =>
        m === 'moodboard:read'
          ? new Promise((r) => {
              finish = () => r(null);
            })
          : service.call(m, args),
    };
    const h = new PhoneHub({
      service: slow,
      ledger: new CommandLedger(),
      mac: 'M',
      snapshotDelayMs: 10,
    });
    h.subscribe((e) => got.push(e));
    expect(resultOf(await h.handle(call('moodboard:read', ['crumb']))).result).toEqual({
      reading: true,
    });
    await until(() => got.length >= 1);
    const before = got.length;
    finish();
    await until(() => got.length > before);
    expect(got.at(-1)?.body).toMatchObject({ kind: 'snapshot', name: 'board', board: 'crumb' });
    h.close();
  });
});

describe('the phone’s name (ADR-067)', () => {
  const saved = process.env.INLOOP_HOME;
  beforeAll(() => {
    process.env.INLOOP_HOME = tmp();
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('keeps the newest nickname, and the Mac’s rename wins on the Mac', () => {
    const p = addPhone('iPhone');
    expect(setNickname(p.id, 'Jack’s iPhone', 5)).toBe(true);
    // An older hello (it waited in the relay) never undoes a newer one.
    expect(setNickname(p.id, 'Old name', 3)).toBe(false);
    expect(pairedPhones()[0]).toMatchObject({ nickname: 'Jack’s iPhone', name: 'Jack’s iPhone' });
    renameOnMac(p.id, 'Kitchen phone');
    setNickname(p.id, 'Jack’s phone', 6);
    expect(shownName(pairedPhones()[0]!)).toBe('Kitchen phone');
    expect(pairedPhones()[0]!.nickname).toBe('Jack’s phone');
    renameOnMac(p.id, '');
    expect(shownName(pairedPhones()[0]!)).toBe('Jack’s phone');
    expect(setNickname(p.id, '\u0007\n  ', 9)).toBe(false);
  });

  it('a phone says hello through the hub; Settings shows both names; rename on the Mac', async () => {
    const service: PhoneService = {
      inMeeting: false,
      liveMeeting: () => undefined,
      call: async () => [],
      summary: async () => ({}) as ProjectSummary,
    };
    const hub = new PhoneHub({ service, ledger: new CommandLedger(), mac: 'Test Mac' });
    const host = new PhoneHost({
      service,
      hub,
      emit: () => undefined,
      bridge: { host: '127.0.0.1', port: 0, advertise: false },
    });
    const p = addPhone('iPhone');
    const hi = resultOf(
      await hub.handle(call('phone:hello', [{ name: 'Mia’s phone', rev: 1 }]), { lan: p.id }),
    );
    expect(hi).toMatchObject({
      ok: true,
      result: { id: p.id, name: 'Mia’s phone', nickname: 'Mia’s phone', renamedOnMac: false },
    });
    const renamed = await host.rename(p.id, 'Studio');
    expect(renamed.phones.find((x) => x.id === p.id)).toMatchObject({
      name: 'Studio',
      nickname: 'Mia’s phone',
      renamed: true,
    });
    const again = resultOf(
      await hub.handle(call('phone:hello', [{ name: 'Mia’s 16', rev: 2 }]), { lan: p.id }),
    );
    expect(again.result).toMatchObject({
      name: 'Studio',
      nickname: 'Mia’s 16',
      renamedOnMac: true,
    });
    // A call no transport vouches for, or a name that isn't one, is refused.
    expect(resultOf(await hub.handle(call('phone:hello', [{ name: 'x' }]))).ok).toBe(false);
    expect(resultOf(await hub.handle(call('phone:hello', [{ name: 5 }]), { lan: p.id })).ok).toBe(
      false,
    );
    await expect(host.rename('ffffffff', 'X')).rejects.toThrow('isn’t paired');
    await host.stop();
  });
});
