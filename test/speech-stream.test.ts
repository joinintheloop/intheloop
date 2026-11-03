import { describe, expect, it } from 'vitest';
import {
  afterHanded,
  ResponseVoice,
  SentenceStream,
  unspoken,
} from '../src/core/meeting/speech-stream.js';
import { speechSentences } from '../src/service/app-channel.js';

const stream = (chunks: string[]) => {
  const out: string[] = [];
  const s = new SentenceStream((x) => out.push(x));
  for (const c of chunks) s.push(c);
  return out;
};

describe('speaking a reply while it is written', () => {
  it('hands over each sentence once the next has begun', () => {
    expect(stream(['Got it', '. I made the ', 'name bigger! Where', ' next?'])).toEqual([
      'Got it.',
      'I made the name bigger!',
    ]);
  });

  it('does not end a sentence at a decimal, an abbreviation, or a list number', () => {
    expect(
      stream(['It costs 3.5 dollars, e.g. a coffee. ', '1. The hero. Mr. Smith agreed. Done']),
    ).toEqual(['It costs 3.5 dollars, e.g. a coffee.', '1. The hero.', 'Mr. Smith agreed.']);
  });

  it('ends a line at a line break, and starts over for a new reply', () => {
    const out: string[] = [];
    const s = new SentenceStream((x) => out.push(x));
    s.push('Two options\n- A');
    s.reset();
    s.push('New reply. ');
    expect(out).toEqual(['Two options', 'New reply.']);
  });

  it('says only what is left of the finished reply, and never says any of it twice', () => {
    const handed: string[] = [];
    const s = new SentenceStream((x) => handed.push(x));
    s.push('Got it.  I made it bigger. Where');
    expect(unspoken(['Got it.  I made it bigger. Where next?'], s.handed, s.handedAny)).toBe(
      'Where next?',
    );
    // Nothing handed over: all of it is spoken.
    expect(unspoken(['All of it.'], '', false)).toBeUndefined();
    // The finished text differs from what streamed (Codex review, PR 15): say nothing more.
    expect(unspoken(['Got it! Next question?'], 'Got it.', true)).toBe('');
    // Several text blocks: can't tell what was said, so nothing more.
    expect(unspoken(['Got it.', 'Next question?'], 'Got it.', true)).toBe('');
    s.endMessage();
    expect(s.handedAny).toBe(false);
    expect(speechSentences('One. Two?\nThree')).toEqual(['One.', 'Two?', 'Three']);
  });
});

describe('a decision is never asked in silence', () => {
  it("says the decision's words when the host has said nothing in this response, once", () => {
    const said: string[] = [];
    const v = new ResponseVoice((w) => said.push(w));
    v.start();
    expect(v.sayIfSilent('Do you already have a logo?')).toBe(true);
    // A second decision tool in the same response (show_segment, then ask_decision).
    expect(v.sayIfSilent('Do you already have a logo?')).toBe(false);
    // The host spoke first: its words stand, nothing is added.
    v.start();
    v.spoke();
    expect(v.sayIfSilent('Which hero?')).toBe(false);
    expect(said).toEqual(['Do you already have a logo?']);
  });
});

describe('the tail of a reply that came in several blocks', () => {
  it('is still said: the sentences after the ones handed over (owner, 2026-11-01)', () => {
    // `unspoken` can't continue exactly from what streamed, so it says nothing more...
    expect(unspoken(['Got it.', 'Which one would you like?'], 'Got it.', true)).toBe('');
    // ...and the tail was shown but never said. Counting sentences says it, once.
    expect(afterHanded('Got it.\nWhich one would you like?', 1)).toBe('Which one would you like?');
    expect(afterHanded('Got it. All said.', 2)).toBe('');
  });
});
