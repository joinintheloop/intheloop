import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { backLabel, navKey, nextLabel, step, stillOpen } from '../src/app/shared/nav.js';
import { goText, turnNote } from '../src/core/meeting/navigate.js';
import type { StageItem } from '../src/core/meeting/stage.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { AppChannel } from '../src/service/app-channel.js';

const segments = [
  { id: 'opening', title: 'Three changes', kind: 'changes' },
  { id: 'change-a', title: 'Bigger bakery name', kind: 'before_after' },
  { id: 'logo', title: 'Your logo', kind: 'decision' },
  { id: 'close', title: 'Next steps', kind: 'text' },
];
const plan = segments.map((s) => ({
  id: s.id,
  title: s.title,
  stage: (s.kind === 'decision'
    ? { kind: 'decision', question: 'Which logo?', options: [] }
    : { kind: 'text', title: s.title, body: '' }) as StageItem,
}));

describe('what next and back do', () => {
  it('moves a section at a time, and says where it goes', () => {
    const at = { segments, current: 'change-a', slide: null };
    expect(step('next', at)).toEqual({ kind: 'segment', id: 'logo', title: 'Your logo' });
    expect(nextLabel(step('next', at))).toBe('Next: Your logo');
    expect(backLabel(step('back', at))).toBe('Back: Three changes');
    expect(step('next', { ...at, current: 'close' })).toBeNull();
    expect(nextLabel(null)).toBe('End of agenda');
    expect(step('back', { ...at, current: 'opening' })).toBeNull();
  });

  it('starts at the first section before any is on stage', () => {
    expect(step('next', { segments, current: '', slide: null })).toMatchObject({ id: 'opening' });
    expect(step('back', { segments, current: '', slide: null })).toBeNull();
  });

  it('steps through a deck, then falls through to the next section at its end', () => {
    const at = { segments, current: 'change-a', slide: { n: 2, total: 3 } };
    expect(step('next', at)).toEqual({ kind: 'slide', go: 'next' });
    expect(nextLabel(step('next', at))).toBe('Next slide');
    expect(step('next', { ...at, slide: { n: 3, total: 3 } })).toMatchObject({ id: 'logo' });
    expect(step('back', { ...at, slide: { n: 1, total: 3 } })).toMatchObject({ id: 'opening' });
  });

  it('keeps a decision moved past without an answer open', () => {
    expect(stillOpen([], 'logo', segments, new Set())).toEqual(['logo']);
    expect(stillOpen([], 'logo', segments, new Set(['logo']))).toEqual([]);
    expect(stillOpen([], 'change-a', segments, new Set())).toEqual([]);
    expect(stillOpen(['logo'], 'logo', segments, new Set())).toEqual(['logo']);
  });

  it('takes PageUp/PageDown even while typing, arrows only when nothing has focus', () => {
    const k = (key: string, extra = {}) => ({
      key,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...extra,
    });
    expect(navKey(k('PageDown'), true)).toBe('next');
    expect(navKey(k('PageUp'), true)).toBe('back');
    // Plain arrows stay for focus (Fable K2): ← on a focused agenda item doesn't jump a section.
    expect(navKey(k('ArrowRight'), false)).toBeNull();
    expect(navKey(k('ArrowLeft'), false)).toBeNull();
    // ⌘←/⌘→ move the meeting, except in a text field, where they move the caret.
    expect(navKey(k('ArrowRight', { metaKey: true }), false)).toBe('next');
    expect(navKey(k('ArrowLeft', { metaKey: true }), false)).toBe('back');
    expect(navKey(k('ArrowRight', { metaKey: true }), true)).toBeNull();
    expect(navKey(k('ArrowLeft', { metaKey: true, shiftKey: true }), false)).toBeNull();
    expect(navKey(k('PageDown', { metaKey: true }), false)).toBeNull();
    expect(navKey(k('Escape'), false)).toBeNull();
  });
});

