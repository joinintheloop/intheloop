import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { COMMIT_PATHS } from '../src/core/builder/builder-tools.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { commit, discardChanges, hasChanges } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { AppChannel, NEXT_LINE } from '../src/service/app-channel.js';
import { tmp } from './helpers.js';

const fakeTts = () => {
  const spoken: string[] = [];
  return { spoken, tts: { speak: async (t: string) => void spoken.push(t) } };
};
const preview = {} as LivePreview;

describe('reading instead of listening', () => {
  it('shows but does not speak replies with the voice off, and plays a line on request', async () => {
    const events: UiEvent[] = [];
    const { spoken, tts } = fakeTts();
    const ch = new AppChannel((e) => events.push(e), preview, tts, undefined, false);
    await ch.say('Three things changed.');
    expect(spoken).toEqual([]);
    expect(events).toContainEqual({ type: 'host', text: 'Three things changed.' });
    await ch.playLine('Three things changed.');
    expect(spoken).toEqual(['Three things changed.']);
  });

  it('queues a played line with the host speech, so a later line waits for it', async () => {
    const order: string[] = [];
    const tts = {
      speak: async (t: string) => {
        order.push(`start ${t}`);
        await new Promise((r) => setTimeout(r, 20));
        order.push(`end ${t}`);
      },
    };
    const ch = new AppChannel(() => undefined, preview, tts, undefined, true);
    const played = ch.playLine('one');
    const said = ch.say('two');
    await Promise.all([played, said]);
    expect(order).toEqual(['start one', 'end one', 'start two', 'end two']);
  });

  it('turns the voice on mid-meeting and tells the window', async () => {
    const events: UiEvent[] = [];
    const { spoken, tts } = fakeTts();
    const ch = new AppChannel((e) => events.push(e), preview, tts, undefined, false);
    ch.setSpeaking(true);
    await ch.say('Hello.');
    expect(spoken).toEqual(['Hello.']);
    expect(events).toContainEqual({ type: 'speaking', on: true });
  });

  it('goes next: cuts Claude off and hands the host "next" as the person’s turn (#36)', async () => {
    const events: UiEvent[] = [];
    let aborted = false;
    const tts = {
      speak: (_t: string, signal?: AbortSignal) =>
        new Promise<void>((r) =>
          signal?.addEventListener('abort', () => {
            aborted = true;
            r();
          }),
        ),
    };
    const ch = new AppChannel((e) => events.push(e), preview, tts, undefined, true);
    void ch.say('A long explanation of the header.');
    await new Promise((r) => setTimeout(r, 5));
    expect(ch.next()).toEqual({ ok: true });
    expect(aborted).toBe(true);
    expect(events).toContainEqual({ type: 'you', text: NEXT_LINE });
    expect((await ch.nextTurn())?.text).toBe(NEXT_LINE);
    // An open choice hears "next" as the reply, so the host moves on instead of waiting.
    const choice = ch.choose('Logo?', [
      { id: 'A', label: 'Instagram logo', detail: '' },
      { id: 'B', label: 'Drawn emblem', detail: '' },
    ]);
    ch.next();
    expect(await choice).toMatchObject({ ok: false, error: expect.stringContaining(NEXT_LINE) });
    // ...and every screen closes the skipped choice.
    const asked = events.findLast((e) => e.type === 'ask') as { ask: { id: string } };
    expect(events).toContainEqual({ type: 'answered', id: asked.ask.id, text: 'Skipped' });
  });

  it('takes a card down when it was answered in other words, and a late click never sticks', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    const choice = ch.choose('Logo?', [
      { id: 'A', label: 'Instagram logo', detail: '' },
      { id: 'B', label: 'Drawn emblem', detail: '' },
    ]);
    const asked = events.findLast((e) => e.type === 'ask') as { ask: { id: string } };
    ch.userTurn('hmm, can we talk about the colours first');
    expect(await choice).toMatchObject({ ok: false });
    expect(events).toContainEqual({ type: 'answered', id: asked.ask.id, text: '' });
    // A click that still arrives for it (the card was on screen a moment longer) closes it again
    // instead of being dropped with the buttons locked.
    events.length = 0;
    ch.answer({ id: asked.ask.id, kind: 'choice', optionId: 'A' });
    expect(events).toContainEqual({ type: 'answered', id: asked.ask.id, text: '' });

    const confirm = ch.confirm('Ship the warm palette?');
    const asked2 = events.findLast((e) => e.type === 'ask') as { ask: { id: string } };
    ch.userTurn('what about the footer');
    expect(await confirm).toMatchObject({ ok: false });
    expect(events).toContainEqual({ type: 'answered', id: asked2.ask.id, text: '' });
  });

  it('tags a stage item with the plan segment it came from', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    await ch.show({ kind: 'slide', title: 'Next', bullets: [] }, 'next');
    expect(events.at(-1)).toMatchObject({ type: 'stage', segment: 'next' });
  });
});

