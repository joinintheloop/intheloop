import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { hostWordsAfter } from '../src/core/evals/runner.js';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import {
  type HostContext,
  hostTools,
  lookAtScreen,
  type MeetingState,
  NOT_SHARING,
  SCREEN_LATE,
} from '../src/core/meeting/host-tools.js';
import { sharingText, turnNote } from '../src/core/meeting/navigate.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import { QUIET_SCREEN_TEXT, ScreenAssembler, saveScreen } from '../src/core/meeting/screens.js';
import { liveScreenNote, turnPictures } from '../src/core/meeting/session.js';
import type { LivePreview } from '../src/core/preview/live.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { CAPABILITIES, PhoneHub, type PhoneService, phoneEvent } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, PHONE_METHODS, type PhoneEnvelope, PhoneScreen } from '../src/phone/protocol.js';
import { AppChannel, HELD_FRAME_MS } from '../src/service/app-channel.js';
import { testTrace, tmp } from './helpers.js';

/** A tiny "JPEG": the start-of-image marker and some bytes. */
const jpeg = (n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);

const part = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  part: 1,
  of: 1,
  data: jpeg().toString('base64'),
  from: 'live',
  ...extra,
});

/** A channel with frames saved in a loop folder, and what it sent. */
function setup() {
  const events: UiEvent[] = [];
  const dir = tmp();
  const ch = new AppChannel((e) => events.push(e), {} as LivePreview, undefined, undefined, false);
  const frame = (id: string, extra: Record<string, unknown> = {}) => {
    const path = saveScreen(dir, { id, jpeg: jpeg() });
    ch.screen({ id, path, from: 'live', ...extra });
    return path;
  };
  return { events, ch, frame, dir };
}

/** How many turns are waiting for the host (without taking one). */
const queued = (ch: AppChannel) => (ch as unknown as { turns: unknown[] }).turns.length;

