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
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { type Accent, G2P, Lexicon, type LexiconData } from './g2p.js';
import type { SpeakOptions, TextToSpeech } from './providers.js';

/**
 * Kokoro: an open voice model (Kokoro-82M, Apache-2.0) that runs on this Mac and sounds far
 * more natural than the system voices (ADR-018). It runs on transformers.js directly, with our
 * own pronunciation step (`g2p.ts`), so nothing GPL ships (ADR-020). It runs in a worker thread,
 * speaks sentence by sentence, and makes each sentence while the one before it plays, so a
 * reply starts in under a second. Until the model has downloaded and loaded, the Mac voice
 * speaks instead.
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

/**
 * Loads the model in this thread and warms it up. A generation holds its thread for its whole
 * run (~0.5–1 s a sentence), so the service runs this in a worker (`kokoro-worker.ts`): on the
 * service's own thread it held back the audio of the sentence before, and everything else.
 */
export async function loadKokoro(): Promise<Engine> {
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
  return tts;
}

/**
 * The worker's entry: next to this file in development (TypeScript, through tsx), next to the
 * bundled service in the packaged app. The Electron build has neither and runs the model in
 * its own process, as before.
 */
function workerEntry(): URL | undefined {
  for (const name of ['kokoro-worker.mjs', 'kokoro-worker.ts']) {
    const url = new URL(`./${name}`, import.meta.url);
    if (url.protocol === 'file:' && existsSync(fileURLToPath(url))) return url;
  }
  return undefined;
}

export class WorkerStartError extends Error {}

export type WorkerReply =
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'audio'; id: number; audio: Float32Array; rate: number }
  | { type: 'error'; id: number; message: string };

/**
 * How long a worker may take to say it's ready: the first run downloads the model (~170 MB),
 * later runs only load it (a few seconds).
 */
function readyTimeoutMs(): number {
  return existsSync(join(modelDir(), 'onnx-community')) ? 45_000 : 300_000;
}

/**
 * The model in a worker thread, behind the same `Engine` shape. A worker that fails to load,
 * or isn't ready by the deadline, is terminated, so retries never pile up workers and a warm-up
 * never waits forever (a voice preview awaits it).
 */
export function workerEngine(
  entry: URL,
  opts: { readyTimeoutMs?: number; onWorker?: (w: Worker) => void } = {},
): Promise<Engine> {
  return new Promise((resolve, reject) => {
    // In development the entry is TypeScript: register tsx in the worker first (a loader
    // registered by `--import tsx` doesn't reach worker threads).
    const w = entry.pathname.endsWith('.ts')
      ? new Worker(
          `import('tsx/esm/api').then((t) => { t.register(); return import(${JSON.stringify(entry.href)}); });`,
          { eval: true, stdout: true, stderr: true },
        )
      : new Worker(entry, { stdout: true, stderr: true });
    opts.onWorker?.(w);
    // Its output goes to stderr: the service's stdout carries only protocol lines.
    w.stdout.pipe(process.stderr);
    w.stderr.pipe(process.stderr);
    let n = 0;
    let settled = false;
    const waiting = new Map<number, { resolve: (s: Speech) => void; reject: (e: Error) => void }>();
    const failAll = (err: Error) => {
      for (const p of waiting.values()) p.reject(err);
      waiting.clear();
    };
    /** Not ready, and won't be: stop the worker and drop its listeners. */
    const giveUp = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      w.removeAllListeners('message');
      void w.terminate();
      reject(err);
    };
    const watchdog = setTimeout(
      () => giveUp(new Error('the voice worker took too long to load')),
      opts.readyTimeoutMs ?? readyTimeoutMs(),
    );
    watchdog.unref();
    const tts: Engine = {
      generate: (text, o) =>
        new Promise((res, rej) => {
          const id = ++n;
          waiting.set(id, { resolve: res, reject: rej });
          w.postMessage({ type: 'generate', id, text, voice: o.voice, speed: o.speed });
        }),
    };
    w.on('message', (m: WorkerReply) => {
      if (m.type === 'ready') {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        resolve(tts);
      } else if (m.type === 'failed') {
        giveUp(new Error(m.message));
      } else {
        const p = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.type === 'audio') p?.resolve({ audio: m.audio, sampling_rate: m.rate });
        else p?.reject(new Error(m.message));
      }
    });
    w.on('error', (e: unknown) => {
      const err = e instanceof Error ? e : new Error(String(e));
      failAll(err);
      giveUp(new WorkerStartError(err.message));
    });
    w.on('exit', (code) => {
      const err = new Error(`the voice worker stopped (${code})`);
      failAll(err);
      giveUp(new WorkerStartError(err.message));
      // Loaded again on next use.
      if (engine === tts) {
        engine = undefined;
        loading = undefined;
      }
    });
    // After the listeners: adding a 'message' listener refs the worker again. A CLI meeting
    // can still exit with the worker loaded.
    w.unref();
  });
}

