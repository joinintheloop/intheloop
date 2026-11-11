import { describe, expect, it } from 'vitest';
import {
  BRIDGE_ACKS,
  BRIDGE_HEARD,
  BRIDGE_SHORT,
  BRIDGE_STILL,
  Bridge,
  claimsNothing,
  isSayable,
  PhrasePicker,
} from '../src/core/meeting/bridge.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { AppChannel } from '../src/service/app-channel.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Timers that fire only when the test moves the clock. */
function clock() {
  let now = 0;
  const due: { at: number; fn: () => void; id: number }[] = [];
  let n = 0;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = ++n;
      due.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      const i = due.findIndex((d) => d.id === id);
      if (i >= 0) due.splice(i, 1);
    },
    advance(ms: number) {
      now += ms;
      for (const d of [...due].sort((a, b) => a.at - b.at))
        if (d.at <= now) {
          due.splice(due.indexOf(d), 1);
          d.fn();
        }
    },
  };
}

describe('the bridge says nothing about the work (ADR-078)', () => {
  it('uses only words a speech voice can say: no "mm", "hmm" or "uh-huh"', () => {
    for (const p of [...BRIDGE_ACKS, ...BRIDGE_SHORT, ...BRIDGE_HEARD, ...BRIDGE_STILL])
      expect(isSayable(p), p).toBe(true);
    for (const p of ['Mm.', 'Mm-hm.', 'Hmm.', 'Hmm, let me see.', 'Uh-huh.', 'Um, one sec.'])
      expect(isSayable(p), p).toBe(false);
  });

  it('every phrase only acknowledges: no answer, agreement, decision, number or question', () => {
    for (const p of [...BRIDGE_ACKS, ...BRIDGE_SHORT, ...BRIDGE_STILL])
      expect(claimsNothing(p), p).toBe(true);
  });

  it('catches the lines that would pre-empt Claude', () => {
    for (const bad of [
      "Yes, I've finished that.",
      'Sure, I can do that.',
      'No problem.',
      'Done.',
      'Great question!',
      'It has 3 pages.',
      'Want me to go on?',
      'Right.',
      'Got it.',
    ])
      expect(claimsNothing(bad), bad).toBe(false);
  });

  it('never says the same phrase twice running, and rarely within a few turns', () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const picker = new PhrasePicker(random, 4);
    const picks = Array.from({ length: 40 }, () => picker.pick(BRIDGE_ACKS));
    for (let i = 1; i < picks.length; i++) {
      const window = picks.slice(Math.max(0, i - 4), i);
      expect(window).not.toContain(picks[i]);
    }
  });
});

describe('when the bridge speaks', () => {
  it('acknowledges soon after the turn, and once more only if Claude is slow', () => {
    const c = clock();
    const said: [string, string][] = [];
    const b = new Bridge((t, k) => said.push([k, t]), c);
    b.turn('Can you walk me through the menu page?');
    c.advance(100);
    expect(said).toEqual([]);
    c.advance(100);
    expect(said.map(([k]) => k)).toEqual(['ack']);
    expect(BRIDGE_ACKS).toContain(said[0]![1]);
    c.advance(5000);
    expect(said.map(([k]) => k)).toEqual(['ack', 'still']);
    c.advance(10_000);
    expect(said).toHaveLength(2);
  });

  it('a short turn gets a short acknowledgement', () => {
    const c = clock();
    const said: string[] = [];
    const b = new Bridge((t) => said.push(t), c);
    b.turn('yes');
    c.advance(200);
    expect(BRIDGE_SHORT).toContain(said[0]);
  });

  it('answers a kickoff answer with a short sound, not "let me look" (ADR-105)', () => {
    const c = clock();
    const said: string[] = [];
    const b = new Bridge((t) => said.push(t), c);
    b.turn('It is a website for my bakery, opening on Main Street in March.', {
      answering: true,
    });
    c.advance(200);
    expect(BRIDGE_HEARD).toContain(said[0]);
  });

  it('says nothing once Claude has started, or after a stop', () => {
    const c = clock();
    const said: string[] = [];
    const b = new Bridge((t) => said.push(t), c);
    b.turn('What changed?');
    b.hostStarted();
    c.advance(10_000);
    expect(said).toEqual([]);
    b.turn('And the hours?');
    c.advance(200);
    b.cancel();
    c.advance(10_000);
    expect(said).toHaveLength(1);
  });

  it('makes the next phrases’ sound ahead, so they play at once', () => {
    const prepared: string[] = [];
    const c = clock();
    const b = new Bridge(() => undefined, { ...c, prepare: (t) => prepared.push(t) });
    // One of each kind: an acknowledgement, a short one, one for an answer, and "still".
    expect(prepared).toHaveLength(4);
    b.turn('Can you tell me what changed since last time?');
    c.advance(200);
    expect(prepared).toHaveLength(5);
  });
});

