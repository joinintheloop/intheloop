import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { awayText, turnNote } from '../src/core/meeting/navigate.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { AppChannel, AWAY_LIMIT_MS } from '../src/service/app-channel.js';

const preview = {} as LivePreview;

/** Speech that takes a moment and can be stopped, like the real voices. */
const slowTts = (log: string[]) => ({
  discard: () => void log.push('discard'),
  speak: async (t: string, signal?: AbortSignal) => {
    log.push(`say ${t}`);
    await new Promise((r) => setTimeout(r, 10));
    if (signal?.aborted) log.push(`cut ${t}`);
  },
});

describe('leaving the phone app mid-meeting (ADR-083)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops Claude mid-sentence, says nothing more, and holds the stage', async () => {
    const events: UiEvent[] = [];
    const log: string[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, slowTts(log), undefined, true);
    ch.hostResponse();
    ch.sayAhead('The goals card is up.');
    await new Promise((r) => setTimeout(r, 1));
    expect(ch.away(true)).toEqual({ away: true });
    expect(ch.isAway).toBe(true);
    expect(log).toContain('discard');
    expect(events).toContainEqual({ type: 'note', text: 'Paused: they left the app' });
    // The rest of the reply in flight isn't said...
    await ch.say('The goals card is up. What do you want at the end?', {
      rest: 'What do you want at the end?',
    });
    expect(log.filter((l) => l.startsWith('say'))).toEqual(['say The goals card is up.']);
    // ...and it can't move the agenda while they're gone.
    const stages = events.filter((e) => e.type === 'stage').length;
    await ch.show({ kind: 'slide', title: 'The details', bullets: [] }, 'details');
    expect(events.filter((e) => e.type === 'stage').length).toBe(stages);
  });

  it('tells the host with their next turn how long they were away, then carries on', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    ch.away(true, AWAY_LIMIT_MS, 1_000);
    expect(ch.away(false, AWAY_LIMIT_MS, 1_000 + 4 * 60_000)).toEqual({ away: false });
    expect(ch.isAway).toBe(false);
    expect(events).toContainEqual({ type: 'note', text: 'Back' });
    ch.userTurn('Where were we?');
    const turn = await ch.nextTurn();
    expect(turn?.away).toEqual({ seconds: 240 });
    expect(turnNote(turn!)).toMatch(/left the app on their phone mid-meeting, for about 4 minutes/);
    // Only once.
    ch.userTurn('And the look?');
    expect((await ch.nextTurn())?.away).toBeUndefined();
    // The stage moves again.
    await ch.show({ kind: 'slide', title: 'The details', bullets: [] }, 'details');
    expect(events.at(-1)).toMatchObject({ type: 'stage', segment: 'details' });
  });

  it('ends the meeting as Leave does after ten minutes away', async () => {
    vi.useFakeTimers();
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    const waiting = ch.nextTurn();
    ch.away(true);
    vi.advanceTimersByTime(AWAY_LIMIT_MS - 1);
    expect(events).not.toContainEqual({ type: 'note', text: 'Ended: away for ten minutes' });
    vi.advanceTimersByTime(1);
    expect(events).toContainEqual({ type: 'note', text: 'Ended: away for ten minutes' });
    // The host's wait for a turn ends: the meeting wraps up.
    expect(await waiting).toBeNull();
    expect(() => ch.userTurn('hello?')).toThrow(/ended/);
  });

  it('keeps going if they come back in time, and leaving twice is once', () => {
    vi.useFakeTimers();
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined, undefined, false);
    ch.away(true);
    ch.away(true);
    expect(events.filter((e) => e.type === 'note')).toHaveLength(1);
    vi.advanceTimersByTime(AWAY_LIMIT_MS / 2);
    ch.away(false);
    vi.advanceTimersByTime(AWAY_LIMIT_MS);
    expect(events).not.toContainEqual({ type: 'note', text: 'Ended: away for ten minutes' });
    expect(() => ch.userTurn('still here')).not.toThrow();
    // Back without having left is nothing.
    expect(ch.away(false)).toEqual({ away: false });
  });

  it('says the time away in words', () => {
    expect(awayText(20)).toMatch(/for under a minute/);
    expect(awayText(60)).toMatch(/for about 1 minute;/);
    expect(awayText(100)).toMatch(/for about 2 minutes/);
    expect(awayText(9.6 * 60)).toMatch(/for about 10 minutes/);
  });
});