/** Starts the download (~170 MB, once) and load in the background. Safe to call often. */
export function warmKokoro(): Promise<Engine> {
  loading ??= (async () => {
    const entry = workerEntry();
    let tts: Engine | undefined;
    if (entry) {
      try {
        tts = await workerEngine(entry);
      } catch (err) {
        // A model that couldn't download fails the same way in this thread; don't try twice.
        if (!(err instanceof WorkerStartError)) throw err;
        console.warn(`[kokoro] no worker (${(err as Error).message}); loading in the service`);
      }
    }
    tts ??= await loadKokoro();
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
 * Sentences for speaking. A long first sentence is split at its first comma, so the first audio
 * is short and starts sooner; `splitFirst: false` is for a sentence in the middle of a reply.
 */
export function splitForSpeech(text: string, opts: { splitFirst?: boolean } = {}): string[] {
  const sentences = text
    .replace(/[*_`#>]/g, '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const first = sentences[0];
  if (opts.splitFirst !== false && first && first.length > 60) {
    const comma = first.indexOf(', ');
    if (comma > 12 && comma < first.length - 12)
      sentences.splice(0, 1, first.slice(0, comma + 1), first.slice(comma + 2));
  }
  return sentences;
}

type Speech = { audio: Float32Array; sampling_rate: number };
type Job = { promise: Promise<Speech | undefined>; cancel: () => void };

/**
 * One generation at a time per engine, in the order asked: running two at once only makes
 * both late. A job that hasn't started can be cancelled (speech that was stopped). A failed or
 * stalled part resolves undefined, never rejects, so the caller says it with the Mac voice.
 */
const queues = new WeakMap<Engine, { run: Promise<unknown> }>();
function makeSpeech(tts: Engine, text: string, voice: string): Job {
  let q = queues.get(tts);
  if (!q) {
    q = { run: Promise.resolve() };
    queues.set(tts, q);
  }
  let cancelled = false;
  const promise = q.run.then(async () => {
    if (cancelled) return undefined;
    // A part that takes too long (a stalled first-use download) counts as failed.
    return withTimeout(tts.generate(text, { voice }), GENERATE_TIMEOUT_MS).catch((err: Error) => {
      console.warn(`[kokoro] couldn't speak a sentence: ${err.message}`);
      return undefined;
    });
  });
  q.run = promise;
  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
  };
}

/**
 * Speech made ahead of its turn (`prepare`): a sentence the host just finished writing while an
 * earlier one is still being said, and the meeting's prepared opening while the person is on
 * the pre-join screen.
 */
const prepared = new Map<string, Job>();
const MAX_PREPARED = 64;
const preparedKey = (voice: string, part: string) => `${voice}\n${part}`;
function takePrepared(voice: string, part: string): Job | undefined {
  const key = preparedKey(voice, part);
  const job = prepared.get(key);
  prepared.delete(key);
  return job;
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

  /** Starts making `text` now, so it plays without a wait when `speak` gets to it. */
  prepare(text: string, opts: SpeakOptions = {}): void {
    const tts = this.engine ?? engine;
    if (!tts) return;
    for (const part of splitForSpeech(text, { splitFirst: !opts.continues })) {
      const key = preparedKey(this.voice, part);
      // Already being made (the opening, made on the pre-join screen, is said again here).
      if (!prepared.has(key)) prepared.set(key, makeSpeech(tts, part, this.voice));
    }
    // Speech made for a meeting nobody joined shouldn't pile up.
    for (const [key, job] of prepared) {
      if (prepared.size <= MAX_PREPARED) break;
      job.cancel();
      prepared.delete(key);
    }
  }

  /** Drops speech made ahead that won't be said now (it was stopped). */
  discard(): void {
    for (const job of prepared.values()) job.cancel();
    prepared.clear();
  }

  async speak(text: string, signal?: AbortSignal, opts: SpeakOptions = {}): Promise<void> {
    const tts = this.engine ?? engine;
    if (!tts) {
      await this.fallback?.speak(text, signal, opts);
      return;
    }
    const parts = splitForSpeech(text, { splitFirst: !opts.continues });
    // Every part is queued now, so each is made while the one before it plays.
    const jobs = parts.map((p) => takePrepared(this.voice, p) ?? makeSpeech(tts, p, this.voice));
    let started = false;
    for (let i = 0; i < parts.length; i++) {
      const audio = await untilAborted(jobs[i]!.promise, signal);
      if (signal?.aborted) {
        for (const j of jobs.slice(i)) j.cancel();
        return;
      }
      if (!started) {
        started = true;
        opts.onStart?.();
      }
      // Never silence: a part that couldn't be made is said with the Mac voice.
      if (audio) await this.out.play(audio.audio, audio.sampling_rate, signal);
      else await this.fallback?.speak(parts[i]!, signal);
      if (signal?.aborted) {
        for (const j of jobs.slice(i + 1)) j.cancel();
        return;
      }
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