describe('the bridge in the Mac meeting (AppChannel)', () => {
  const preview = {} as LivePreview;
  /** A voice that takes `makeMs` to make each line's sound, then plays it for `ms`. */
  const tts = (order: string[], ms = 20, makeMs = 0) => ({
    speak: async (
      t: string,
      signal?: AbortSignal,
      opts?: { onStart?: (info?: { ms?: number }) => void },
    ) => {
      if (makeMs) await sleep(makeMs);
      if (signal?.aborted) return;
      opts?.onStart?.();
      order.push(`start ${t}`);
      await new Promise<void>((r) => {
        const timer = setTimeout(r, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          r();
        });
      });
      order.push(`end ${t}`);
    },
    prepare: () => undefined,
  });

  it('on the phone: sends the line for the phone to say, and makes nothing at the start', async () => {
    // ADR-088: the owner's first turn on the phone was 16.7 s of silence. The bridge's phrases
    // aren't made on the Mac before the first turn (they'd queue ahead of Claude's opening).
    const order: string[] = [];
    const prepared: string[] = [];
    const sent: { type: string; text?: string; ahead?: boolean }[] = [];
    const voice = { ...tts(order), prepare: (t: string) => void prepared.push(t) };
    const ch = new AppChannel(
      (e) => void sent.push(e as never),
      preview,
      voice,
      undefined,
      false,
      'classic',
      true,
    );
    ch.setBridge(true);
    expect(sent.filter((e) => e.type === 'bridge')).toEqual([]);
    ch.userTurn('Can you tell me what changed since last time?');
    await ch.nextTurn();
    await sleep(250);
    const lines = sent.filter((e) => e.type === 'bridge' && !e.ahead);
    expect(lines).toHaveLength(1);
    expect(BRIDGE_ACKS).toContain(lines[0]!.text);
    // Nothing said or made by the Mac's own voice.
    expect(order).toEqual([]);
    expect(prepared).toEqual([]);
  });

  it('is off unless turned on', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order), undefined, true);
    ch.userTurn('Can you tell me what changed since last time?');
    await sleep(250);
    expect(order).toEqual([]);
  });

  it('says its line first, and Claude’s first sentence waits for it instead of talking over it', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order, 60), undefined, true);
    ch.setBridge(true);
    ch.userTurn('Can you tell me what changed since last time?');
    await ch.nextTurn();
    await sleep(170);
    ch.sayAhead('Three things changed.');
    await sleep(200);
    const ack = order[0]?.replace('start ', '');
    expect(BRIDGE_ACKS).toContain(ack);
    expect(order).toEqual([
      `start ${ack}`,
      `end ${ack}`,
      'start Three things changed.',
      'end Three things changed.',
    ]);
  });

  it('drops a line whose sound is late rather than say it over Claude', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order, 20, 600), undefined, true);
    ch.setBridge(true);
    ch.userTurn('Can you tell me what changed since last time?');
    await ch.nextTurn();
    await sleep(250);
    // Claude starts while the bridge line's sound is still being made: it's dropped.
    await ch.say('Three things changed.');
    expect(order).toEqual(['start Three things changed.', 'end Three things changed.']);
  });

  it('stays quiet when Claude starts first', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order), undefined, true);
    ch.setBridge(true);
    ch.userTurn('Can you tell me what changed since last time?');
    await ch.nextTurn();
    ch.sayAhead('Three things changed.');
    await sleep(250);
    expect(order).toEqual(['start Three things changed.', 'end Three things changed.']);
  });

  it('a barge-in over the bridge stops only the bridge: Claude’s reply is still said', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order, 200), undefined, true);
    ch.setBridge(true);
    ch.userTurn('Can you tell me what changed since last time?');
    await ch.nextTurn();
    await sleep(180);
    expect(order).toHaveLength(1);
    ch.stopSpeaking();
    ch.hostResponse();
    await ch.say('Three things changed.');
    expect(order.at(-1)).toBe('end Three things changed.');
  });

  it('isn’t said for a move the person made: the section’s own words are', async () => {
    const order: string[] = [];
    const ch = new AppChannel(() => undefined, preview, tts(order), undefined, true);
    ch.setBridge(true);
    ch.setPlan([
      {
        id: 'opening',
        title: 'Opening',
        stage: { kind: 'agenda', items: ['A'] },
      },
      { id: 'hours', title: 'Hours', stage: { kind: 'agenda', items: ['B'] } },
    ] as never);
    ch.go({ how: 'next', to: 'hours' });
    await sleep(250);
    expect(order.filter((o) => BRIDGE_ACKS.some((a) => o.endsWith(a)))).toEqual([]);
  });
});
