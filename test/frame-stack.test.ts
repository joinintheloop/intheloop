import { describe, expect, it } from 'vitest';
import {
  FRAMES_EMPTY,
  frameInstance,
  framePage,
  frameStack,
  topFrame,
} from '../src/app/shared/frame-stack.js';

const run = (...events: Parameters<typeof frameStack>[1][]) =>
  events.reduce(frameStack, FRAMES_EMPTY);

describe('the stage holds the old page until the new one has painted', () => {
  it('opens the first page hidden, and shows it once it paints', () => {
    const s = run({ type: 'open', key: 'a', url: 'u/a' });
    expect(s.frames).toEqual([{ key: 'a', url: 'u/a', shown: false }]);
    expect(
      run({ type: 'open', key: 'a', url: 'u/a' }, { type: 'painted', key: 'a' }).frames,
    ).toEqual([{ key: 'a', url: 'u/a', shown: true }]);
  });

  it('keeps the page on screen under the new one until the new one has faded in', () => {
    const a = [
      { type: 'open', key: 'a', url: 'u/a' },
      { type: 'painted', key: 'a' },
      { type: 'settled', key: 'a' },
    ] as const;
    const opening = run(...a, { type: 'open', key: 'b', url: 'u/b' });
    expect(opening.frames.map((f) => [f.key, f.shown])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(topFrame(opening)?.key).toBe('b');
    const painted = frameStack(opening, { type: 'painted', key: 'b' });
    expect(painted.frames.map((f) => f.key)).toEqual(['a', 'b']);
    expect(frameStack(painted, { type: 'settled', key: 'b' }).frames.map((f) => f.key)).toEqual([
      'b',
    ]);
  });

  it('drops a page that never got to show when another is asked for, keeping what is on screen', () => {
    const s = run(
      { type: 'open', key: 'a', url: 'u/a' },
      { type: 'painted', key: 'a' },
      { type: 'open', key: 'b', url: 'u/b' },
      { type: 'open', key: 'c', url: 'u/c' },
    );
    expect(s.frames.map((f) => f.key)).toEqual(['a', 'c']);
    // A late paint from the dropped one changes nothing.
    expect(frameStack(s, { type: 'painted', key: 'b' })).toBe(s);
  });

  it('a reload is a new frame over the same page', () => {
    const s = run(
      { type: 'open', key: 'u/a#0', url: 'u/a' },
      { type: 'painted', key: 'u/a#0' },
      { type: 'open', key: 'u/a#1', url: 'u/a' },
    );
    expect(s.frames.map((f) => [f.key, f.shown])).toEqual([
      ['u/a#0', true],
      ['u/a#1', false],
    ]);
  });

  it('only settles a frame that has shown, and never reorders', () => {
    const s = run(
      { type: 'open', key: 'a', url: 'u/a' },
      { type: 'painted', key: 'a' },
      { type: 'open', key: 'b', url: 'u/b' },
    );
    expect(frameStack(s, { type: 'settled', key: 'b' })).toBe(s);
    expect(frameStack(s, { type: 'settled', key: 'a' })).toBe(s);
  });

  it('a page shown again is a new frame that paints for itself (A, B, A)', () => {
    const [a1, b, a2] = [
      frameInstance('u/a#0', 1),
      frameInstance('u/b#0', 2),
      frameInstance('u/a#0', 3),
    ];
    expect(framePage(a2)).toBe('u/a#0');
    let s = run(
      { type: 'open', key: a1, url: 'u/a' },
      { type: 'painted', key: a1 },
      { type: 'settled', key: a1 },
      { type: 'open', key: b, url: 'u/b' },
      { type: 'painted', key: b },
      { type: 'settled', key: b },
      { type: 'open', key: a2, url: 'u/a' },
    );
    expect(s.frames.map((f) => [f.key, f.shown])).toEqual([
      [b, true],
      [a2, false],
    ]);
    s = frameStack(frameStack(s, { type: 'painted', key: a2 }), { type: 'settled', key: a2 });
    expect(s.frames.map((f) => f.key)).toEqual([a2]);
  });
});