describe('a live frame from the phone', () => {
  it('is a ScreenPart with why, hold and ask; an old part still parses', () => {
    expect(
      PhoneScreen.safeParse(part('scr_live_0001', { why: 'turn-end', hold: true })).success,
    ).toBe(true);
    expect(
      PhoneScreen.safeParse(part('scr_live_0001', { why: 'asked', ask: 'look_abc123' })).success,
    ).toBe(true);
    expect(PhoneScreen.safeParse(part('scr_live_0001', { why: 'whenever' })).success).toBe(false);
    expect(PhoneScreen.safeParse(part('scr_live_0001', { ask: 'no spaces' })).success).toBe(false);
    expect(PhoneScreen.safeParse(part('scr_live_0001', { from: 'shortcut' })).success).toBe(true);
    const r = new ScreenAssembler().add(part('scr_live_0001', { why: 'asked', ask: 'look_abc' }));
    if (!r.complete) throw new Error('not complete');
    expect(r.screen).toMatchObject({ from: 'live', why: 'asked', ask: 'look_abc' });
    const old = new ScreenAssembler().add(part('scr_live_0002', { from: 'shortcut' }));
    if (!old.complete) throw new Error('not complete');
    expect(old.screen).not.toHaveProperty('why');
    expect(old.screen).not.toHaveProperty('hold');
  });

  it('goes on stage with no "you" line, and held frames go with the next line', async () => {
    const { events, ch, frame } = setup();
    const p1 = frame('scr_live_0001', { why: 'speech-start', hold: true });
    const p2 = frame('scr_live_0002', { why: 'turn-end', hold: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(events.filter((e) => e.type === 'you')).toEqual([]);
    expect(events.filter((e) => e.type === 'stage').at(-1)).toMatchObject({
      item: { kind: 'screen', id: 'scr_live_0002', caption: 'Your screen' },
    });
    // Held: no turn of their own.
    expect(queued(ch)).toBe(0);
    ch.userTurn('I tapped create account.');
    const turn = await ch.nextTurn();
    expect(turn).toMatchObject({
      text: 'I tapped create account.',
      screens: [
        { id: 'scr_live_0001', path: p1, why: 'speech-start' },
        { id: 'scr_live_0002', path: p2, why: 'turn-end' },
      ],
    });
    // Only once.
    ch.userTurn('And again.');
    expect((await ch.nextTurn())?.screens).toBeUndefined();
  });

  it('keeps at most three held frames, for two minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { ch, frame } = setup();
    for (const n of [1, 2, 3, 4]) frame(`scr_live_000${n}`, { hold: true });
    ch.userTurn('Look.');
    expect((await ch.nextTurn())?.screens?.map((f) => f.id)).toEqual([
      'scr_live_0002',
      'scr_live_0003',
      'scr_live_0004',
    ]);
    frame('scr_live_0005', { hold: true });
    vi.setSystemTime(1_000_000 + HELD_FRAME_MS + 1);
    ch.userTurn('Later.');
    expect((await ch.nextTurn())?.screens).toBeUndefined();
  });

  it('sent alone is a quiet turn of its own, with no filler, and a newer one replaces it', async () => {
    const { ch, frame } = setup();
    const bridge = { turn: vi.fn(), cancel: vi.fn(), prepareAhead: vi.fn(), hostStarted: vi.fn() };
    (ch as unknown as { bridge: typeof bridge }).bridge = bridge;
    frame('scr_live_0001', { why: 'changed' });
    frame('scr_live_0002', { why: 'changed' });
    const turn = await ch.nextTurn();
    expect(turn?.text).toBe(QUIET_SCREEN_TEXT);
    expect(turn?.screens?.map((f) => f.id)).toEqual(['scr_live_0002']);
    expect(bridge.turn).not.toHaveBeenCalled();
    expect(queued(ch)).toBe(0);
    // A line from the person still gets the bridge.
    ch.userTurn('Hello?');
    expect(bridge.turn).toHaveBeenCalledWith('Hello?', { answering: false });
  });
});

describe('sharing the screen live', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the host once with the next turn when it starts and stops', async () => {
    const { ch } = setup();
    expect(ch.sharing(true)).toEqual({ ok: true });
    expect(ch.isSharing).toBe(true);
    ch.userTurn('Watch this.');
    const t1 = await ch.nextTurn();
    expect(t1?.sharing).toBe(true);
    expect(turnNote(t1!)).toContain(sharingText(true));
    expect(sharingText(true)).toMatch(/look_at_screen/);
    ch.userTurn('And this.');
    expect((await ch.nextTurn())?.sharing).toBeUndefined();
    ch.sharing(false);
    ch.userTurn('Done.');
    const t3 = await ch.nextTurn();
    expect(t3?.sharing).toBe(false);
    expect(turnNote(t3!)).toContain('They stopped sharing their screen.');
    // Started and stopped before the host heard: nothing to tell.
    ch.sharing(true);
    ch.sharing(false);
    ch.userTurn('Hm.');
    expect((await ch.nextTurn())?.sharing).toBeUndefined();
  });

  it('ends with the meeting', () => {
    const { ch } = setup();
    ch.sharing(true);
    ch.leave();
    expect(ch.isSharing).toBe(false);
  });
});

