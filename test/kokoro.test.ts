import { describe, expect, it } from 'vitest';
import { KokoroTTS, splitForSpeech, toPcm16, wavFromFloat } from '../src/core/voice/kokoro.js';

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

  it('writes a WAV that players can read (RIFF, fmt and data chunks)', () => {
    const wav = wavFromFloat(new Float32Array([0, 0.5, -0.5]), 24000);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(6);
    expect(wav.length).toBe(50);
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

  it('says a sentence with the Mac voice when making it fails, and never waits past a stop', async () => {
    const said: string[] = [];
    const played: number[] = [];
    const tts = new KokoroTTS(
      'bf_emma',
      { play: async (s) => void played.push(s.length) },
      { speak: async (t) => void said.push(t) },
      {
        warm: false,
        engine: {
          generate: async (text) => {
            if (text.startsWith('Offline')) throw new Error('fetch failed');
            return { audio: new Float32Array(3), sampling_rate: 24000 };
          },
        },
      },
    );
    await tts.speak('Offline here. Fine here.');
    expect(said).toEqual(['Offline here.']);
    expect(played).toEqual([3]);

    const stuck = new KokoroTTS(
      'af_heart',
      { play: async () => undefined },
      { speak: async () => undefined },
      { warm: false, engine: { generate: () => new Promise(() => undefined) } },
    );
    const stop = new AbortController();
    const spoken = stuck.speak('This never finishes.', stop.signal);
    stop.abort();
    await expect(spoken).resolves.toBeUndefined();
  });
});
