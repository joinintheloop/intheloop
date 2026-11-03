import { describe, expect, it } from 'vitest';
import {
  AWAIT_MAX_MS,
  FLOOR_START,
  type FloorEvent,
  type FloorTrack,
  floorNextCheck,
  floorOf,
  floorStep,
  meterLevel,
  shownPresence,
  showsThinking,
  THINKING_LINE_MS,
} from '../src/app/shared/meeting-floor.js';

/** Plays events at the given times (ms) from a meeting already under way. */
function play(events: [number, FloorEvent][], from: FloorTrack = { ...FLOOR_START }): FloorTrack {
  return events.reduce((t, [at, e]) => floorStep(t, e, at), from);
}
const voice = (t: FloorTrack, now: number, hearing = false) =>
  floorOf(t, { hearing, voiceOn: true, now });

// A meeting where Claude has spoken and the floor is open.
const open = play([
  [0, { type: 'presence', presence: 'speaking' }],
  [500, { type: 'spoken' }],
  [3000, { type: 'presence', presence: 'listening' }],
]);

describe('the floor through a spoken turn', () => {
  it('goes listening → hearing → thinking → speaking, on real signals', () => {
    expect(voice(open, 3100)).toBe('listening');
    expect(voice(open, 3200, true)).toBe('hearing');
    // Your speech ended and went to be understood: Claude is thinking from that moment.
    let t = floorStep(open, { type: 'utterance', state: 'sent' }, 5000);
    expect(voice(t, 5001)).toBe('thinking');
    // The turn reaches the service (a few seconds of transcription later).
    t = floorStep(t, { type: 'you' }, 8000);
    t = floorStep(t, { type: 'presence', presence: 'thinking' }, 8001);
    expect(voice(t, 9000)).toBe('thinking');
    // The service says "speaking" while the first sentence is still being made: no sound yet.
    t = floorStep(t, { type: 'presence', presence: 'speaking' }, 12000);
    expect(voice(t, 12100)).toBe('thinking');
    // The first sound.
    t = floorStep(t, { type: 'spoken' }, 13000);
    expect(voice(t, 13001)).toBe('speaking');
    // Between sentences it stays speaking.
    t = floorStep(t, { type: 'presence', presence: 'speaking' }, 15000);
    expect(voice(t, 15001)).toBe('speaking');
    t = floorStep(t, { type: 'presence', presence: 'listening' }, 17000);
    expect(voice(t, 17001)).toBe('listening');
  });

  it('times the thinking from when your turn left you, not when the service heard it', () => {
    let t = floorStep(open, { type: 'utterance', state: 'sent' }, 5000);
    expect(showsThinking(t, voice(t, 5000), 5000 + THINKING_LINE_MS - 1)).toBe(false);
    expect(showsThinking(t, voice(t, 5600), 5000 + THINKING_LINE_MS)).toBe(true);
    t = floorStep(t, { type: 'you' }, 8000);
    t = floorStep(t, { type: 'presence', presence: 'thinking' }, 8001);
    expect(t.thinkingSince).toBe(5000);
    t = floorStep(t, { type: 'spoken' }, 9000);
    expect(showsThinking(t, voice(t, 9001), 9001)).toBe(false);
  });

  it('a short pause has no "Thinking…" line', () => {
    const t = floorStep(open, { type: 'presence', presence: 'thinking' }, 4000);
    expect(showsThinking(t, voice(t, 4300), 4300)).toBe(false);
    expect(floorNextCheck(t, voice(t, 4300), 4300)).toBe(4000 + THINKING_LINE_MS);
  });

  it('says nothing about thinking before anything was said (the meeting is getting ready)', () => {
    const t = floorStep({ ...FLOOR_START }, { type: 'presence', presence: 'thinking' }, 0);
    expect(voice(t, 5000)).toBe('thinking');
    expect(showsThinking(t, 'thinking', 5000)).toBe(false);
  });

  it('a mid-reply pause (more work before the next words) is thinking again', () => {
    let t = floorStep(open, { type: 'presence', presence: 'speaking' }, 4000);
    t = floorStep(t, { type: 'spoken' }, 4500);
    t = floorStep(t, { type: 'presence', presence: 'thinking' }, 6000);
    expect(voice(t, 6001)).toBe('thinking');
    t = floorStep(t, { type: 'presence', presence: 'speaking' }, 9000);
    expect(voice(t, 9001)).toBe('thinking');
    t = floorStep(t, { type: 'spoken' }, 9500);
    expect(voice(t, 9501)).toBe('speaking');
  });

  it('speech that came to nothing gives the floor back', () => {
    let t = floorStep(open, { type: 'utterance', state: 'sent' }, 5000);
    t = floorStep(t, { type: 'utterance', state: 'dropped' }, 6000);
    expect(voice(t, 6001)).toBe('listening');
  });

  it('a turn that never arrives stops showing as thinking after a while', () => {
    const t = floorStep(open, { type: 'utterance', state: 'sent' }, 5000);
    expect(voice(t, 5000 + AWAIT_MAX_MS - 1)).toBe('thinking');
    expect(voice(t, 5000 + AWAIT_MAX_MS)).toBe('listening');
    expect(floorNextCheck(t, 'thinking', 6000)).toBe(5000 + AWAIT_MAX_MS);
  });

  it('an answer to a card that Claude follows with another card ends the wait', () => {
    let t = floorStep(open, { type: 'utterance', state: 'sent' }, 5000);
    t = floorStep(t, { type: 'you' }, 7000);
    expect(voice(t, 7001)).toBe('thinking');
    // The next question opens the floor again.
    t = floorStep(t, { type: 'presence', presence: 'listening' }, 9000);
    expect(voice(t, 9001)).toBe('listening');
  });
});

