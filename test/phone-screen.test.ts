import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { type MeetingState, NO_SCREEN, showOnStage } from '../src/core/meeting/host-tools.js';
import { Inbox } from '../src/core/meeting/inbox.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import {
  MAX_SCREEN_BYTES,
  SCREEN_PARTS_TTL_MS,
  ScreenAssembler,
  saveScreen,
  screenPath,
} from '../src/core/meeting/screens.js';
import { screenNote } from '../src/core/meeting/session.js';
import { type StageItem, StageItemSchema } from '../src/core/meeting/stage.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { eventsOf, readTrace } from '../src/core/trace/reader.js';
import { PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, PHONE_METHODS, type PhoneEnvelope, PhoneScreen } from '../src/phone/protocol.js';
import { AppChannel } from '../src/service/app-channel.js';
import { testTrace, tmp } from './helpers.js';

/** A tiny "JPEG": the start-of-image marker and some bytes. */
const jpeg = (n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const ID = 'scr_test_0001';

/** Splits a picture into `meeting:screen` parts, as a phone sends them through Connect. */
function parts(bytes: Buffer, of: number, extra: Record<string, unknown> = {}) {
  const size = Math.ceil(bytes.length / of);
  return Array.from({ length: of }, (_, i) => ({
    id: ID,
    part: i + 1,
    of,
    data: bytes.subarray(i * size, (i + 1) * size).toString('base64'),
    from: 'shortcut',
    ...(i === 0 && { width: 1179, height: 2556 }),
    ...extra,
  }));
}

describe('a screenshot from the phone (ADR-081)', () => {
  it('is a phone method, and its argument is checked', () => {
    expect(PHONE_METHODS).toContain('meeting:screen');
    const [one] = parts(jpeg(), 1);
    expect(PhoneScreen.safeParse(one).success).toBe(true);
    expect(PhoneScreen.safeParse({ ...one, id: 'short' }).success).toBe(false);
    expect(PhoneScreen.safeParse({ ...one, of: 13 }).success).toBe(false);
    expect(PhoneScreen.safeParse({ ...one, data: 'not base64!' }).success).toBe(false);
    expect(PhoneScreen.safeParse({ ...one, from: 'broadcast' }).success).toBe(false);
    expect(PhoneScreen.safeParse({ ...one, note: 'x'.repeat(501) }).success).toBe(false);
  });

  it('puts parts together in any order, and a repeated part is harmless', () => {
    const bytes = jpeg(300);
    const ps = parts(bytes, 3, { note: undefined });
    const a = new ScreenAssembler();
    expect(a.add(ps[2]).complete).toBe(false);
    expect(a.add(ps[2]).complete).toBe(false);
    expect(a.add(ps[0]).complete).toBe(false);
    const r = a.add(ps[1]);
    if (!r.complete) throw new Error('not complete');
    expect(r.screen.jpeg.equals(bytes)).toBe(true);
    expect(r.screen).toMatchObject({ id: ID, width: 1179, height: 2556, from: 'shortcut' });
    // A retry of a part after it was whole doesn't start it again.
    expect(a.add(ps[1])).toEqual({ complete: false, repeat: true });
  });

  it('refuses a picture too big, or one that isn’t a JPEG', () => {
    const big = Buffer.concat([jpeg(), Buffer.alloc(MAX_SCREEN_BYTES)]);
    const halves = parts(big, 2);
    const a = new ScreenAssembler();
    a.add(halves[0]);
    expect(() => a.add(halves[1])).toThrow(/too big/);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    expect(() => new ScreenAssembler().add(parts(png, 1)[0])).toThrow(/isn't a picture/);
    expect(() => new ScreenAssembler().add({ id: ID })).toThrow(/didn't come through/);
    expect(() => new ScreenAssembler().add({ ...parts(jpeg(), 2)[0], part: 3 })).toThrow();
  });

  it('forgets parts that wait more than five minutes for the rest', () => {
    let now = 0;
    const a = new ScreenAssembler(() => now);
    const ps = parts(jpeg(100), 2);
    a.add(ps[0]);
    now = SCREEN_PARTS_TTL_MS + 1;
    expect(a.add(ps[1]).complete).toBe(false);
    expect(a.add(ps[0]).complete).toBe(true);
  });

  it('is kept in the loop’s ignored .inloop/screens/', () => {
    const dir = tmp();
    const path = saveScreen(dir, { id: ID, jpeg: jpeg() });
    expect(path).toBe(join(dir, '.inloop', 'screens', `${ID}.jpg`));
    expect(readFileSync(path).equals(jpeg())).toBe(true);
    expect(() => screenPath(dir, '../../etc')).toThrow();
  });

  it('is a stage item with an optional box in fractions', () => {
    expect(StageItemSchema.safeParse({ kind: 'screen', id: ID }).success).toBe(true);
    const box = { x: 0.1, y: 0.2, w: 0.5, h: 0.1 };
    expect(StageItemSchema.safeParse({ kind: 'screen', id: ID, box }).success).toBe(true);
    expect(
      StageItemSchema.safeParse({ kind: 'screen', id: ID, box: { ...box, x: 1.5 } }).success,
    ).toBe(false);
  });
});

describe('the host sees the screenshot', () => {
  it('as an image block with the text; without one, the message is a plain string as before', async () => {
    const trace = testTrace('host');
    const inbox = new Inbox(trace);
    inbox.push({ source: 'user', text: 'hello' });
    inbox.push({
      source: 'user',
      text: "Here's my screen.",
      images: [{ id: ID, mediaType: 'image/jpeg', data: 'AAAA' }],
    });
    inbox.close();
    const got = [];
    for await (const m of inbox) got.push(m.message.content);
    expect(got[0]).toBe('hello');
    expect(got[1]).toEqual([
      { type: 'text', text: "Here's my screen." },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
    ]);
    // The trace says which picture, never its bytes.
    const inputs = eventsOf(readTrace(trace.path), 'input');
    expect(inputs[1]).toMatchObject({ image: ID });
    expect(JSON.stringify(inputs)).not.toContain('AAAA');
  });

  it('is told how to point at it', () => {
    const note = screenNote({ id: ID, width: 1179, height: 2556 });
    expect(note).toContain(`"kind":"screen","id":"${ID}"`);
    expect(note).toContain('1179×2556');
  });

  it('can only show a screenshot the person sent', async () => {
    const shown: StageItem[] = [];
    const state: MeetingState = {
      phase: 'opening',
      facts: initialFacts('rev1'),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      screens: new Set([ID]),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    };
    const ctx = {
      state,
      trace: testTrace('host'),
      channel: { show: async (i: StageItem) => void shown.push(i) },
    } as unknown as Parameters<typeof showOnStage>[0];
    expect(await showOnStage(ctx, { kind: 'screen', id: 'made_up_id1' }, 'x')).toBe(NO_SCREEN);
    expect(shown).toEqual([]);
    const box = { x: 0.1, y: 0.1, w: 0.8, h: 0.2 };
    expect(await showOnStage(ctx, { kind: 'screen', id: ID, box }, 'pointing')).toBe('On stage.');
    expect(shown).toEqual([{ kind: 'screen', id: ID, box }]);
  });
});

describe('the meeting takes it', () => {
  it('goes on stage as "Your screen", echoes the line and queues a turn with the picture', async () => {
    const events: UiEvent[] = [];
    const dir = tmp();
    const path = saveScreen(dir, { id: ID, jpeg: jpeg() });
    const images = async (item: StageItem): Promise<Record<string, string>> =>
      item.kind === 'screen'
        ? { screen: `data:image/jpeg;base64,${readFileSync(path).toString('base64')}` }
        : {};
    const ch = new AppChannel((e) => events.push(e), {} as LivePreview, undefined, images, false);
    ch.screen({ id: ID, path, width: 1179, height: 2556, from: 'shortcut' });
    const turn = await ch.nextTurn();
    expect(turn).toMatchObject({
      text: "Here's my screen.",
      screen: { id: ID, path, width: 1179, height: 2556 },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toContainEqual({ type: 'you', text: "Here's my screen.", screen: ID });
    const stage = events.find((e) => e.type === 'stage');
    expect(stage).toMatchObject({
      type: 'stage',
      item: { kind: 'screen', id: ID, caption: 'Your screen' },
      images: { screen: expect.stringMatching(/^data:image\/jpeg;base64,/) },
    });
    // A note said with it is the line.
    ch.screen({ id: 'scr_test_0002', path, note: 'Why is this broken?', from: 'share' });
    expect((await ch.nextTurn())?.text).toBe('Why is this broken?');
  });

  it('a screenshot never answers an open choice', async () => {
    const ch = new AppChannel(() => undefined, {} as LivePreview, undefined, undefined, false);
    const choosing = ch.choose('A or B?', [
      { id: 'A', label: 'A' },
      { id: 'B', label: 'B' },
    ]);
    const dir = tmp();
    const path = saveScreen(dir, { id: ID, jpeg: jpeg() });
    ch.screen({ id: ID, path, from: 'meeting' });
    expect((await ch.nextTurn())?.screen?.id).toBe(ID);
    ch.leave();
    expect((await choosing).ok).toBe(false);
  });

  it('is refused by the hub with no meeting running', async () => {
    const calls: string[] = [];
    const svc: PhoneService = {
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async () => {
        throw new Error('unused');
      },
      async call(method: string) {
        calls.push(method);
        return null;
      },
    } as unknown as PhoneService;
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    const env = envelope(
      'phone',
      { kind: 'call', method: 'meeting:screen', args: parts(jpeg(), 1) } as PhoneEnvelope['body'],
      Date.now(),
    );
    const r = await hub.handle(env);
    if (r.body.kind !== 'result') throw new Error('not a result');
    expect(r.body.ok).toBe(false);
    expect(calls).toEqual([]);
    const hello = hub.hello().body;
    expect(hello.kind === 'hello' && hello.capabilities).toContain('screen');
  });
});
