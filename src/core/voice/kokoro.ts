import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Accent, G2P, Lexicon, type LexiconData } from './g2p.js';
import type { TextToSpeech } from './providers.js';

/**
 * Kokoro: an open voice model (Kokoro-82M, Apache-2.0) that runs on this Mac and sounds far
 * more natural than the system voices (ADR-018). It runs on transformers.js directly, with our
 * own pronunciation step (`g2p.ts`), so nothing GPL ships (ADR-020). It speaks sentence by sentence and makes the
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
const SAMPLE_RATE = 24000;
// 510 input lengths × 256 floats.
const VOICE_BYTES = 510 * 256 * 4;

// misaki's dictionaries (Apache-2.0), pinned and checked, ~6 MB per accent (ADR-020).
const MISAKI =
  'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data';
const LEXICON_FILES: Record<Accent, { file: string; sha256: string }[]> = {
  us: [
    {
      file: 'us_silver.json',
      sha256: 'de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475',
    },
    {
      file: 'us_gold.json',
      sha256: 'dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f',
    },
  ],
  gb: [
    {
      file: 'gb_silver.json',
      sha256: '48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce',
    },
    {
      file: 'gb_gold.json',
      sha256: '29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71',
    },
  ],
};

export type Engine = {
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

/** Downloads a dictionary once, checks it against its pinned hash, and keeps it. */
async function lexiconFile(file: string, sha256: string): Promise<LexiconData> {
  const dir = join(modelDir(), 'misaki');
  const path = join(dir, file);
  const ok = (b: Buffer) => createHash('sha256').update(b).digest('hex') === sha256;
  if (existsSync(path)) {
    const b = readFileSync(path);
    if (ok(b)) return JSON.parse(b.toString('utf8')) as LexiconData;
  }
  const res = await fetch(`${MISAKI}/${file}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 4),
  });
  if (!res.ok) throw new Error(`couldn't download ${file}: HTTP ${res.status}`);
  const b = Buffer.from(await res.arrayBuffer());
  if (!ok(b)) throw new Error(`${file} didn't match its pinned hash`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${path}.part`, b);
  renameSync(`${path}.part`, path);
  return JSON.parse(b.toString('utf8')) as LexiconData;
}

/** A voice's style vectors (~0.5 MB), downloaded once next to the model. */
async function voiceFile(voice: string): Promise<Float32Array> {
  const path = join(modelDir(), 'voices', `${voice}.bin`);
  let b: Buffer | undefined = existsSync(path) ? readFileSync(path) : undefined;
  // A damaged cached file is thrown away and downloaded again.
  if (b && b.length !== VOICE_BYTES) {
    rmSync(path, { force: true });
    b = undefined;
  }
  if (!b) {
    const res = await fetch(`https://huggingface.co/${MODEL}/resolve/main/voices/${voice}.bin`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`couldn't download voice ${voice}: HTTP ${res.status}`);
    b = Buffer.from(await res.arrayBuffer());
    if (b.length !== VOICE_BYTES) throw new Error(`voice ${voice} is the wrong size`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.part`, b);
    renameSync(`${path}.part`, path);
  }
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

// Generous: a first sentence takes about a second, but the first use of an accent or voice
// downloads its dictionary or style first.
const GENERATE_TIMEOUT_MS = 20_000;
const FETCH_TIMEOUT_MS = 15_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** Resolves undefined as soon as the signal aborts, so a stop never waits on generation. */
function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return p;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const stop = () => resolve(undefined);
    signal.addEventListener('abort', stop, { once: true });
    p.then((v) => {
      signal.removeEventListener('abort', stop);
      resolve(v);
    });
  });
}

const accentOf = (voice: string): Accent => (voice.startsWith('b') ? 'gb' : 'us');

/** Starts the download (~170 MB, once) and load in the background. Safe to call often. */
export function warmKokoro(): Promise<Engine> {
  loading ??= (async () => {
    const dir = modelDir();
    mkdirSync(dir, { recursive: true });
    const hf = await import('@huggingface/transformers');
    hf.env.cacheDir = dir;
    const [model, tokenizer] = await Promise.all([
      hf.StyleTextToSpeech2Model.from_pretrained(MODEL, { dtype: DTYPE, device: 'cpu' }),
      hf.AutoTokenizer.from_pretrained(MODEL),
    ]);
    const g2ps = new Map<Accent, Promise<G2P>>();
    const g2p = (a: Accent) => {
      let p = g2ps.get(a);
      if (!p) {
        p = Promise.all(LEXICON_FILES[a].map((f) => lexiconFile(f.file, f.sha256))).then(
          (layers) => new G2P(new Lexicon(a, ...layers)),
        );
        p.catch(() => g2ps.delete(a));
        g2ps.set(a, p);
      }
      return p;
    };
    const styles = new Map<string, Promise<Float32Array>>();
    const style = (voice: string) => {
      let p = styles.get(voice);
      if (!p) {
        p = voiceFile(voice);
        p.catch(() => styles.delete(voice));
        styles.set(voice, p);
      }
      return p;
    };
    const tts: Engine = {
      async generate(text, { voice, speed = 1 }) {
        const phonemes = (await g2p(accentOf(voice))).phonemize(text);
        const { input_ids } = tokenizer(phonemes, { truncation: true });
        // Each voice holds one style vector per input length (as kokoro-js does).
        const n = Math.min(Math.max((input_ids.dims.at(-1) ?? 2) - 2, 0), 509);
        const s = (await style(voice)).slice(256 * n, 256 * n + 256);
        const { waveform } = await model({
          input_ids,
          style: new hf.Tensor('float32', s, [1, 256]),
          speed: new hf.Tensor('float32', [speed], [1]),
        });
        return { audio: waveform.data as Float32Array, sampling_rate: SAMPLE_RATE };
      },
    };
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
    opts: { warm?: boolean; engine?: Engine } = {},
  ) {
    this.engine = opts.engine;
    if (opts.warm !== false) void warmKokoro().catch(() => undefined);
  }
  /** Tests pass their own; otherwise the shared engine once it has loaded. */
  private engine?: Engine;

  async speak(text: string, signal?: AbortSignal): Promise<void> {
    const tts = this.engine ?? engine;
    if (!tts) {
      await this.fallback?.speak(text, signal);
      return;
    }
    const parts = splitForSpeech(text);
    // A failed part is never an unhandled rejection (the prefetched one may fail while the
    // current part plays, or after a stop), and never silence: the Mac voice says it instead.
    // A part that takes too long (a stalled first-use download) counts as failed.
    const make = (s: string) =>
      withTimeout(tts.generate(s, { voice: this.voice }), GENERATE_TIMEOUT_MS).catch(
        (err: Error) => {
          console.warn(`[kokoro] couldn't speak a sentence: ${err.message}`);
          return undefined;
        },
      );
    // Make the next part while this one plays.
    let next = parts.length ? make(parts[0]!) : undefined;
    for (let i = 0; i < parts.length && next; i++) {
      const audio = await untilAborted(next, signal);
      if (signal?.aborted) return;
      next = i + 1 < parts.length ? make(parts[i + 1]!) : undefined;
      if (audio) await this.out.play(audio.audio, audio.sampling_rate, signal);
      else await this.fallback?.speak(parts[i]!, signal);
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

export function wavFromFloat(samples: Float32Array, rate: number): Buffer {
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
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
