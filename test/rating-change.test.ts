import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { recordRating } from '../src/core/meeting/session.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import { PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, type PhoneEnvelope } from '../src/phone/protocol.js';
import { AppChannel } from '../src/service/app-channel.js';
import { tmp } from './helpers.js';

/**
 * The After card's rating can be changed (the owner, 2026-11-01: after the first tap it couldn't
 * be adjusted). A second score for the same meeting replaces the first; it never adds another.
 */
describe('changing a meeting rating', () => {
  const saved = process.env.INLOOP_HOME;
  beforeEach(() => {
    process.env.INLOOP_HOME = tmp();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  const askId = (events: UiEvent[]) => {
    const ask = events.find((e) => e.type === 'ask');
    if (!ask || ask.type !== 'ask') throw new Error('no ask');
    return ask.ask.id;
  };

  it('hands a later score for the same rating ask to onChange, and ignores any other', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      {} as LivePreview,
      { speak: async () => undefined },
      undefined,
      false,
    );
    const changes: { score: number; note: string }[] = [];
    const first = ch.rate((r) => changes.push(r));
    const id = askId(events);
    expect(ch.takesRatingChange({ id, kind: 'rate', score: 2, note: '' })).toBe(false);
    ch.answer({ id, kind: 'rate', score: 2, note: '' });
    expect(await first).toEqual({ score: 2, note: '' });
    expect(changes).toEqual([]);

    expect(ch.takesRatingChange({ id, kind: 'rate', score: 4, note: '' })).toBe(true);
    expect(ch.takesRatingChange({ id: 'ask_other', kind: 'rate', score: 4, note: '' })).toBe(false);
    expect(ch.takesRatingChange({ id, kind: 'confirm', yes: true })).toBe(false);
    expect(ch.takesRatingChange(null)).toBe(false);
    ch.answer({ id, kind: 'rate', score: 4, note: '' });
    ch.answer({ id: 'ask_other', kind: 'rate', score: 1, note: '' });
    expect(changes).toEqual([{ score: 4, note: '' }]);
  });

  it('replaces the meeting record rating and moves the eval candidate with it', async () => {
    const store = await createProject('rated', tmp());
    store.upsertMeeting({
      id: 'mtg_1',
      mode: 'live',
      status: 'held',
      agenda: [],
      rating: { score: 2, note: '' },
    });
    const candidate = join(process.env.INLOOP_HOME!, '.inloop', 'eval-candidates', 'mtg_1.json');

    recordRating(store, 'mtg_1', 'run_1', { score: 1, note: '' });
    expect(store.meetings().filter((m) => m.id === 'mtg_1')).toHaveLength(1);
    expect(store.meetings().find((m) => m.id === 'mtg_1')?.rating).toEqual({ score: 1, note: '' });
    expect(existsSync(candidate)).toBe(true);

    recordRating(store, 'mtg_1', 'run_1', { score: 5, note: '' });
    const after = store.meetings().filter((m) => m.id === 'mtg_1');
    expect(after).toHaveLength(1);
    expect(after[0]?.rating).toEqual({ score: 5, note: '' });
    expect(existsSync(candidate)).toBe(false);

    // A meeting it doesn't know: nothing is made up.
    recordRating(store, 'mtg_unknown', 'run_1', { score: 3, note: '' });
    expect(store.meetings().some((m) => m.id === 'mtg_unknown')).toBe(false);
  });

  it('the phone hub takes a changed rating after the meeting ended, and nothing else', async () => {
    const calls: [string, unknown[]][] = [];
    const svc: PhoneService = {
      inMeeting: false,
      takesRatingChange: (a) => (a as { id?: string; kind?: string }).id === 'ask_1',
      liveMeeting: () => undefined,
      summary: async (name) => ({ name }) as never,
      async call(method, args) {
        calls.push([method, args]);
        return null;
      },
    };
    const hub = new PhoneHub({ service: svc, ledger: new CommandLedger(join(tmp(), 'l.json')) });
    const send = async (method: string, args: unknown[]) => {
      const env = await hub.handle(
        envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body'], Date.now()),
      );
      if (env.body.kind !== 'result') throw new Error('not a result');
      return env.body;
    };
    const changed = await send('meeting:answer', [
      { id: 'ask_1', kind: 'rate', score: 4, note: '' },
    ]);
    expect(changed.ok).toBe(true);
    const stale = await send('meeting:answer', [{ id: 'ask_2', kind: 'rate', score: 4, note: '' }]);
    expect(stale).toMatchObject({
      ok: false,
      error: { message: 'No meeting is running on your Mac.' },
    });
    const say = await send('meeting:say', ['hi']);
    expect(say.ok).toBe(false);
    expect(calls).toEqual([
      ['meeting:answer', [{ id: 'ask_1', kind: 'rate', score: 4, note: '' }]],
    ]);
  });
});
