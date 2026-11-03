import { describe, expect, it } from 'vitest';
import { plainSpeech } from '../src/core/meeting/plain-speech.js';
import { speechSentences } from '../src/core/meeting/speech-stream.js';

describe('plain speech: no markdown in what Claude says or captions', () => {
  it('takes the marks off the reply from the owner’s meeting (2026-11-01)', () => {
    const reply =
      'Here are three beginner-friendly meals to choose from. Each one teaches a different basic skill:\n\n1. **Scrambled eggs.** Practices low heat and patience.\n2. **Pan-seared chicken thighs with salt and pepper.** Practices heat control and knowing when meat is done.\n3. **One-pot pasta.** Practices timing and seasoning.\n\nWhich one would you like to try next?';
    const plain = plainSpeech(reply);
    expect(plain).not.toMatch(/\*|^\s*\d+\.\s/m);
    expect(speechSentences(plain)).toEqual([
      'Here are three beginner-friendly meals to choose from.',
      'Each one teaches a different basic skill:',
      'Scrambled eggs.',
      'Practices low heat and patience.',
      'Pan-seared chicken thighs with salt and pepper.',
      'Practices heat control and knowing when meat is done.',
      'One-pot pasta.',
      'Practices timing and seasoning.',
      'Which one would you like to try next?',
    ]);
  });

  it('strips bold, italics, strikethrough and code ticks, keeping the words', () => {
    expect(
      plainSpeech('This is **bold**, __also bold__, *italic*, _italic_, ~~gone~~ and `code`.'),
    ).toBe('This is bold, also bold, italic, italic, gone and code.');
  });

  it('strips headings, quotes, bullets and numbered markers at line starts', () => {
    expect(
      plainSpeech(
        '## Next steps\n> A quote.\n- First thing.\n* Second thing.\n• Third.\n2) Fourth.\n- [ ] A box.',
      ),
    ).toBe('Next steps\nA quote.\nFirst thing.\nSecond thing.\nThird.\nFourth.\nA box.');
  });

  it('keeps a link’s words and drops images, rules and table dividers', () => {
    expect(
      plainSpeech(
        'See [the menu](https://example.com/menu) ![logo](logo.png)\n---\n| Day | Hours |\n|---|---|\n| Sat | 9 to 5 |',
      ),
    ).toBe('See the menu\nDay, Hours\nSat, 9 to 5');
  });

  it('leaves words that only look like markdown', () => {
    expect(plainSpeech('Use snake_case_names and 2 * 3 = 6. The file is my_site.html.')).toBe(
      'Use snake_case_names and 2 * 3 = 6. The file is my_site.html.',
    );
    expect(plainSpeech('Open 7am to 2pm. Prices from $5.')).toBe(
      'Open 7am to 2pm. Prices from $5.',
    );
  });

  it('drops a stray bold mark from a sentence streamed on its own', () => {
    expect(plainSpeech('**Scrambled eggs. Practices low heat')).toBe(
      'Scrambled eggs. Practices low heat',
    );
    expect(plainSpeech('and patience.**')).toBe('and patience.');
  });

  it('keeps fenced code’s contents and drops the fences', () => {
    expect(plainSpeech('Like this:\n```\nopen 7am\n```')).toBe('Like this:\nopen 7am');
  });
});
