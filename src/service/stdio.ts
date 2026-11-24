import { createInterface } from 'node:readline';
import { setScreenshotProvider } from '../core/builder/screenshot.js';
import { loadConfig } from '../core/config.js';
import { parseLink } from '../core/links.js';
import { isNaturalVoice, stopKokoro, toPcm16, warmKokoro } from '../core/voice/kokoro.js';
import type { SpeakOptions, TextToSpeech } from '../core/voice/providers.js';
import { PhoneHost } from '../phone/host.js';
import { InLoopService } from './service.js';

/**
 * `InLoopService` over stdio, for shells that aren't Electron (the SwiftUI spike). One JSON
 * object per line, both ways:
 *
 *   shell → service   {"id": 1, "method": "projects:list", "params": []}
 *   service → shell   {"id": 1, "result": …}  or  {"id": 1, "error": {"message": "…"}}
 *                     {"event": UiEvent}                       (what the window shows)
 *                     {"shell": {"type": "speak", "id", "text"}} (with INLOOP_SHELL_TTS=1)
 *                     {"ready": {"protocol": 1}}               (once, at start)
 *
 * Methods are the service's (see `InLoopService.call`), plus `link:resolve [url]`,
 * `mac:power ["sleep" | "wake"]` (ADR-074), `tts:done [id]` and `screenshot:done [id, base64 | null, error?]`. Audio for `meeting:audio` is sent as {"base64": "…"}. stdout carries only
 * protocol lines; every log goes to stderr.
 *
 *   node --import tsx src/service/stdio.ts
 */

const PROTOCOL = 1;
const out = process.stdout.write.bind(process.stdout);
let shellGone = false;
const line = (msg: unknown) => {
  if (!shellGone) out(`${JSON.stringify(msg)}\n`);
};
// The shell quit (or crashed): writes now fail with EPIPE. End any meeting cleanly and exit
// instead of dying on an unhandled stream error.
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EPIPE') throw err;
  if (shellGone) return;
  shellGone = true;
  void quit();
});

/**
 * Ends the service: any meeting cleanly (a moment for it to save), the phone, and the voice
 * worker, whose sentence in progress must finish first: exiting under it crashes the process
 * (signal 6, `Napi::Error`; see `serveEngine`). A worker that never stops can't hold this up
 * past the last timer.
 */
let quitting = false;
async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  setTimeout(() => process.exit(0), 30_000).unref();
  service.shutdown();
  void phone?.stop();
  await Promise.all([new Promise((r) => setTimeout(r, 1500)), stopKokoro(25_000)]);
  process.exit(0);
}

// Anything in core that logs must not corrupt the protocol. Every line is timestamped like the
// shell's own, since both go to the same log.
const logLine = console.error.bind(console);
console.error = (...args: unknown[]) => logLine(new Date().toISOString(), ...args);
for (const level of ['log', 'info', 'debug', 'warn'] as const) {
  console[level] = (...args: unknown[]) => console.error(...args);
}
process.stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
  process.stderr.write(chunk as string, ...(rest as []))) as typeof process.stdout.write;

/**
 * Speech played by the shell, so it can run through the same audio engine as the microphone
 * (that's what lets echo cancellation hear it, and barge-in work). The meeting waits for the
 * shell's `tts:done`; a lost ack can't hang it.
 */
class ShellTTS implements TextToSpeech {
  private n = 0;
  private waiting = new Map<string, () => void>();

  speak(text: string, signal?: AbortSignal, opts?: SpeakOptions): Promise<void> {
    const id = `s${++this.n}`;
    opts?.onStart?.();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve();
      };
      // Generous: about 150 words a minute, plus slack.
      const timer = setTimeout(done, 10_000 + text.length * 120);
      this.waiting.set(id, done);
      signal?.addEventListener('abort', () => {
        line({ shell: { type: 'speak-stop', id } });
        done();
      });
      line({ shell: { type: 'speak', id, text } });
    });
  }

  /** Natural-voice audio (ADR-018): the shell plays it through its engine, like its own speech. */
  play(samples: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<void> {
    const id = `a${++this.n}`;
    const pcm = toPcm16(samples);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(done, 5_000 + (samples.length / sampleRate) * 1000 * 1.5);
      this.waiting.set(id, done);
      signal?.addEventListener('abort', () => {
        line({ shell: { type: 'speak-stop', id } });
        done();
      });
      line({
        shell: {
          type: 'play',
          id,
          rate: sampleRate,
          pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64'),
        },
      });
    });
  }

  done(id: unknown): void {
    if (typeof id === 'string') this.waiting.get(id)?.();
  }
}

const shellTts = process.env.INLOOP_SHELL_TTS === '1' ? new ShellTTS() : undefined;

