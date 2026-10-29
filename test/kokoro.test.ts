import { describe, expect, it } from 'vitest';
import { KokoroTTS, splitForSpeech, toPcm16 } from '../src/core/voice/kokoro.js';

describe('natural voice', () => {
  it('splits a reply into sentences, and a long first sentence at its first comma', () => {
    expect(
      splitForSpeech(
        'Since last time, I made the bakery name bigger and put your hours at the top. Where should we start?',
      ),
    ).toEqual([
      'Since last time,',
      'I made the bakery name bigger and put your hours at the top.',
      'Where should we start?',
    ]);
    expect(splitForSpeech('Got it. Thanks!')).toEqual(['Got it.', 'Thanks!']);
  });

  it('converts samples to 16-bit PCM, clipping out-of-range values', () => {
    expect([...toPcm16(new Float32Array([0, 1, -1, 2, -2]))]).toEqual([
      0, 32767, -32768, 32767, -32768,
    ]);
  });

  it('speaks with the Mac voice until the model is ready', async () => {
    const said: string[] = [];
    const played: number[] = [];
    // The model isn't loaded in tests (no download), so the fallback speaks.
    const tts = new KokoroTTS(
      'af_heart',
      { play: async (s) => void played.push(s.length) },
      { speak: async (t) => void said.push(t) },
      { warm: false },
    );
    await tts.speak('Hello there.');
    expect(said).toEqual(['Hello there.']);
    expect(played).toEqual([]);
  });
});
