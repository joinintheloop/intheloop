import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSummary, UiEvent } from '../src/app/shared/ipc.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { ProjectStore } from '../src/core/project/store.js';
import { isLocalRef, PhoneHub, type PhoneService, phoneEvent } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import {
  envelope,
  HomeSnapshot,
  LoopSnapshot,
  type PhoneEnvelope,
  PhoneEnvelope as PhoneEnvelopeSchema,
} from '../src/phone/protocol.js';
import { homeSnapshot } from '../src/phone/snapshots.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** A service that counts what it's asked, for the ledger tests. */
function fakeService(): PhoneService & { calls: [string, unknown[]][]; meeting: boolean } {
  const calls: [string, unknown[]][] = [];
  let n = 0;
  return {
    calls,
    meeting: false,
    get inMeeting() {
      return this.meeting;
    },
    liveMeeting: () => undefined,
    summary: async (name) => ({ name }) as ProjectSummary,
    async call(method, args) {
      calls.push([method, args]);
      if (method === 'work:note') {
        if (!args[1]) throw new Error(`Write a note first. (${process.env.HOME}/secret)`);
        return { id: `fb_${++n}`, building: false };
      }
      // Slow enough that a retry arrives while the first is still running.
      if (method === 'meeting:say') await new Promise((r) => setTimeout(r, 30));
      return null;
    },
  };
}

const call = (method: string, args: unknown[], ts = Date.now()) =>
  envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body'], ts);

const resultOf = (env: PhoneEnvelope) => {
  expect(PhoneEnvelopeSchema.safeParse(env).success).toBe(true);
  if (env.body.kind !== 'result') throw new Error(`not a result: ${env.body.kind}`);
  return env.body;
};