describe('what the host is told', () => {
  it('names the skip, the section on stage, and what was cut', () => {
    const note = turnNote({
      go: {
        how: 'next',
        from: { id: 'change-a', title: 'Bigger bakery name' },
        to: { id: 'logo', title: 'Your logo', kind: 'decision' },
        cutOff: true,
        heard: 'The bakery name is now the first thing you see.',
      },
    });
    expect(note).toContain('clicked Next from "Bigger bakery name" to "Your logo"');
    expect(note).toContain('cutting you off');
    expect(note).toContain('already put it on stage');
    expect(note).toContain('ask_decision');
    expect(note).toContain('you were saying: "The bakery name is now the first thing you see."');
  });

  it('keeps skipped decisions in front of the host', () => {
    const note = turnNote({
      go: {
        how: 'jump',
        to: { id: 'close', title: 'Next steps', kind: 'text' },
        open: [{ id: 'logo', title: 'Your logo' }],
        cutOff: false,
      },
    });
    expect(note).toContain('Still open');
    expect(note).toContain('"Your logo" (logo)');
    expect(note).toContain('before next steps');
  });

  it('says when it was stopped, and when the person is reading', () => {
    expect(turnNote({ cutOff: { heard: 'So the' } })).toContain('stopped you mid-reply');
    expect(turnNote({ reading: true })).toContain('Write for reading');
    expect(turnNote({ reading: false })).toContain('write for the ear');
    expect(turnNote({})).toBe('');
  });

  it('puts the click in the transcript in words', () => {
    expect(
      goText({ how: 'next', to: { id: 'x', title: 'Pricing', kind: 'text' }, cutOff: false }),
    ).toBe('(clicked Next: Pricing)');
    expect(goText({ how: 'slide', slide: { n: 3, total: 4 }, cutOff: false })).toBe(
      '(moved the deck to slide 3)',
    );
  });
});

