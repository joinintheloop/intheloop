import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inloopHome } from '../config.js';

/**
 * Voice is pluggable: speech-to-text and text-to-speech are small interfaces, so whisper.cpp and
 * macOS `say` can be swapped (Kokoro for TTS is on the roadmap) without touching the meeting.
 */

export interface SpeechToText {
  /** 16 kHz mono 16-bit PCM WAV in, text out ('' when nothing was said). */
  transcribe(wav: Buffer): Promise<string>;
  warmUp(): Promise<void>;
}

export interface SpeakOptions {
  /**
   * Called when the first sound of this text starts, so captions can follow the voice. `ms`:
   * how long all of it plays, when that's known as it starts (the orb's dot rides it, #38).
   */
  onStart?: (info?: { ms?: number }) => void;
  /** A sentence in the middle of a reply: don't split it to start sooner. */
  continues?: boolean;
}

export interface TextToSpeech {
  /** Speaks and resolves when done. Aborting stops speech immediately (barge-in). */
  speak(text: string, signal?: AbortSignal, opts?: SpeakOptions): Promise<void>;
  /** Starts making speech that will be spoken soon, so it plays without a wait. */
  prepare?(text: string, opts?: SpeakOptions): void;
  /** Drops speech prepared but not spoken (it was stopped). */
  discard?(): void;
}

const run = promisify(execFile);

/** whisper.cpp hallucinates these on silence or noise. */
const NON_SPEECH = /^\s*(\[[^\]]*\]|\([^)]*\)|you\.?|thank you\.?|thanks for watching!?|\.+)?\s*$/i;

export function cleanTranscript(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  return NON_SPEECH.test(text) ? '' : text;
}

export function findWhisperModel(configured?: string): string | undefined {
  const candidates = [
    configured,
    join(inloopHome(), '.inloop', 'models', 'ggml-base.en.bin'),
    join(homedir(), 'InTheLoop', '.inloop', 'models', 'ggml-base.en.bin'),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p));
}

/**
 * Removes `inloop-stt-*` folders in `dir` whose mtime is over `maxAgeMs` old. `transcribe` cleans up
 * after itself, but a process killed mid-run (the warm-up runs on every service start) leaves its
 * folder behind. Best effort: never throws.
 */
export function sweepStaleSttDirs(
  dir = tmpdir(),
  maxAgeMs = 60 * 60 * 1000,
  now = Date.now(),
): void {
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith('inloop-stt-')) continue;
      try {
        const path = join(dir, name);
        if (now - statSync(path).mtimeMs > maxAgeMs) rmSync(path, { recursive: true, force: true });
      } catch {
        // gone already, or not ours to remove
      }
    }
  } catch {
    // unreadable temp dir: nothing to sweep
  }
}

export class WhisperCppSTT implements SpeechToText {
  constructor(
    private model: string,
    private bin = 'whisper-cli',
  ) {}

  async transcribe(wav: Buffer): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'inloop-stt-'));
    const file = join(dir, 'utterance.wav');
    try {
      writeFileSync(file, wav);
      const { stdout } = await run(
        this.bin,
        ['-m', this.model, '-f', file, '-nt', '-np', '-l', 'en'],
        {
          timeout: 30_000,
        },
      );
      return cleanTranscript(stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The first run loads the model and compiles GPU kernels (~10s); later runs take ~0.4s. */
  async warmUp(): Promise<void> {
    sweepStaleSttDirs();
    await this.transcribe(silentWav(0.5)).catch(() => undefined);
  }
}

export class MacSayTTS implements TextToSpeech {
  constructor(private voice?: string) {}

  /** Speaks sentence by sentence, so it can stop quickly and start before a long reply ends. */
  async speak(text: string, signal?: AbortSignal, opts?: SpeakOptions): Promise<void> {
    const sentences = text
      .replace(/[*_`#>]/g, '')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    opts?.onStart?.();
    for (const sentence of sentences) {
      if (signal?.aborted) return;
      await new Promise<void>((resolve) => {
        const p: ChildProcess = spawn(
          'say',
          // `--` ends options, so text like "-f/etc/hosts" is spoken, never read as a file.
          [...(this.voice ? ['-v', this.voice] : []), '--', sentence],
          {
            stdio: 'ignore',
          },
        );
        const stop = () => p.kill();
        signal?.addEventListener('abort', stop, { once: true });
        p.on('close', () => {
          signal?.removeEventListener('abort', stop);
          resolve();
        });
        p.on('error', () => resolve());
      });
    }
  }
}

/** A WAV header plus PCM16 samples. Used for warm-up and in tests. */
export function encodeWav(samples: Int16Array, sampleRate = 16000): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function silentWav(seconds: number): Buffer {
  return encodeWav(new Int16Array(Math.round(16000 * seconds)));
}