describe('look_at_screen', () => {
  it('says so at once when they aren’t sharing', async () => {
    const { ch, events } = setup();
    expect(await ch.lookAtScreen()).toEqual({ ok: false, why: 'not-sharing' });
    expect(events.some((e) => e.type === 'screen-wanted')).toBe(false);
  });

  it('asks the phone and takes the frame that answers, without a turn', async () => {
    const { ch, events, frame } = setup();
    ch.sharing(true);
    const looking = ch.lookAtScreen();
    const wanted = events.find((e) => e.type === 'screen-wanted');
    if (wanted?.type !== 'screen-wanted') throw new Error('not asked');
    expect(wanted.id).toMatch(/^[A-Za-z0-9_-]{4,40}$/);
    // A frame for some other request doesn't answer it.
    frame('scr_live_0009', { why: 'asked', ask: 'look_other' });
    const path = frame('scr_live_0001', { why: 'asked', ask: wanted.id });
    expect(await looking).toEqual({
      ok: true,
      screen: { id: 'scr_live_0001', path, why: 'asked' },
    });
    // The stray asked frame waits for their next line instead.
    ch.userTurn('So?');
    expect((await ch.nextTurn())?.screens?.map((f) => f.id)).toEqual(['scr_live_0009']);
    expect(queued(ch)).toBe(0);
  });

  it('gives up after the wait, or when sharing stops', async () => {
    const { ch } = setup();
    ch.sharing(true);
    expect(await ch.lookAtScreen(10)).toEqual({ ok: false, why: 'timeout' });
    const looking = ch.lookAtScreen();
    ch.sharing(false);
    expect(await looking).toEqual({ ok: false, why: 'not-sharing' });
  });

  it('is a host tool only when the channel can, and returns the picture', async () => {
    const dir = tmp();
    const path = saveScreen(dir, { id: 'scr_live_0001', jpeg: jpeg() });
    const state = {
      phase: 'review',
      facts: initialFacts('rev1'),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      screens: new Set<string>(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    } as MeetingState;
    const base = { state, trace: testTrace('host'), meetingId: 'mtg_x' } as unknown as HostContext;
    const names = (ctx: HostContext) => hostTools(ctx).map((t) => t.name);
    expect(names(base)).not.toContain('look_at_screen');
    const look = vi.fn(async () => ({ ok: true as const, screen: { id: 'scr_live_0001', path } }));
    expect(names({ ...base, lookAtScreen: look })).toContain('look_at_screen');

    const r = await lookAtScreen({ state, lookAtScreen: look });
    expect(r.content[0]).toEqual({
      type: 'image',
      data: jpeg().toString('base64'),
      mimeType: 'image/jpeg',
    });
    expect(r.content[1]).toMatchObject({ type: 'text' });
    expect((r.content[1] as { text: string }).text).toContain(
      '"kind":"screen","id":"scr_live_0001"',
    );
    expect(state.screens?.has('scr_live_0001')).toBe(true);

    const no = await lookAtScreen({
      state,
      lookAtScreen: async () => ({ ok: false, why: 'not-sharing' }),
    });
    expect(no.content).toEqual([{ type: 'text', text: NOT_SHARING }]);
    const late = await lookAtScreen({
      state,
      lookAtScreen: async () => ({ ok: false, why: 'timeout' }),
    });
    expect(late.content).toEqual([{ type: 'text', text: SCREEN_LATE }]);
  });
});

describe('the host sees live frames', () => {
  it('as image blocks, with a short note on which is which', () => {
    const dir = tmp();
    const a = saveScreen(dir, { id: 'scr_live_0001', jpeg: jpeg() });
    const b = saveScreen(dir, { id: 'scr_live_0002', jpeg: jpeg(10) });
    const screens = new Set<string>();
    const r = turnPictures(
      {
        screens: [
          { id: 'scr_live_0001', path: a, why: 'speech-start' },
          { id: 'scr_live_0002', path: b, why: 'turn-end' },
          { id: 'scr_live_0003', path: join(dir, 'missing.jpg') },
        ],
      },
      screens,
    );
    expect(r.images.map((i) => [i.id, i.mediaType])).toEqual([
      ['scr_live_0001', 'image/jpeg'],
      ['scr_live_0002', 'image/jpeg'],
    ]);
    expect(r.images[1]!.data).toBe(jpeg(10).toString('base64'));
    expect([...screens]).toEqual(['scr_live_0001', 'scr_live_0002']);
    expect(r.note).toBe(
      liveScreenNote([
        { id: 'scr_live_0001', why: 'speech-start' },
        { id: 'scr_live_0002', why: 'turn-end' },
      ]),
    );
    expect(r.note).toMatch(/1 as they started talking, id scr_live_0001; 2 as they finished/);
    expect(r.note).toContain('"kind":"screen","id":"scr_live_0002"');
    expect(r.note.length).toBeLessThan(400);
    // A quiet update (nothing said) tells the host a reply would interrupt.
    expect(r.note).not.toMatch(/They said nothing/);
    const quiet = turnPictures({
      text: QUIET_SCREEN_TEXT,
      screens: [{ id: 'scr_live_0002', path: b, why: 'changed' }],
    });
    expect(quiet.note).toMatch(/They said nothing: speak only if it's worth interrupting/);
    // A turn without pictures has none.
    expect(turnPictures({}, screens)).toEqual({ images: [], note: '' });
  });
});

describe('the phone hub', () => {
  it('lists screen-live, forwards screen-wanted, and takes meeting:sharing in a meeting', async () => {
    expect(CAPABILITIES).toContain('screen-live');
    expect(PHONE_METHODS).toContain('meeting:sharing');
    expect(phoneEvent({ type: 'screen-wanted', id: 'look_abc123' })).toEqual({
      type: 'screen-wanted',
      id: 'look_abc123',
    });
    const calls: [string, unknown[]][] = [];
    const svc = {
      inMeeting: true,
      liveMeeting: () => undefined,
      async call(method: string, args: unknown[]) {
        calls.push([method, args]);
        return { ok: true };
      },
    } as unknown as PhoneService;
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    const call = (inMeeting: boolean) => {
      (svc as { inMeeting: boolean }).inMeeting = inMeeting;
      return hub.handle(
        envelope(
          'phone',
          {
            kind: 'call',
            method: 'meeting:sharing',
            args: [{ on: true }],
          } as PhoneEnvelope['body'],
          Date.now(),
        ),
      );
    };
    const r = await call(true);
    expect(r.body).toMatchObject({ kind: 'result', ok: true, result: { ok: true } });
    expect(calls).toEqual([['meeting:sharing', [{ on: true }]]]);
    const refused = await call(false);
    expect(refused.body).toMatchObject({ kind: 'result', ok: false });
    expect(calls).toHaveLength(1);
  });
});

describe('evals with a live screen', () => {
  it('a scripted /screen turn carries frames, and alone is a quiet update', async () => {
    const p = new ScriptedPerson(
      ['/screen a.jpg:speech-start b.jpg:turn-end | It broke.', '/screen c.jpg:changed | '],
      [],
      [],
      { dir: '/cases/x' },
    );
    const t1 = await p.nextTurn();
    expect(t1).toMatchObject({
      text: 'It broke.',
      sharing: true,
      screens: [
        { path: '/cases/x/a.jpg', why: 'speech-start' },
        { path: '/cases/x/b.jpg', why: 'turn-end' },
      ],
    });
    const t2 = await p.nextTurn();
    expect(t2).toMatchObject({ text: QUIET_SCREEN_TEXT, screens: [{ path: '/cases/x/c.jpg' }] });
    expect(t2?.sharing).toBeUndefined();
  });

  it('counts what the host said in answer to one line', () => {
    const ev = (type: string, data: unknown, role = 'host') =>
      ({ type, data, role }) as unknown as TraceEvent;
    const events = [
      ev('assistant.text', { text: 'Opening words here.' }),
      ev('transcript.line', { line_id: 'L1', speaker: 'person', text: 'hi' }, 'meeting'),
      ev('assistant.text', { text: 'One two three.' }),
      ev('transcript.line', { line_id: 'L2', speaker: 'person', text: 'x' }, 'meeting'),
      ev('assistant.text', { text: 'Four.' }),
    ];
    expect(hostWordsAfter(events, 'L1')).toEqual(['One two three.']);
    expect(hostWordsAfter(events, 'L2')).toEqual(['Four.']);
  });
});