describe('one speaker at a time', () => {
  const speaking = play([[4000, { type: 'spoken' }]], open);
  const sounding = floorStep(speaking, { type: 'presence', presence: 'speaking' }, 4001);

  it("Claude's echo in the mic is not you", () => {
    expect(voice(sounding, 4100)).toBe('speaking');
    expect(meterLevel('speaking', { level: 0.07, muted: false, micOn: true })).toBe(0);
    expect(meterLevel('thinking', { level: 0.07, muted: false, micOn: true })).toBe(0);
  });

  it('a real interruption gives you the floor, and Claude stops', () => {
    expect(voice(sounding, 4200, true)).toBe('hearing');
    expect(meterLevel('hearing', { level: 0.14, muted: false, micOn: true })).toBe(0.14);
    // The shell said it cut Claude off; your words go off to be understood before the cut
    // reply's end reaches the room.
    let t = floorStep(sounding, { type: 'utterance', state: 'barge-in' }, 4200);
    expect(voice(t, 4300)).toBe('thinking');
    t = floorStep(t, { type: 'utterance', state: 'sent' }, 5500);
    t = floorStep(t, { type: 'presence', presence: 'listening' }, 5600);
    expect(voice(t, 5601)).toBe('thinking');
    t = floorStep(t, { type: 'you' }, 7000);
    t = floorStep(t, { type: 'presence', presence: 'thinking' }, 7001);
    expect(voice(t, 7002)).toBe('thinking');
  });

  it('the meter shows your voice when the floor is open, and nothing when muted', () => {
    expect(meterLevel('listening', { level: 0.05, muted: false, micOn: true })).toBe(0.05);
    expect(meterLevel('hearing', { level: 0.05, muted: true, micOn: true })).toBe(0);
    expect(meterLevel('hearing', { level: 0.05, muted: false, micOn: false })).toBe(0);
  });

  it('with the voice off, "speaking" is the reply being written out', () => {
    const t = floorStep(open, { type: 'presence', presence: 'speaking' }, 4000);
    expect(floorOf(t, { hearing: false, voiceOn: false, now: 4001 })).toBe('speaking');
  });

  it('shows Claude listening while you talk', () => {
    expect(shownPresence('hearing')).toBe('listening');
    expect(shownPresence('thinking')).toBe('thinking');
    expect(shownPresence('speaking')).toBe('speaking');
  });
});