describe('the phone hub (ADR-040)', () => {
  it('answers only allowed calls from a phone, and never throws on junk', async () => {
    const svc = fakeService();
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    // Mac only (ADR-067 opened the rest to the phone).
    for (const m of ['connectors:list', 'trace:promote', 'connect:set', 'phone:pair']) {
      const r = resultOf(
        await hub.handle({ ...call('work:note', []), body: { kind: 'call', method: m, args: [] } }),
      );
      expect(r.ok).toBe(false);
      expect(r.error?.message).toBe(`The phone can't do ${m}.`);
    }
    for (const junk of [null, 'x', 42, {}, { v: 2, id: 'a' }]) {
      const r = resultOf(await hub.handle(junk));
      expect(r.ok).toBe(false);
    }
    const fromMac = { ...call('projects:list', []), from: 'mac' };
    expect(resultOf(await hub.handle(fromMac)).ok).toBe(false);
    // A meeting call with no meeting running is refused, not quietly "done".
    const say = resultOf(await hub.handle(call('meeting:say', ['hi'])));
    expect(say).toMatchObject({
      ok: false,
      error: { message: 'No meeting is running on your Mac.' },
    });
    expect(svc.calls).toEqual([]);
  });

  // The owner, Nov 1: the phone's "This meeting" list showed the sections but a tap did nothing.
  it('lets the phone jump the meeting to a section, once per command, only in a meeting', async () => {
    const svc = fakeService();
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    const hello = hub.hello().body;
    expect(hello.kind === 'hello' && hello.capabilities).toContain('jump');
    const go = call('meeting:go', [{ how: 'jump', to: 'look' }]);
    expect(resultOf(await hub.handle(go)).ok).toBe(false);
    svc.meeting = true;
    const again = call('meeting:go', [{ how: 'jump', to: 'look' }]);
    expect(resultOf(await hub.handle(again)).ok).toBe(true);
    expect(resultOf(await hub.handle(again)).ok).toBe(true);
    expect(svc.calls).toEqual([['meeting:go', [{ how: 'jump', to: 'look' }]]]);
  });

  it('phone:leave answers first, then forgets the phone the transport says sent it', async () => {
    const svc = fakeService();
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    // Nothing set up to forget phones (a hub on its own): it says so.
    expect(resultOf(await hub.handle(call('phone:leave', []), { lan: 'ph1' })).ok).toBe(false);
    const left: unknown[] = [];
    hub.onLeave(async (caller) => {
      left.push(caller);
    });
    // A transport that didn't say who sent it: nobody to forget.
    const anon = resultOf(await hub.handle(call('phone:leave', [])));
    expect(anon).toMatchObject({
      ok: false,
      error: { message: 'Only a paired phone can leave this Mac.' },
    });
    const r = resultOf(await hub.handle(call('phone:leave', []), { lan: 'ph1' }));
    expect(r).toMatchObject({ ok: true, result: { left: true } });
    // The answer is out before the phone is forgotten (its secret is what carries the answer).
    expect(left).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));
    expect(left).toEqual([{ lan: 'ph1' }]);
    // It never reaches the service, and leaving again is the same as once.
    await hub.handle(call('phone:leave', []), { connect: 'P1' });
    await new Promise((r) => setTimeout(r, 5));
    expect(left).toEqual([{ lan: 'ph1' }, { connect: 'P1' }]);
    expect(svc.calls).toEqual([]);
  });

  it('applies a command once: a retry, even after a restart, gets the first answer back', async () => {
    const dir = tmp();
    const file = join(dir, 'phone-ledger.json');
    const svc = fakeService();
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(file) });
    const note = call('work:note', ['crumb', 'Make the preorder button green.']);
    const first = resultOf(await hub.handle(note));
    expect(first).toMatchObject({ ok: true, result: { id: 'fb_1' }, for: note.id });
    expect(first.repeat).toBeUndefined();
    const again = resultOf(await hub.handle(note));
    expect(again).toMatchObject({ ok: true, repeat: true, result: { id: 'fb_1' } });
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // The service restarts: a new ledger read from the same file still knows the command.
    const restarted = new PhoneHub({ service: svc, ledger: new CommandLedger(file) });
    expect(resultOf(await restarted.handle(note))).toMatchObject({
      ok: true,
      repeat: true,
      result: { id: 'fb_1' },
    });
    expect(svc.calls.filter(([m]) => m === 'work:note')).toHaveLength(1);

    // A failed command is remembered as failed, with this Mac's folders out of the message.
    const bad = call('work:note', ['crumb', '']);
    const failed = resultOf(await restarted.handle(bad));
    expect(failed.ok).toBe(false);
    expect(failed.error?.message).not.toContain(process.env.HOME!);
    expect(resultOf(await restarted.handle(bad))).toMatchObject({ ok: false, repeat: true });
    expect(svc.calls.filter(([m]) => m === 'work:note')).toHaveLength(2);
  });

  it('runs two copies of one command arriving together once', async () => {
    const svc = fakeService();
    svc.meeting = true;
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    const say = call('meeting:say', ['Yes, much better.']);
    const [a, b] = await Promise.all([hub.handle(say), hub.handle(say)]);
    expect(resultOf(a).ok).toBe(true);
    expect([resultOf(a).repeat, resultOf(b).repeat]).toEqual([undefined, true]);
    expect(svc.calls).toHaveLength(1);
  });

  it('says so, rather than running it again, when the Mac stopped mid-command', async () => {
    const file = join(tmp(), 'l.json');
    const cut = new CommandLedger(file);
    const note = call('work:note', ['crumb', 'Green, please.']);
    cut.begin(note.id, 'work:note'); // and the process died here
    const svc = fakeService();
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(file) });
    const r = resultOf(await hub.handle(note));
    expect(r).toMatchObject({ ok: false, repeat: true });
    expect(r.error?.message).toMatch(/may not have happened/);
    expect(svc.calls).toEqual([]);
    // And a command too old for the ledger to remember is refused.
    const old = call('work:note', ['crumb', 'x'], Date.now() - 40 * 86_400_000);
    expect(resultOf(await hub.handle(old)).error?.message).toMatch(/too old/);
  });

  it('keeps the ledger to 30 days and a bounded number of commands, and reads only commands', async () => {
    let now = Date.UTC(2026, 9, 1);
    const file = join(tmp(), 'l.json');
    const ledger = new CommandLedger(file, () => now, { maxEntries: 3, maxAgeMs: 30 * 86_400_000 });
    for (const id of ['a', 'b', 'c', 'd']) {
      ledger.begin(id, 'work:note');
      ledger.finish(id, { ok: true, result: { id } });
      now += 1000;
    }
    expect(ledger.get('a')).toBeUndefined();
    expect(ledger.size).toBe(3);
    now += 31 * 86_400_000;
    expect(new CommandLedger(file, () => now).size).toBe(0);

    // Reads aren't commands: a repeated read is just read again, and not written down.
    const svc = fakeService();
    const f2 = join(tmp(), 'l2.json');
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(f2) });
    const list = call('projects:list', []);
    await hub.handle(list);
    expect(resultOf(await hub.handle(list)).repeat).toBeUndefined();
    expect(new CommandLedger(f2).size).toBe(0);
  });

  it('refuses a retry of a command the ledger dropped for room, instead of running it again', async () => {
    const svc = fakeService();
    const file = join(tmp(), 'l.json');
    const small = () =>
      new CommandLedger(file, Date.now, { maxEntries: 2, maxAgeMs: 30 * 86_400_000 });
    const hub = new PhoneHub({ service: svc, ledger: small() });
    const t = Date.now();
    const notes = [0, 1, 2].map((i) => call('work:note', ['crumb', `note ${i}`], t + i));
    for (const n of notes) expect(resultOf(await hub.handle(n)).ok).toBe(true);
    // The first was dropped to keep two; after a restart too, its retry is refused, not re-run.
    const restarted = new PhoneHub({ service: svc, ledger: small() });
    expect(resultOf(await restarted.handle(notes[0]!)).error?.message).toMatch(/too old/);
    expect(resultOf(await restarted.handle(notes[2]!))).toMatchObject({ ok: true, repeat: true });
    expect(svc.calls).toHaveLength(3);
  });

  it('sends events in batches with a rising seq and one boot id, phone-sized', async () => {
    const hub = new PhoneHub({
      service: fakeService(),
      ledger: new CommandLedger(join(tmp(), 'l.json')),
      coalesceMs: 10,
      snapshotDelayMs: 60_000,
    });
    const got: PhoneEnvelope[] = [];
    const off = hub.subscribe((e) => got.push(e));
    hub.publish({ type: 'mic', level: 0.3, hearing: true });
    hub.publish({ type: 'spoken', text: 'The name is bigger now.' });
    hub.publish({
      type: 'stage',
      item: { kind: 'site', page: 'index.html', caption: 'http://127.0.0.1:5173/index.html' },
      url: 'http://127.0.0.1:5173/index.html',
      images: { before: 'data:image/png;base64,AAAA' },
    } as UiEvent);
    await new Promise((r) => setTimeout(r, 40));
    hub.publish({ type: 'presence', presence: 'listening' });
    hub.flush();
    off();
    const batches = got.filter((e) => e.body.kind === 'events');
    expect(batches).toHaveLength(2);
    const [one, two] = batches.map(
      (b) => b.body as Extract<PhoneEnvelope['body'], { kind: 'events' }>,
    );
    expect([one!.seq, two!.seq]).toEqual([1, 2]);
    expect(one!.boot).toBe(hub.boot);
    expect(two!.boot).toBe(hub.boot);
    // The stage's picture follows it; with no meeting's project to picture, it has no parts.
    expect(one!.events.map((e) => e.type)).toEqual(['spoken', 'stage', 'stage-image']);
    expect(one!.events[1]).toEqual({ type: 'stage', item: { kind: 'site', page: 'index.html' } });
    expect(one!.events[2]).toMatchObject({ type: 'stage-image', parts: [] });
    // A new service run is a new boot.
    expect(
      new PhoneHub({ service: fakeService(), ledger: new CommandLedger(join(tmp(), 'x.json')) })
        .boot,
    ).not.toBe(hub.boot);
    hub.close();
  });

  it('keeps local addresses and files out of what the phone sees', () => {
    for (const s of [
      'http://127.0.0.1:5173/',
      'http://localhost:8080/x',
      'http://[::1]:3000',
      'file:///Users/sam/x.png',
      '/Users/sam/InTheLoop/crumb/site/index.html',
      '/private/tmp/x',
    ])
      expect(isLocalRef(s), s).toBe(true);
    for (const s of [
      'index.html',
      'decks/pitch.slides.md',
      'https://crumbandco.square.site',
      'Hours: 7 to 2',
    ])
      expect(isLocalRef(s), s).toBe(false);
    const before = phoneEvent({
      type: 'stage',
      item: {
        kind: 'before_after',
        before: 'abc1234^',
        after: 'abc1234',
        caption: '/Users/me/a.png',
      },
      images: { before: 'data:image/png;base64,AAAA' },
    } as UiEvent);
    expect(before).toEqual({
      type: 'stage',
      item: { kind: 'before_after', before: 'abc1234^', after: 'abc1234' },
    });
    expect(phoneEvent({ type: 'audio' } as UiEvent)).toBeNull();
    expect(phoneEvent({ type: 'host', text: 'Hi.' })).toEqual({ type: 'host', text: 'Hi.' });
  });
});