/** Screenshots taken by the shell's offscreen WebKit (INLOOP_SHELL_SCREENSHOTS=1). */
const shots = new Map<string, { resolve: (b: Buffer) => void; reject: (e: Error) => void }>();
let shotN = 0;
if (process.env.INLOOP_SHELL_SCREENSHOTS === '1') {
  setScreenshotProvider(
    (req) =>
      new Promise((resolve, reject) => {
        const id = `p${++shotN}`;
        const timer = setTimeout(() => {
          shots.delete(id);
          reject(new Error('screenshot timed out'));
        }, 45_000);
        shots.set(id, {
          resolve: (b) => {
            clearTimeout(timer);
            resolve(b);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        line({ shell: { type: 'screenshot', id, ...req } });
      }),
  );
}
// The companion phone (ADR-040, ADR-041): served whenever a phone is paired (or a pairing code
// is on screen), with Connect when it's on, all run by PhoneHost and driven from Settings ›
// Your phone. INLOOP_PHONE=1 serves even unpaired; =0 keeps it off. The phone and the window
// share this one service.
let phone: PhoneHost | undefined;
const service = new InLoopService({
  emit: (event) => {
    line({ event });
    phone?.publish(event);
  },
  // The shell plays speech. With the voice off, the channel only uses it for the play button.
  ...(shellTts && { tts: () => shellTts, audioOut: shellTts }),
  allowPromote: process.env.INLOOP_ALLOW_PROMOTE === '1',
});
{
  const log = (l: string) => console.error(l);
  const mode =
    process.env.INLOOP_PHONE === '0' ? 'off' : process.env.INLOOP_PHONE === '1' ? 'always' : 'auto';
  phone = new PhoneHost({
    service,
    // Straight to the window: the phone's own events come from the hub.
    emit: (event) => line({ event }),
    mode,
    // INLOOP_PHONE_PORT: another port than 47930 (a second copy of the app, a test run), and
    // INLOOP_PHONE_ADVERTISE=0 keeps such a copy off Bonjour, so a paired phone can't find it.
    bridge: {
      ...(Number(process.env.INLOOP_PHONE_PORT) > 0 && {
        port: Number(process.env.INLOOP_PHONE_PORT),
      }),
      advertise: process.env.INLOOP_PHONE_ADVERTISE !== '0',
    },
    // Firebase loads only when Connect is used.
    connect: async (hub) => (await import('../phone/connect-cli.js')).macConnect(hub, log),
    log,
  });
  service.setPhone(phone);
  // Moodboards (ADR-056): saves in the inbox are filed while the app is open.
  service.startMoodboards();
  service.startVisuals();
  // Meetings a hard quit left in progress are closed out (B13).
  service.repairInterrupted();
  // Shared loops (ADR-091): only while the beta is on in Settings; otherwise nothing runs.
  service.startSharing();
  void phone.start().catch((err: Error) => console.error(`[phone] ${err.message}`));
  // Builds the last run left unfinished (quit or crashed mid-build) pick up again, once the app
  // has settled. Not under a test harness's throwaway home unless asked.
  if (process.env.INLOOP_RESUME_BUILDS !== '0') {
    // Builds the plan's usage limit stopped try again when it resets (B6), restart or not.
    const waiting = service.scheduleLimitRetries();
    if (waiting.length) log(`[build] waiting on the usage limit: ${waiting.join(', ')}`);
  }
  if (process.env.INLOOP_RESUME_BUILDS !== '0')
    setTimeout(() => {
      void service
        .resumeBuilds()
        .then(
          (names) => names.length && log(`[build] resumed after a restart: ${names.join(', ')}`),
        )
        .catch((err: Error) => console.error(`[build] resume: ${err.message}`));
    }, 8000);
}

// Load Claude's natural voice in the background (downloads once), so the first meeting has it.
if (isNaturalVoice(loadConfig().voice.claude)) void warmKokoro().catch(() => undefined);

async function handle(raw: string): Promise<void> {
  let msg: { id?: unknown; method?: unknown; params?: unknown };
  try {
    msg = JSON.parse(raw);
  } catch {
    line({ id: null, error: { message: 'not JSON' } });
    return;
  }
  const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null;
  try {
    if (typeof msg.method !== 'string') throw new Error('no method');
    const params = Array.isArray(msg.params) ? msg.params : [];
    let result: unknown;
    if (msg.method === 'link:resolve') {
      const link = parseLink(String(params[0] ?? ''));
      if (!link) throw new Error('not an In the Loop link');
      result = await service.resolveLink(link);
    } else if (msg.method === 'mac:power') {
      // ADR-074: the Mac is about to sleep, or woke. The phones hear it.
      const state = params[0];
      if (state === 'sleep' || state === 'wake') await phone?.power(state);
    } else if (msg.method === 'tts:done') {
      shellTts?.done(params[0]);
    } else if (msg.method === 'screenshot:done') {
      const [shotId, b64, error] = params as [string, string | null, string | undefined];
      const waiter = shots.get(String(shotId));
      shots.delete(String(shotId));
      if (b64) waiter?.resolve(Buffer.from(b64, 'base64'));
      else waiter?.reject(new Error(error || 'screenshot failed'));
    } else {
      if (msg.method === 'meeting:audio') params[0] = toArrayBuffer(params[0]);
      result = await service.call(msg.method, params);
    }
    line({ id, result: result ?? null });
  } catch (err) {
    line({ id, error: { message: (err as Error).message } });
  }
}

function toArrayBuffer(v: unknown): ArrayBuffer | undefined {
  const b64 = (v as { base64?: unknown } | null)?.base64;
  if (typeof b64 !== 'string') return undefined;
  const buf = Buffer.from(b64, 'base64');
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (l) => {
  if (l.trim()) void handle(l);
});
// The shell went away: end any meeting cleanly, then exit.
rl.on('close', () => void quit());
line({ ready: { protocol: PROTOCOL } });
