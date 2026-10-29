import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TextToSpeech } from './providers.js';

/**
 * Kokoro: an open voice model (Kokoro-82M, Apache-2.0) that runs on this Mac and sounds far
 * more natural than the system voices (ADR-018). It speaks sentence by sentence and makes the
 * next sentence while the current one plays, so a reply starts in about a second. Until the
 * model has downloaded and loaded, the Mac voice speaks instead.
 */

export const NATURAL_VOICES = [
  { id: 'af_heart', name: 'Heart', blurb: 'Warm, American' },
  { id: 'am_michael', name: 'Michael', blurb: 'Calm, American' },
  { id: 'bf_emma', name: 'Emma', blurb: 'Bright, British' },
] as const;
export type NaturalVoiceId = (typeof NATURAL_VOICES)[number]['id'];
export const isNaturalVoice = (id: unknown): id is NaturalVoiceId =>
  NATURAL_VOICES.some((v) => v.id === id);

/** Where audio goes: the native shell's engine (so interrupting works), or `afplay`. */
export interface AudioOut {
  /** Plays mono samples and resolves when they've played (or playback was stopped). */
  play(samples: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<void>;
}

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
// fp16 was the fastest on Apple Silicon: ~0.9s for a first sentence, ~0.4s for "Got it."
const DTYPE = 'fp16';

type Engine = {
  generate(
    text: string,
    opts: { voice: string; speed?: number },
  ): Promise<{ audio: Float32Array; sampling_rate: number }>;
};

let loading: Promise<Engine> | undefined;
let engine: Engine | undefined;

export function modelDir(): string {
  return join(homedir(), 'Library', 'Application Support', 'In the Loop', 'models');
}

/** Starts the download (~160 MB, once) and load in the background. Safe to call often. */
export function warmKokoro(): Promise<Engine> {
  loading ??= (async () => {
    const dir = modelDir();
    mkdirSync(dir, { recursive: true });
    const { env } = await import('@huggingface/transformers');
    env.cacheDir = dir;
    const { KokoroTTS } = await import('kokoro-js');
    const tts = (await KokoroTTS.from_pretrained(MODEL, {
      dtype: DTYPE,
      device: 'cpu',
    })) as unknown as Engine;
    // The first generation compiles; do it now, not in front of someone.
    await tts.generate('Hello.', { voice: 'af_heart' });
    engine = tts;
    return tts;
  })();
  loading.catch((err: Error) => {
    console.warn(`[kokoro] couldn't load: ${err.message}`);
    loading = undefined;
  });
  return loading;
}

export const kokoroReady = () => engine !== undefined;

/**
 * Sentences for speaking, with a long first sentence split at its first comma, so the first
 * audio is short and starts sooner.
 */
export function splitForSpeech(text: string): string[] {
  const sentences = text
    .replace(/[*_`#>]/g, '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const first = sentences[0];
  if (first && first.length > 60) {
    const comma = first.indexOf(', ');
    if (comma > 12 && comma < first.length - 12)
      sentences.splice(0, 1, first.slice(0, comma + 1), first.slice(comma + 2));
  }
  return sentences;
}

export class KokoroTTS implements TextToSpeech {
  constructor(
    private voice: NaturalVoiceId,
    private out: AudioOut,
    /** Speaks while the model is still downloading or loading. */
    private fallback?: TextToSpeech,
    opts: { warm?: boolean } = {},
  ) {
    if (opts.warm !== false) void warmKokoro().catch(() => undefined);
  }

  async speak(text: string, signal?: AbortSignal): Promise<void> {
    const tts = engine;
    if (!tts) {
      await this.fallback?.speak(text, signal);
      return;
    }
    const parts = splitForSpeech(text);
    // A failed part is skipped, never an unhandled rejection (the prefetched one may fail while
    // the current part plays, or after a stop).
    const make = (s: string) =>
      tts.generate(s, { voice: this.voice }).catch((err: Error) => {
        console.warn(`[kokoro] couldn't speak a sentence: ${err.message}`);
        return undefined;
      });
    // Make the next part while this one plays.
    let next = parts.length ? make(parts[0]!) : undefined;
    for (let i = 0; i < parts.length && next; i++) {
      const audio = await next;
      if (signal?.aborted) return;
      next = i + 1 < parts.length ? make(parts[i + 1]!) : undefined;
      if (audio) await this.out.play(audio.audio, audio.sampling_rate, signal);
      if (signal?.aborted) return;
    }
  }
}

/** Plays through `afplay`, for the CLI and the Electron build (no native audio engine). */
export class AfplayOut implements AudioOut {
  async play(samples: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const dir = mkdtempSync(join(tmpdir(), 'inloop-say-'));
    const file = join(dir, 'speech.wav');
    writeFileSync(file, wavFromFloat(samples, sampleRate));
    try {
      await new Promise<void>((resolve) => {
        const p: ChildProcess = spawn('afplay', [file], { stdio: 'ignore' });
        const stop = () => p.kill();
        signal?.addEventListener('abort', stop, { once: true });
        p.on('close', () => {
          signal?.removeEventListener('abort', stop);
          resolve();
        });
        p.on('error', () => resolve());
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Float samples in [-1, 1] as 16-bit PCM, the smallest form to send to the shell. */
export function toPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

function wavFromFloat(samples: Float32Array, rate: number): Buffer {
  const pcm = toPcm16(samples);
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