describe('phone snapshots on a scratch project (ADR-040)', () => {
  const saved = process.env.INLOOP_HOME;
  const home = tmp();
  let store: ProjectStore;
  let service: InLoopService;
  let hub: PhoneHub;
  let question = '';

  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    store = await createProject('crumb', home);
    const started = new Date(Date.now() - 90 * 60_000).toISOString();
    const ended = new Date(Date.now() - 60 * 60_000).toISOString();
    store.write(
      'transcripts/2026-10-28.md',
      '# Meeting mtg_test_crumb\n\nHost: Since last time, the header changed.\n[L1] You: Make the name bigger.\nHost: Noted.\n',
    );
    store.upsertMeeting({
      id: 'mtg_test_crumb',
      mode: 'live',
      status: 'held',
      started_at: started,
      ended_at: ended,
      agenda: [],
      transcript: 'transcripts/2026-10-28.md',
    });
    store.upsertMeeting({
      id: 'mtg_old_crumb',
      mode: 'live',
      status: 'held',
      started_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      ended_at: new Date(Date.now() - 3 * 86_400_000 + 600_000).toISOString(),
      agenda: [],
      transcript: '../../../etc/passwd',
    });
    store.upsertMeeting({
      id: 'mtg_next_crumb',
      mode: 'live',
      status: 'scheduled',
      scheduled_for: new Date(Date.now() + 86_400_000).toISOString(),
      agenda: [],
    });
    store.addDecision({
      question: 'Which header?',
      choice: 'B: illustrated',
      via: 'click',
      meetingId: 'mtg_test_crumb',
    });
    question = store.addQuestion('Do you have a logo file?', 'run_x').id;
    const fb = store.addFeedback({ text: 'Make the button green.', meetingId: 'between-meetings' });
    store.addFeedback({ text: 'Said in a meeting.', meetingId: 'mtg_test_crumb' });
    store.setFeedbackStatus(fb.id, 'done');
    // After the meeting: one builder commit (counts), the meeting's own commit and a note (don't).
    writeFileSync(join(store.dir, 'site', 'index.html'), '<h1>Crumb and Co</h1>\n');
    await commit(store.dir, 'Bigger bakery name', { 'InLoop-Run': 'run_b1' }, ['site/index.html']);
    writeFileSync(join(store.dir, 'site', 'index.html'), '<h1>Crumb &amp; Co</h1>\n');
    await commit(store.dir, 'Meeting wrap-up', { 'InLoop-Meeting': 'mtg_x', 'InLoop-Run': 'r' }, [
      'site/index.html',
    ]);
    await commit(store.dir, 'Note between meetings: green', { 'InLoop-Event': 'note' }, [
      'feedback.md',
      'plan.md',
      'questions.md',
      'decisions.md',
      'sessions.json',
      'transcripts/2026-10-28.md',
    ]);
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

  it('builds Today: loops, the week, and what needs the person', async () => {
    const env = await hub.snapshot('home');
    expect(PhoneEnvelopeSchema.safeParse(env).success).toBe(true);
    if (env.body.kind !== 'snapshot' || env.body.name !== 'home') throw new Error('not home');
    const data = HomeSnapshot.parse(env.body.data);
    expect(data.mac).toMatchObject({ name: 'Test Mac', awake: true });
    expect(data.loops.map((l) => l.name)).toEqual(['crumb']);
    // The template it started from goes too: the iPhone's empty Work tab says what the first
    // meeting leads to from it (ADR-072).
    expect(data.loops[0]).toHaveProperty('loop', 'open');
    // The week from the start of today: tomorrow's booking is on it (the held meeting may not
    // be, just after midnight).
    expect(
      data.calendar.some((c) => c.kind === 'meeting' && c.meetingId === 'mtg_next_crumb'),
    ).toBe(true);
    expect(data.inbox).toEqual([
      {
        kind: 'question',
        project: 'crumb',
        id: question,
        text: 'Do you have a logo file?',
        state: 'open',
      },
      expect.objectContaining({ kind: 'feedback', text: 'Make the button green.', state: 'done' }),
    ]);
    expect(data.live).toBeUndefined();
  });

  it('builds a loop: minutes with decisions, what was built after, and the transcript tail', async () => {
    const env = await hub.snapshot('loop', 'crumb');
    if (env.body.kind !== 'snapshot' || env.body.name !== 'loop') throw new Error('not loop');
    const data = LoopSnapshot.parse(env.body.data);
    expect(data.loop.name).toBe('crumb');
    expect(data.work.map((w) => w.path)).toContain('index.html');
    expect(data.meetings.map((m) => m.id)).toEqual(['mtg_test_crumb', 'mtg_old_crumb']);
    const [last, old] = data.meetings;
    expect(last).toMatchObject({
      minutes: 30,
      decisions: ['Which header? → B: illustrated'],
      built: ['Bigger bakery name'],
      excerpt: [
        { who: 'claude', text: 'Since last time, the header changed.' },
        { who: 'you', text: 'Make the name bigger.' },
        { who: 'claude', text: 'Noted.' },
      ],
    });
    // A transcript path outside transcripts/ is never read.
    expect(old!.excerpt).toEqual([]);
    expect(data.questions.map((q) => q.id)).toEqual([question]);
    await expect(hub.snapshot('loop', '../etc')).rejects.toThrow();
  });

  it('answers a question from the phone once, in the person’s words', async () => {
    const answer = call('questions:answer', [
      'crumb',
      question,
      'Yes, I’ll send the Instagram one.',
    ]);
    expect(resultOf(await hub.handle(answer))).toMatchObject({
      ok: true,
      result: { answered: true },
    });
    expect(resultOf(await hub.handle(answer))).toMatchObject({ ok: true, repeat: true });
    const q = store.questions().find((x) => x.id === question)!;
    // Committed, so pausing a build (which discards uncommitted questions.md) can't lose it.
    const { execFileSync } = await import('node:child_process');
    expect(
      execFileSync('git', ['-C', store.dir, 'status', '--porcelain', 'questions.md'], {
        encoding: 'utf8',
      }),
    ).toBe('');
    expect(q).toMatchObject({
      status: 'done',
      attrs: { answer: 'Yes, I’ll send the Instagram one.', via: 'phone' },
    });
    // Answering again with a new command id is refused: it's no longer open.
    const twice = call('questions:answer', ['crumb', question, 'No.']);
    expect(resultOf(await hub.handle(twice)).error?.message).toMatch(/already answered/);
    expect(readFileSync(store.path('questions.md'), 'utf8').match(/answer=/g)).toHaveLength(1);
    const home = await hub.snapshot('home');
    if (home.body.kind !== 'snapshot' || home.body.name !== 'home') throw new Error('not home');
    expect(home.body.data.inbox.filter((i) => i.kind === 'question')).toEqual([]);
  });

  it('refuses meeting:next with no meeting, and the service refuses a bad question id', async () => {
    await expect(service.call('meeting:next', [])).rejects.toThrow(/No meeting/);
    await expect(service.call('questions:answer', ['crumb', '../x', 'hi'])).rejects.toThrow(
      /not a question id/,
    );
  });
});

describe('Today says where the live meeting runs', () => {
  it('names the phone or the Mac, so a phone that was taken over stops leading it (Codex review)', async () => {
    const base = {
      mac: 'Mac',
      now: new Date('2026-10-31T10:00:00.000Z'),
      loops: [],
      calendar: [],
      open: () => {
        throw new Error('no project');
      },
    };
    const live = { project: 'crumb', startedAt: '2026-10-31T09:55:00.000Z' };
    const mac = await homeSnapshot({ ...base, live: { ...live, channel: 'mac' } });
    expect(HomeSnapshot.parse(mac).live).toMatchObject({ project: 'crumb', channel: 'mac' });
    const older = await homeSnapshot({ ...base, live });
    expect(HomeSnapshot.parse(older).live).not.toHaveProperty('channel');
  });
});
