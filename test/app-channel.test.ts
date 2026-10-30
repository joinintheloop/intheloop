import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { COMMIT_PATHS } from '../src/core/builder/builder-tools.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { commit, discardChanges, hasChanges } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { AppChannel } from '../src/service/app-channel.js';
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
