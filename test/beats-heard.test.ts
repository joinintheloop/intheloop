import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import {
  BeatLedger,
  type BeatsHeard,
  beatSentences,
  beatsHeardEvent,
  HostLinesBehindBeats,
  heardLine,
} from '../src/core/meeting/beats-heard.js';
import type { Channel } from '../src/core/meeting/channels.js';
import { turnNote } from '../src/core/meeting/navigate.js';
import { withTranscript } from '../src/core/meeting/session.js';
import type { StageItem } from '../src/core/meeting/stage.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { AppChannel } from '../src/service/app-channel.js';

/** What the person actually heard of the orb's prepared words (#38): heard, cut, or unsaid. */
describe('the beats ledger', () => {
  const items = [
    { beat: 'a', text: 'One.' },
    { beat: 'a', text: 'Two.' },
    { beat: 'b', text: 'Three.' },
  ];

  it('counts a sentence as heard only when its playback finished', () => {
    const l = new BeatLedger('seg', items);
    l.start(0);
    l.end(0, true);
    l.start(1);
    expect(l.outcome()).toMatchObject({ heard: 'One.', complete: false, cutAt: 'a' });
    l.end(1, false);
    const o = l.settle();
    expect(o).toMatchObject({
      heard: 'One.',
      unheard: 'Two. Three.',
      complete: false,
      cutAt: 'a',
      beats: [],
    });
    expect(l.sentences.map((s) => s.fate)).toEqual(['heard', 'cut', 'unsaid']);
    expect(heardLine(o)).toBe('One. [cut off]');
  });

  it('is complete when every sentence played to the end, and names the beats heard', () => {
    const l = new BeatLedger('seg', items, 'L4');
    items.forEach((_, i) => {
      l.start(i);
      l.end(i, true);
    });
    const o = l.settle();
    expect(o).toMatchObject({ complete: true, beats: ['a', 'b'], afterLine: 'L4' });
    expect(o.cutAt).toBeUndefined();
    expect(heardLine(o)).toBe('One. Two. Three.');
  });

  it('writes no line when nothing started, and a cut mark when the first sentence was cut', () => {
    expect(heardLine(new BeatLedger('seg', items).settle())).toBe('');
    const l = new BeatLedger('seg', items);
    l.start(0);
    expect(heardLine(l.settle())).toBe('[cut off]');
  });
});

describe('the app channel reports what was heard', () => {
  const preview = {
    start: async () => 'http://x',
    url: (p = 'index.html') => `http://x/${p}`,
  } as unknown as LivePreview;
  const beats = [
    { id: 'name', say: 'The name is bigger. You asked for it.', at: 'name' },
    { id: 'order', say: 'One button now.', at: 'order' },
  ];
  const plan = [
    { id: 'opening', title: 'Opening', stage: { kind: 'site' } as StageItem },
    { id: 'page', title: 'The page', stage: { kind: 'site' } as StageItem, beats },
  ];
  /** Each sentence plays for 30ms unless it's stopped. */
  const slow = (log: string[]) => ({
    speak: async (t: string, signal?: AbortSignal, o?: { onStart?: () => void }) => {
      o?.onStart?.();
      log.push(t);
      await new Promise<void>((r) => {
        const timer = setTimeout(r, 30);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          r();
        });
      });
    },
  });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('reports a run heard to the end as complete, to the caller and the listeners', async () => {
    const ch = new AppChannel(() => undefined, preview, slow([]), undefined, true, 'orb');
    const told: BeatsHeard[] = [];
    ch.onBeatsHeard((o) => told.push(o));
    const o = await ch.sayBeats('page', beats);
    expect(o).toMatchObject({ segment: 'page', complete: true, beats: ['name', 'order'] });
    expect(o.heard).toBe('The name is bigger. You asked for it. One button now.');
    expect(told).toEqual([o]);
  });

  it('a Stop mid-beat: only finished sentences are heard, and the host hears what was not', async () => {
    const said: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slow(said), undefined, true, 'orb');
    ch.hostResponse();
    const run = ch.sayBeats('page', beats);
    // Into the second sentence: the first played to the end.
    await wait(45);
    ch.stopSpeaking();
    const o = await run;
    expect(said).toEqual(['The name is bigger.', 'You asked for it.']);
    expect(o).toMatchObject({
      heard: 'The name is bigger.',
      unheard: 'You asked for it. One button now.',
      complete: false,
      cutAt: 'name',
    });
    // The person's next words carry the cut, with the prepared words they missed.
    ch.userTurn('wait, what about the photo?');
    const turn = await ch.nextTurn();
    expect(turn?.cutOff).toEqual({
      heard: 'You asked for it.',
      unheard: 'You asked for it. One button now.',
    });
    expect(turnNote(turn!)).toMatch(/they didn't hear: "You asked for it\. One button now\."/);
  });

  it('a Next mid-beat cuts the old run and ties the new one to the move’s line', async () => {
    const ch = new AppChannel(() => undefined, preview, slow([]), undefined, true, 'orb');
    ch.setPlan(plan);
    const told: BeatsHeard[] = [];
    ch.onBeatsHeard((o) => told.push(o));
    const first = ch.sayBeats('page', beats);
    await wait(10);
    ch.go({ how: 'back', to: 'opening' });
    expect(await first).toMatchObject({ heard: '', complete: false, cutAt: 'name' });
    ch.go({ how: 'next', to: 'page' });
    const turn = await ch.nextTurn();
    // The second move collapsed into the first turn, and its beats follow that turn's line.
    await wait(150);
    expect(told.at(-1)).toMatchObject({ complete: true, afterLine: turn?.lineId });
    expect(turnNote(turn!)).toMatch(/is also saying the section's prepared words/);
  });

  it('with the voice off the words are read, so all of them count', async () => {
    const ch = new AppChannel(() => undefined, preview, slow([]), undefined, false, 'orb');
    const o = await ch.sayBeats('page', beats);
    expect(o).toMatchObject({ complete: true, read: true });
    expect(heardLine(o)).toBe(o.heard);
  });

  it('a section the host showed after a Stop is reported as unsaid', async () => {
    const ch = new AppChannel(() => undefined, preview, slow([]), undefined, true, 'orb');
    ch.hostResponse();
    ch.stopSpeaking();
    const o = await ch.sayBeats('page', beats);
    expect(o).toMatchObject({ heard: '', complete: false });
    expect(heardLine(o)).toBe('');
  });

  it('the transcript wrapper leaves beats to what was heard, never what was queued', async () => {
    const lines: string[] = [];
    const ch = new AppChannel(() => undefined, preview, slow([]), undefined, true, 'orb');
    const wrapped = withTranscript(ch as unknown as Channel, (t) => lines.push(t));
    const told: BeatsHeard[] = [];
    wrapped.onBeatsHeard?.((o) => told.push(o));
    await wrapped.sayBeats?.('page', beats);
    expect(lines).toEqual([]);
    expect(told).toHaveLength(1);
  });
});