describe('captions that follow the voice', () => {
  /** Speech that takes a moment, reports its start like the real voices, and can be stopped. */
  const slowTts = (log: string[]) => ({
    prepare: (t: string) => void log.push(`prepare ${t}`),
    discard: () => void log.push('discard'),
    speak: async (t: string, signal?: AbortSignal, opts?: { onStart?: () => void }) => {
      opts?.onStart?.();
      log.push(`say ${t}`);
      await new Promise((r) => setTimeout(r, 10));
      if (signal?.aborted) log.push(`cut ${t}`);
    },
  });

  it('speaks a reply sentence by sentence, captioning each as its sound starts', async () => {
    const events: UiEvent[] = [];
    const log: string[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    await ch.say('Three things changed. Where should we start?');
    expect(log).toEqual([
      'prepare Three things changed.',
      'prepare Where should we start?',
      'say Three things changed.',
      'say Where should we start?',
    ]);
    expect(events.filter((e) => e.type === 'spoken' || e.type === 'host')).toEqual([
      { type: 'host', text: 'Three things changed. Where should we start?' },
      { type: 'spoken', text: 'Three things changed.' },
      { type: 'spoken', text: 'Where should we start?' },
    ]);
    // Presence stays "speaking" between the sentences and changes once, at the end.
    const presence = events.filter((e) => e.type === 'presence').map((e) => e.presence);
    expect(presence).toEqual(['speaking', 'speaking', 'thinking']);
  });

  it('opens the floor for a card only once Claude has finished saying what came before it', async () => {
    const events: UiEvent[] = [];
    const log: string[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    // The reply's words are queued, then its question comes up while they still play.
    const said = ch.say('Got it. Next is the logo.');
    const asked = ch.choose('Do you have a logo?', [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ]);
    const presence = () => events.filter((e) => e.type === 'presence').map((e) => e.presence);
    expect(events.some((e) => e.type === 'ask')).toBe(true);
    expect(presence()).not.toContain('listening');
    await said;
    expect(presence().at(-1)).toBe('listening');
    ch.leave();
    await asked;
  });

  it('starts speaking while the reply is written, and says only the rest when it is done', async () => {
    const log: string[] = [];
    const ch = new AppChannel(() => undefined, preview, slowTts(log), undefined, true);
    ch.sayAhead('Got it.');
    await new Promise((r) => setTimeout(r, 1));
    expect(log).toContain('say Got it.');
    await ch.say('Got it. I made the name bigger.', { rest: 'I made the name bigger.' });
    expect(log.filter((l) => l.startsWith('say'))).toEqual([
      'say Got it.',
      'say I made the name bigger.',
    ]);
  });

  it('drops the rest of a reply the person interrupted', async () => {
    const log: string[] = [];
    const ch = new AppChannel(() => undefined, preview, slowTts(log), undefined, true);
    ch.sayAhead('First.');
    ch.sayAhead('Second.');
    await new Promise((r) => setTimeout(r, 1));
    ch.stopSpeaking();
    await ch.say('First. Second. Third.', { rest: 'Third.' });
    expect(log.filter((l) => l.startsWith('say'))).toEqual(['say First.']);
    expect(log).toContain('discard');
    // Text after a tool call in the same response stays quiet too (Codex review, PR 15).
    await ch.say('And one more thing.');
    expect(log.filter((l) => l.startsWith('say'))).toEqual(['say First.']);
    // The host's next response is spoken as usual.
    ch.hostResponse();
    await ch.say('Next reply.');
    expect(log.at(-1)).toBe('say Next reply.');
  });

  it('keeps a decision silent when the person stopped that response, but shows it', async () => {
    const log: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    ch.hostResponse();
    ch.stopSpeaking();
    await ch.say('Do you already have a logo?');
    expect(log.filter((l) => l.startsWith('say'))).toEqual([]);
    expect(events).toContainEqual({ type: 'host', text: 'Do you already have a logo?' });
  });

  it('marks a line the person cut off: what was said, and what never was (owner, 2026-11-01)', async () => {
    const log: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    const turns: Promise<unknown>[] = [];
    ch.hostResponse();
    const said = ch.say('Three meals to try. Scrambled eggs teach low heat. Pasta teaches timing.');
    await new Promise((r) => setTimeout(r, 1));
    ch.stopSpeaking();
    await said;
    expect(events).toContainEqual({
      type: 'host-cut',
      text: 'Three meals to try. Scrambled eggs teach low heat. Pasta teaches timing.',
      said: 'Three meals to try.',
      unsaid: 'Scrambled eggs teach low heat. Pasta teaches timing.',
    });
    // The host hears where it was cut, and what wasn't heard.
    ch.userTurn('Wait, which one is quickest?');
    turns.push(ch.nextTurn());
    const turn = (await turns[0]) as { cutOff?: { heard?: string; rest?: string } };
    expect(turn.cutOff).toEqual({
      heard: 'Three meals to try.',
      rest: 'Scrambled eggs teach low heat. Pasta teaches timing.',
    });
  });

  it('marks a reply cut while it was still being written, once it is shown', async () => {
    const log: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    ch.sayAhead('First.');
    ch.sayAhead('Second.');
    await new Promise((r) => setTimeout(r, 1));
    ch.stopSpeaking();
    await ch.say('First. Second. Third.', { rest: 'Third.' });
    expect(events.filter((e) => e.type === 'host' || e.type === 'host-cut')).toEqual([
      { type: 'host', text: 'First. Second. Third.' },
      { type: 'host-cut', text: 'First. Second. Third.', said: 'First.', unsaid: 'Second. Third.' },
    ]);
    // Text after a tool call in the same response: shown, marked as not said at all.
    await ch.say('And one more thing.');
    expect(events.at(-1)).toEqual({
      type: 'host-cut',
      text: 'And one more thing.',
      said: '',
      unsaid: 'And one more thing.',
    });
  });

  it('does not mark a reply that was said to the end', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts([]), undefined, true);
    await ch.say('All of it. Every word.');
    ch.stopSpeaking();
    expect(events.some((e) => e.type === 'host-cut')).toBe(false);
  });

  it('shows and says plain sentences, never markdown', async () => {
    const log: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    await ch.say('Try these:\n\n1. **Scrambled eggs.** Low heat.\n2. **One-pot pasta.** Timing.');
    const host = events.find((e) => e.type === 'host');
    expect(host).toEqual({
      type: 'host',
      text: 'Try these:\n\nScrambled eggs. Low heat.\nOne-pot pasta. Timing.',
    });
    const spoken = events.flatMap((e) => (e.type === 'spoken' ? [e.text] : []));
    expect(spoken.join(' ')).not.toMatch(/\*|\d\./);
    expect(log.filter((l) => l.startsWith('say')).join(' ')).not.toMatch(/\*/);
  });

  it('never tells the host the person is reading when the phone says the replies (ADR-070)', async () => {
    const { tts } = fakeTts();
    // A phone meeting: the Mac's voice is off, the phone speaks.
    const ch = new AppChannel(() => undefined, preview, tts, undefined, false, 'classic', true);
    ch.userTurn('Suggest meals');
    const turn = await ch.nextTurn();
    expect(turn?.reading).toBeUndefined();
    // The Mac's own window with the voice off still does.
    const mac = new AppChannel(() => undefined, preview, tts, undefined, false);
    mac.userTurn('Suggest meals');
    expect((await mac.nextTurn())?.reading).toBe(true);
  });

  it('takes the phone’s word for where it cut Claude off', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      preview,
      undefined,
      undefined,
      false,
      'classic',
      true,
    );
    ch.cutOnPhone({ text: 'One. Two. Three.', said: 'One.', unsaid: 'Two. Three.' });
    expect(events).toContainEqual({
      type: 'host-cut',
      text: 'One. Two. Three.',
      said: 'One.',
      unsaid: 'Two. Three.',
    });
    ch.userTurn('Hang on.');
    expect((await ch.nextTurn())?.cutOff).toEqual({ heard: 'One.', rest: 'Two. Three.' });
  });

  it('stays quiet for the rest of a response stopped before any of it was written', async () => {
    const log: string[] = [];
    const ch = new AppChannel(() => undefined, preview, slowTts(log), undefined, true);
    ch.hostResponse();
    ch.stopSpeaking();
    ch.sayAhead('Late sentence.');
    await ch.say('Late sentence. And more.', { rest: 'And more.' });
    expect(log.filter((l) => l.startsWith('say'))).toEqual([]);
  });
});

