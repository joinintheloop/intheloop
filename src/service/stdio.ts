import { createInterface } from 'node:readline';
import { parseLink } from '../core/links.js';
import type { TextToSpeech } from '../core/voice/providers.js';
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
 * Methods are the service's (see `InLoopService.call`), plus `link:resolve [url]` and
 * `tts:done [id]`. Audio for `meeting:audio` is sent as {"base64": "…"}. stdout carries only
 * protocol lines; every log goes to stderr.
 *
 *   node --import tsx src/service/stdio.ts
 */

const PROTOCOL = 1;
const out = process.stdout.write.bind(process.stdout);
const line = (msg: unknown) => out(`${JSON.stringify(msg)}\n`);

// Anything in core that logs must not corrupt the protocol.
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

  speak(text: string, signal?: AbortSignal): Promise<void> {
    const id = `s${++this.n}`;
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

  done(id: unknown): void {
    if (typeof id === 'string') this.waiting.get(id)?.();
  }
}

const shellTts = process.env.INLOOP_SHELL_TTS === '1' ? new ShellTTS() : undefined;
const service = new InLoopService({
  emit: (event) => line({ event }),
  // The shell plays speech, unless speaking is turned off in settings.
  ...(shellTts && { tts: (config) => (config.voice.speak ? shellTts : undefined) }),
  allowPromote: process.env.INLOOP_ALLOW_PROMOTE === '1',
});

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
    } else if (msg.method === 'tts:done') {
      shellTts?.done(params[0]);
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
rl.on('close', () => {
  service.shutdown();
  setTimeout(() => process.exit(0), 1500).unref();
});
line({ ready: { protocol: PROTOCOL } });
