import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  KokoroTTS,
  splitForSpeech,
  toPcm16,
  wavFromFloat,
  workerEngine,
} from '../src/core/voice/kokoro.js';
import { tmp } from './helpers.js';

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

describe('speech made ahead', () => {
  const engine = (log: string[]) => ({
    generate: async (text: string) => {
      log.push(`make ${text}`);
      await new Promise((r) => setTimeout(r, 5));
      return { audio: new Float32Array(text.length), sampling_rate: 24000 };
    },
  });

  it('keeps a sentence in the middle of a reply whole', () => {
    const long = 'Since last time, I made the bakery name bigger and put your hours at the top.';
    expect(splitForSpeech(long, { splitFirst: false })).toEqual([long]);
  });

  it('plays prepared speech without making it again, one generation at a time, in order', async () => {
    const log: string[] = [];
    const tts = new KokoroTTS(
      'am_michael',
      { play: async (s) => void log.push(`play ${s.length}`) },
      undefined,
      { warm: false, engine: engine(log) },
    );
    tts.prepare('First one.', { continues: true });
    tts.prepare('Second.', { continues: true });
    const started: string[] = [];
    await tts.speak('First one.', undefined, {
      continues: true,
      onStart: () => started.push('first'),
    });
    await tts.speak('Second.', undefined, { continues: true });
    expect(log).toEqual(['make First one.', 'make Second.', 'play 10', 'play 7']);
    expect(started).toEqual(['first']);
  });

  it('drops speech made ahead when it is stopped', async () => {
    const log: string[] = [];
    const tts = new KokoroTTS('af_heart', { play: async () => undefined }, undefined, {
      warm: false,
      engine: engine(log),
    });
    tts.prepare('One.');
    await new Promise((r) => setTimeout(r, 1));
    tts.prepare('Two.');
    tts.prepare('Three.');
    tts.discard();
    await new Promise((r) => setTimeout(r, 30));
    // The first had already started; the others never are.
    expect(log).toEqual(['make One.']);
  });
});

describe('the voice worker', () => {
  const workerFile = (code: string) => {
    const f = join(tmp(), 'worker.mjs');
    writeFileSync(f, code);
    return pathToFileURL(f);
  };
  const exited = (w: Worker) => new Promise<number>((r) => w.once('exit', r));

  it('stops a worker whose model failed to load, so retries never pile up', async () => {
    let w: Worker | undefined;
    const entry = workerFile(
      "import { parentPort } from 'node:worker_threads'; parentPort.postMessage({ type: 'failed', message: 'no network' }); setInterval(() => {}, 1000);",
    );
    const started = workerEngine(entry, { onWorker: (x) => (w = x) });
    const gone = exited(w!);
    await expect(started).rejects.toThrow('no network');
    await gone;
    expect(w!.listenerCount('message')).toBe(0);
  });

  it('gives up on a worker that never gets ready, instead of waiting forever', async () => {
    let w: Worker | undefined;
    const entry = workerFile('setInterval(() => {}, 1000);');
    const started = workerEngine(entry, { readyTimeoutMs: 200, onWorker: (x) => (w = x) });
    const gone = exited(w!);
    await expect(started).rejects.toThrow('took too long');
    await gone;
  });
});