describe('the app channel moving on', () => {
  const preview = {} as LivePreview;
  const slowTts = () => {
    const spoken: string[] = [];
    const tts = {
      speak: (t: string, signal?: AbortSignal, opts?: { onStart?: () => void }) =>
        new Promise<void>((resolve) => {
          spoken.push(t);
          opts?.onStart?.();
          const timer = setTimeout(resolve, 200);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        }),
    };
    return { spoken, tts };
  };

  it('cuts speech, puts the section up now, and tells the host with one turn', async () => {
    const events: UiEvent[] = [];
    const { spoken, tts } = slowTts();
    const ch = new AppChannel((e) => events.push(e), preview, tts);
    ch.setPlan(plan);
    await ch.show(plan[1]!.stage, 'change-a');
    void ch.say('First sentence. Second sentence. Third sentence.');
    await new Promise((r) => setTimeout(r, 20));
    expect(spoken).toEqual(['First sentence.']);
    ch.go({ how: 'next', to: 'logo' });
    // Tagged with the meeting position's generation (position.ts).
    expect(events).toContainEqual({
      type: 'stage',
      item: plan[2]!.stage,
      segment: 'logo',
      gen: 2,
    });
    const turn = await ch.nextTurn();
    // Queued sentences were dropped, not said after the cut.
    expect(spoken).toEqual(['First sentence.']);
    expect(turn?.go).toMatchObject({
      how: 'next',
      from: { id: 'change-a' },
      to: { id: 'logo', kind: 'decision' },
      cutOff: true,
      heard: 'First sentence.',
    });
    expect(turn?.text).toBe('(clicked Next: Your logo)');
  });

  it("drops the cut-off reply's text and stage changes until the host hears the move", async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    ch.setPlan(plan);
    ch.presence('thinking');
    ch.go({ how: 'jump', to: 'close' });
    const before = events.length;
    await ch.say('Now about the name');
    await ch.show({ kind: 'text', title: 'stale', body: '' }, 'change-a');
    expect(events.length).toBe(before);
    const turn = await ch.nextTurn();
    expect(turn?.go?.to?.id).toBe('close');
    await ch.say('Here are the next steps.');
    expect(events.at(-1)).toEqual({ type: 'host', text: 'Here are the next steps.' });
  });

  it('collapses several moves made while the host is busy into one', async () => {
    const ch = new AppChannel(() => undefined, preview, undefined);
    ch.setPlan(plan);
    await ch.show(plan[0]!.stage, 'opening');
    ch.presence('thinking');
    ch.go({ how: 'next', to: 'change-a' });
    ch.go({ how: 'next', to: 'logo' });
    ch.go({ how: 'next', to: 'close', open: ['logo'] });
    const turn = await ch.nextTurn();
    expect(turn?.go).toMatchObject({
      from: { id: 'opening' },
      to: { id: 'close' },
      open: [{ id: 'logo', title: 'Your logo' }],
    });
    expect(turn?.text).toBe('(clicked Next: Next steps)');
  });

  it("doesn't let Next answer an open decision: the host hears it was skipped", async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    ch.setPlan(plan);
    const pick = ch.choose('Which logo?', [
      { id: 'A', label: 'The round one' },
      { id: 'B', label: 'The script one' },
    ]);
    ch.go({ how: 'next', to: 'close' });
    const r = await pick;
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain('still open');
    expect(events.some((e) => e.type === 'answered' && e.text === '')).toBe(true);
    const turn = await ch.nextTurn();
    expect(turn?.go?.skippedAsk).toBe('Which logo?');
  });

  it("skips a question the cut-off reply gets to after the move, so the move isn't stuck", async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    ch.setPlan(plan);
    ch.presence('thinking');
    ch.go({ how: 'next', to: 'close' });
    const r = await ch.confirm('Make the name bigger, then the button.');
    expect(r.ok).toBe(false);
    expect(events.some((e) => e.type === 'ask')).toBe(false);
  });

  it('drops a stage that finished its screenshots after a later move', async () => {
    const events: UiEvent[] = [];
    let release: (v: Record<string, string>) => void = () => undefined;
    const slow = () => new Promise<Record<string, string>>((r) => (release = r));
    const ch = new AppChannel((e) => events.push(e), preview, undefined, slow);
    ch.setPlan([
      ...plan,
      { id: 'shot', title: 'Before and after', stage: { kind: 'before_after', before: 'a' } },
    ]);
    ch.go({ how: 'jump', to: 'shot' });
    ch.go({ how: 'jump', to: 'close' });
    release({ after: 'data:' });
    await new Promise((r) => setTimeout(r, 5));
    const stages = events.filter((e) => e.type === 'stage');
    expect(stages.map((e) => (e as { segment?: string }).segment)).toEqual(['close']);
  });

  it('ignores a jump to a section that is not in the plan', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    ch.setPlan(plan);
    ch.go({ how: 'jump', to: 'nope' });
    expect(events).toEqual([]);
  });

  it('Stop, with the voice off, drops the rest of the reply and tells the host', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    ch.presence('thinking');
    await ch.say('Part one.');
    ch.stopSpeaking();
    expect(events).toContainEqual({ type: 'note', text: 'Stopped' });
    await ch.say('Part two, never shown.');
    expect(events).not.toContainEqual({ type: 'host', text: 'Part two, never shown.' });
    ch.userTurn('Actually, make it green');
    const turn = await ch.nextTurn();
    expect(turn?.cutOff).toEqual({ heard: 'Part one.' });
  });

  it("Stop does nothing when Claude isn't talking or working", () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    ch.presence('listening');
    ch.stopSpeaking();
    expect(events.filter((e) => e.type === 'note')).toEqual([]);
  });

  it('tells the host once when the voice goes off, and again when it comes back', async () => {
    const ch = new AppChannel(() => undefined, preview, undefined, undefined, false);
    ch.userTurn('one');
    expect((await ch.nextTurn())?.reading).toBe(true);
    ch.userTurn('two');
    expect((await ch.nextTurn())?.reading).toBeUndefined();
    ch.setSpeaking(true);
    ch.userTurn('three');
    expect((await ch.nextTurn())?.reading).toBe(false);
  });

  // The owner, Nov 1, in a meeting on his iPhone: "Why did you change your voice?" The host,
  // told the voice was off, answered that it was writing for reading.
  it('never tells the host the voice is off when the phone is saying its replies', async () => {
    const ch = new AppChannel(() => undefined, preview, undefined, undefined, false);
    ch.setVoicedOnPhone(true);
    ch.userTurn('one');
    expect((await ch.nextTurn())?.reading).toBeUndefined();
    ch.userTurn('two');
    expect((await ch.nextTurn())?.reading).toBeUndefined();
  });

  it('turning the voice off mid-reply still shows the rest of it', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, true);
    ch.presence('speaking');
    ch.setSpeaking(false);
    await ch.say('Still shown.');
    expect(events).toContainEqual({ type: 'host', text: 'Still shown.' });
  });
});
