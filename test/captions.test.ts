import { describe, expect, it } from 'vitest';
import {
  CAPTION_LINES,
  CAPTION_MAX,
  type CaptionEvent,
  type CaptionLine,
  captionChunks,
  captionStep,
  chunkTimes,
  namesSpeaker,
} from '../src/app/shared/captions.js';
import { cutLine, type Line } from '../src/app/shared/chat.js';

function play(events: CaptionEvent[], from: CaptionLine[] = []): CaptionLine[] {
  return events.reduce((l, e, i) => captionStep(l, e, from.length + i + 1), from);
}
const shown = (l: CaptionLine[]) => l.map((x) => `${x.who}${x.live ? '~' : ''}: ${x.text}`);

describe('captions', () => {
  it("shows Claude's sentences one at a time, the older one above", () => {
    const l = play([
      { type: 'spoken', text: 'The name is bigger now.' },
      { type: 'spoken', text: 'It scales down on phones,  too.' },
    ]);
    expect(shown(l)).toEqual([
      'host: The name is bigger now.',
      'host: It scales down on phones, too.',
    ]);
  });

  it(`keeps ${CAPTION_LINES} lines at most`, () => {
    const l = play([
      { type: 'spoken', text: 'One.' },
      { type: 'spoken', text: 'Two.' },
      { type: 'spoken', text: 'Three.' },
    ]);
    expect(shown(l)).toEqual(['host: Two.', 'host: Three.']);
  });

  it('settles your live words into one final line, in place', () => {
    let l = play([
      { type: 'spoken', text: 'Does this feel right?' },
      { type: 'you-partial', text: 'Could the' },
      { type: 'you-partial', text: 'Could the preorder button' },
    ]);
    expect(shown(l)).toEqual(['host: Does this feel right?', 'you~: Could the preorder button']);
    const id = l[1]!.id;
    l = captionStep(l, { type: 'you', text: 'Could the preorder button be green?' }, 99);
    expect(shown(l)).toEqual([
      'host: Does this feel right?',
      'you: Could the preorder button be green?',
    ]);
    // The same line, so it doesn't enter again.
    expect(l[1]!.id).toBe(id);
  });

  it("doesn't repeat a line that's already showing", () => {
    const l = play([
      { type: 'you', text: 'Start with the name.' },
      { type: 'you', text: 'Start with the name.' },
      { type: 'spoken', text: 'Sure.' },
      { type: 'spoken', text: 'Sure.' },
    ]);
    expect(shown(l)).toEqual(['you: Start with the name.', 'host: Sure.']);
  });

  it('drops live words that came to nothing', () => {
    const l = play([
      { type: 'spoken', text: 'Here it is.' },
      { type: 'you-partial', text: 'um' },
      { type: 'dropped' },
    ]);
    expect(shown(l)).toEqual(['host: Here it is.']);
  });

  it('a move on stage starts clean', () => {
    const l = play([{ type: 'spoken', text: 'Here it is.' }, { type: 'cut' }]);
    expect(l).toEqual([]);
  });

  it('ignores empty words', () => {
    const l = play([
      { type: 'spoken', text: '  ' },
      { type: 'you-partial', text: '' },
    ]);
    expect(l).toEqual([]);
  });

  it('names the speaker once per run', () => {
    const l = play([
      { type: 'you', text: 'Go on.' },
      { type: 'spoken', text: 'Next, the menu.' },
    ]);
    expect(namesSpeaker(l, 0)).toBe(true);
    expect(namesSpeaker(l, 1)).toBe(true);
    const same = play([
      { type: 'spoken', text: 'One.' },
      { type: 'spoken', text: 'Two.' },
    ]);
    expect(namesSpeaker(same, 1)).toBe(false);
  });
});

describe('a long sentence, captioned whole (owner, 2026-11-01: "1 text was cutoff but said fully")', () => {
  const long =
    'Pan-seared chicken thighs with salt and pepper are a good second step, because they teach heat control, timing, and knowing when meat is done without cutting it open to check.';

  it('shows every word, in parts that fit the two lines', () => {
    const parts = captionChunks(long);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(CAPTION_MAX);
    expect(parts.join(' ')).toBe(long);
    // Broken at a clause, not mid-phrase, where one is near.
    expect(parts[0]).toMatch(/,$/);
  });

  it('leaves a short sentence whole', () => {
    expect(captionChunks('Which one would you like to try next?')).toEqual([
      'Which one would you like to try next?',
    ]);
  });

  it('times each part by its share of the sentence, starting with the sound', () => {
    const parts = captionChunks(long);
    const at = chunkTimes(parts, 9000);
    expect(at[0]).toBe(0);
    expect(at[1]).toBeGreaterThan(3000);
    expect(at.at(-1)).toBeLessThan(9000);
  });
});

describe('cut off', () => {
  it('marks the sentence the person cut into', () => {
    const lines = play([
      { type: 'spoken', text: 'Three meals to try.' },
      { type: 'you-partial', text: 'Wait' },
      { type: 'cut-in' },
    ]);
    expect(lines.find((l) => l.who === 'host')?.cutIn).toBe(true);
    expect(lines.find((l) => l.who === 'you')?.cutIn).toBeUndefined();
  });

  it('marks the latest chat line with those words, once', () => {
    const lines: Line[] = [
      { who: 'host', text: 'One. Two.' },
      { who: 'you', text: 'Okay.' },
      { who: 'host', text: 'One. Two.' },
    ];
    const cut = cutLine(lines, { text: 'One. Two.', said: 'One.', unsaid: 'Two.' });
    expect(cut[0]?.cut).toBeUndefined();
    expect(cut[2]?.cut).toEqual({ said: 'One.', unsaid: 'Two.' });
    expect(cutLine(cut, { text: 'One. Two.', said: '', unsaid: 'One. Two.' })).toBe(cut);
  });
});