describe('the host’s lines keep the order the person heard', () => {
  it('waits behind prepared words still playing, then goes in after them', () => {
    const out: string[] = [];
    const lines = new HostLinesBehindBeats((t) => out.push(t));
    lines.line('Welcome back.');
    lines.start();
    lines.line('Does that work?');
    expect(out).toEqual(['Welcome back.']);
    // The prepared words are written when they're over, then the held question.
    out.push('Look at the name. It is bigger.');
    lines.end();
    expect(out).toEqual(['Welcome back.', 'Look at the name. It is bigger.', 'Does that work?']);
    // An extra end never releases lines held for a run still playing.
    lines.end();
    lines.start();
    lines.line('Next one.');
    lines.end();
    lines.end();
    expect(out.at(-1)).toBe('Next one.');
    // A run that never reports back: the meeting's end still writes what was held.
    lines.start();
    lines.line('Last words.');
    lines.flush();
    expect(out.at(-1)).toBe('Last words.');
  });
});

describe('the trace’s record of a run of beats (ADR-043)', () => {
  const seg = {
    stage: { kind: 'site', page: 'deck.slides.md#2' } as StageItem,
    beats: [
      { id: 'doors', say: 'Doors open at seven.', at: 'doors' },
      { id: 'gone', say: 'And the old sign.', at: 'sign' },
      { id: 'close', say: 'That is the morning.' },
    ],
  };

  it('records each planned beat: heard or not, its anchor, and whether that was on its slide', () => {
    const l = new BeatLedger(
      'deck-2',
      beatSentences(seg.beats, (t) => [t]),
    );
    l.start(0, 1200);
    l.end(0, true);
    l.start(1, 900);
    const o = l.settle();
    const e = beatsHeardEvent(o, seg, { 'deck.slides.md#2': ['doors'] }, true);
    expect(e).toEqual({
      segment: 'deck-2',
      page: 'deck.slides.md#2',
      beats: [
        { id: 'doors', at: 'doors', heard: true, found: true },
        { id: 'gone', at: 'sign', heard: false, found: false },
        { id: 'close', heard: false },
      ],
      sentences: 3,
      heard_sentences: 1,
      words_heard: 4,
      complete: false,
      cut_at: 'gone',
      ms: 1200,
      simulated: true,
    });
  });

  it('a segment not in the plan records the beats that were heard', () => {
    const l = new BeatLedger('x', [{ beat: 'a', text: 'One.' }]);
    l.start(0);
    l.end(0, true);
    expect(beatsHeardEvent(l.settle(), undefined, {})).toMatchObject({
      segment: 'x',
      beats: [{ id: 'a', heard: true }],
      complete: true,
    });
  });
});