describe('pausing a build', () => {
  it('drops a task marked done but never committed, with its half-done site change', async () => {
    const store = await createProject('pause2', tmp());
    store.updatePlan([{ op: 'add_phase', title: 'Build' }], 'setup');
    const id = store.updatePlan([{ op: 'add_task', phase: 'Build', text: 'Bigger name' }], 'setup')
      .added[0]!;
    await commit(store.dir, 'Plan', { 'InLoop-Run': 'run_h' });
    store.setTaskStatus(id, 'done');
    store.write('site/index.html', '<h1>Half</h1>');
    await discardChanges(store.dir, COMMIT_PATHS);
    expect(
      store
        .readPlan()
        .phases.flatMap((p) => p.tasks)
        .find((t) => t.id === id)?.status,
    ).toBe('todo');
  });

  it('drops half-done site changes, keeping what was committed', async () => {
    const store = await createProject('pause1', tmp());
    store.write('site/index.html', '<h1>Committed</h1>');
    await commit(store.dir, 'Done task', { 'InLoop-Run': 'run_b' }, ['site']);
    store.write('site/index.html', '<h1>Half</h1>');
    store.write('site/new.html', '<p>half</p>');
    await discardChanges(store.dir, ['site']);
    expect(await hasChanges(store.dir, ['site'])).toBe(false);
    expect(store.read('site/index.html')).toBe('<h1>Committed</h1>');
  });
});
