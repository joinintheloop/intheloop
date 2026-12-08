import { type ChildProcess, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import type { UiEvent } from '../app/shared/ipc.js';
import { type PhoneHub, phoneEvent } from './hub.js';
import { type PairedPhone, PHONE_PORT, phoneFor } from './pairing.js';
import type { PhoneEnvelope } from './protocol.js';
import { MAX_SPEECH_TEXT } from './voice.js';

export { phoneEvent };

/**
 * The companion phone's way into In the Loop on the same Wi-Fi (ADR-040). The Mac is the
 * server: the phone never calls a model, it calls the same service methods the Mac window does,
 * and every Claude call stays on the Mac and the person's own plan. This file only moves
 * envelopes; `PhoneHub` decides everything (allowlist, the command ledger, snapshots, events).
 *
 *   POST /v2/call                   a call envelope in, a result envelope out (always 200 once
 *                                   the hub has answered; `ok: false` carries the reason)
 *   GET  /v2/events                 Server-Sent Events, one envelope per `data:` line: first
 *                                   `hello`, then the home `snapshot`, then `events` batches
 *                                   and fresh home snapshots as things change
 *   GET  /v2/snapshot/home          a home snapshot envelope
 *   GET  /v2/snapshot/loop/<name>   one loop's snapshot envelope
 *   GET  /v2/snapshot/moodboards|catalog|settings, /v2/snapshot/board/<key|_account>  (ADR-067)
 *   GET  /v2/hello                  the hello envelope
 *   GET  /v2/stage?key=&part=       a JPEG of the stage at phone width (src/phone/stage.ts);
 *                                   without a key, what's on stage now
 *   GET  /v2/speech?text=           one sentence of Claude's reply in the Mac's voice (WAV),
 *                                   during a meeting on the phone (ADR-070); 404 when the Mac
 *                                   can't make it now, so the phone uses its own voice.
 *                                   `&voice=<id>`: the Voice lab's (ADR-073), that voice made
 *                                   fresh outside a meeting; 409 while one runs on the Mac
 *
 *   /v1/hello, /v1/call, /v1/events  DEPRECATED: the phase-0 proof of concept's shapes, kept
 *                                   until the iOS app has moved to v2. Remove after that.
 *
 * Auth is a per-phone bearer secret from pairing (pairing.ts), for every path. The bridge
 * advertises itself with Bonjour (`_inloop._tcp`) so the phone finds the Mac without typing an
 * address.
 */

/** v1 only (deprecated): what the proof of concept may ask for. v2 uses PHONE_METHODS. */
export const V1_METHODS = new Set([
  'projects:list',
  'projects:calendar',
  'work:list',
  'work:note',
  'join:info',
  'meeting:say',
  'meeting:answer',
  'meeting:leave',
  'meeting:speaking',
]);

export interface BridgeOptions {
  /** The service's own dispatcher (InLoopService.call), for v1 only. */
  call: (method: string, args: unknown[]) => Promise<unknown>;
  /** Everything v2 does goes through the hub. Without one, v2 paths answer 404. */
  hub?: PhoneHub;
  port?: number;
  /** Listen address. The PoC listens on the LAN; tests use 127.0.0.1. */
  host?: string;
  /** Advertise with Bonjour (off in tests). */
  advertise?: boolean;
  log?: (line: string) => void;
  /**
   * A paired phone reached the bridge (any authorised request). `device`: the name it gave in
   * an `X-InLoop-Device` header, percent-encoded, if any (the Mac app shows it in the list).
   */
  onSeen?: (phone: PairedPhone, device?: string) => void;
  /** An event stream opened or closed: which phones are connected changed. */
  onStreams?: () => void;
}

const MAX_BODY = 64 * 1024;
/** A v2 call may carry a moodboard picture (1.5 MB, as base64) and its envelope. */
const MAX_V2_BODY = 2_200_000;

export class PhoneBridge {
  private server?: Server;
  private bonjour?: ChildProcess;
  private streams = new Set<ServerResponse>();
  /** v2 streams, each with what unsubscribes it from the hub. */
  private v2Streams = new Map<ServerResponse, () => void>();
  /** Which phone each open stream (v1 or v2) belongs to. */
  private owners = new Map<ServerResponse, string>();
  private beat?: NodeJS.Timeout;
  port = 0;

  constructor(private opts: BridgeOptions) {}

  async start(): Promise<number> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((err: Error) => {
        this.opts.log?.(`[phone] ${err.message}`);
        if (!res.headersSent)
          json(res, 500, { error: { message: 'Something went wrong on the Mac.' } });
      });
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.opts.port ?? PHONE_PORT, this.opts.host ?? '0.0.0.0', () => resolve());
    });
    const addr = server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
    // Keeps idle event streams open through Wi-Fi power saving and proxies.
    this.beat = setInterval(() => {
      for (const s of [...this.streams, ...this.v2Streams.keys()]) s.write(': beat\n\n');
    }, 20_000);
    if (this.opts.advertise) this.advertise();
    this.opts.log?.(`[phone] listening on ${this.opts.host ?? '0.0.0.0'}:${this.port}`);
    return this.port;
  }

  /** Bonjour, through macOS's own `dns-sd`: no dependency, and it ends with the bridge. */
  private advertise(): void {
    const name = `In the Loop on ${hostname().replace(/\.local$/, '')}`;
    this.bonjour = spawn(
      'dns-sd',
      ['-R', name, '_inloop._tcp', 'local', String(this.port), 'v=1'],
      {
        stdio: 'ignore',
      },
    );
    this.bonjour.on('error', (err) => this.opts.log?.(`[phone] bonjour: ${err.message}`));
  }

  /** v1 (deprecated): every event the window gets goes to every connected v1 stream. */
  publish(e: UiEvent): void {
    const p = phoneEvent(e);
    if (!p || !this.streams.size) return;
    const data = `data: ${JSON.stringify(p)}\n\n`;
    for (const s of this.streams) s.write(data);
  }

  /** The paired phones with an event stream open now: connected, in the Mac app's words. */
  connected(): string[] {
    return [...new Set(this.owners.values())];
  }

  /** Ends a phone's open streams at once (it was unpaired: its secret no longer works). */
  drop(phoneId: string): void {
    for (const [res, id] of [...this.owners]) if (id === phoneId) res.end();
  }

  async stop(): Promise<void> {
    clearInterval(this.beat);
    this.bonjour?.kill();
    for (const s of this.streams) s.end();
    this.streams.clear();
    for (const [res, close] of this.v2Streams) {
      close();
      res.end();
    }
    this.v2Streams.clear();
    this.owners.clear();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const phone = phoneFor(bearer(req));
    if (!phone) {
      // A wrong secret looks like nothing is here.
      json(res, 401, { error: { message: 'Pair this phone with your Mac first.' } });
      return;
    }
    this.opts.onSeen?.(phone, deviceName(req.headers['x-inloop-device']));
    const path = (req.url ?? '').split('?')[0] ?? '';
    if (path.startsWith('/v2/')) {
      await this.handleV2(req, res, path, phone);
      return;
    }
    if (req.method === 'GET' && path === '/v1/hello') {
      json(res, 200, { mac: hostname().replace(/\.local$/, ''), phone: phone.name, protocol: 1 });
      return;
    }
    if (req.method === 'GET' && path === '/v1/events') {
      this.openStream(res, phone);
      return;
    }
    if (req.method === 'POST' && path === '/v1/call') {
      const body = await readBody(req);
      if (body === null) {
        json(res, 413, { error: { message: 'Too much at once.' } });
        return;
      }
      let msg: { method?: unknown; args?: unknown };
      try {
        msg = JSON.parse(body) as typeof msg;
      } catch {
        json(res, 400, { error: { message: 'Not JSON.' } });
        return;
      }
      const method = typeof msg.method === 'string' ? msg.method : '';
      if (!V1_METHODS.has(method)) {
        json(res, 403, { error: { message: `The phone can't do ${method || 'that'}.` } });
        return;
      }
      const args = Array.isArray(msg.args) ? msg.args : [];
      try {
        json(res, 200, { result: (await this.opts.call(method, args)) ?? null });
      } catch (err) {
        json(res, 200, { error: { message: (err as Error).message } });
      }
      return;
    }
    json(res, 404, { error: { message: 'No such thing.' } });
  }

  private async handleV2(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    phone: PairedPhone,
  ): Promise<void> {
    const hub = this.opts.hub;
    if (!hub) {
      json(res, 404, { error: { message: 'No such thing.' } });
      return;
    }
    if (req.method === 'POST' && path === '/v2/call') {
      const body = await readBody(req, MAX_V2_BODY);
      if (body === null) {
        json(res, 413, await hub.handle(null));
        return;
      }
      let raw: unknown = null;
      try {
        raw = JSON.parse(body);
      } catch {
        json(res, 400, await hub.handle(null));
        return;
      }
      json(res, 200, await hub.handle(raw, { lan: phone.id }));
      return;
    }
    if (req.method !== 'GET') {
      json(res, 404, { error: { message: 'No such thing.' } });
      return;
    }
    if (path === '/v2/events') {
      await this.openV2Stream(res, hub, phone);
      return;
    }
    if (path === '/v2/hello') {
      json(res, 200, hub.hello());
      return;
    }
    if (path === '/v2/stage') {
      const q = new URL(req.url ?? '', 'http://x').searchParams;
      const key = q.get('key') ?? undefined;
      const found = hub.stage(key, q.get('part') ?? undefined);
      if (!found) {
        json(res, 404, { error: { message: 'Nothing like that is on the stage.' } });
        return;
      }
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'content-length': String(found.part.jpeg.length),
        'x-stage-key': found.key,
        // A key names one picture forever; "what's on now" changes.
        'cache-control': key ? 'private, max-age=600' : 'no-store',
      });
      res.end(found.part.jpeg);
      return;
    }
    if (path === '/v2/speech') {
      const q = new URL(req.url ?? '', 'http://x').searchParams;
      const text = q.get('text') ?? '';
      if (!text.trim() || text.length > MAX_SPEECH_TEXT) {
        json(res, 400, { error: { message: 'One sentence at a time.' } });
        return;
      }
      const started = Date.now();
      // ADR-073: `voice=` is the Voice lab's: that voice, outside a meeting, made fresh.
      const voice = q.get('voice');
      const making = voice ? hub.labSpeech(text, voice) : hub.speech(text);
      if (making === 'busy' || making === 'unknown-voice') {
        json(res, making === 'busy' ? 409 : 404, {
          error: {
            message:
              making === 'busy'
                ? 'A meeting is running on your Mac. Try the voices after it.'
                : 'Your Mac doesn’t have that voice.',
          },
        });
        return;
      }
      const wav = making && (await making);
      if (!wav) {
        json(res, 404, { error: { message: 'Your Mac can’t make Claude’s voice right now.' } });
        return;
      }
      res.writeHead(200, {
        'content-type': 'audio/wav',
        'content-length': String(wav.length),
        // How long the phone waited on the Mac: 0 when it was made ahead (latency checks).
        'x-speech-ms': String(Date.now() - started),
        'cache-control': 'no-store',
      });
      res.end(wav);
      return;
    }
    if (path === '/v2/snapshot/home') {
      json(res, 200, await hub.snapshot('home'));
      return;
    }
    // ADR-067: the Moodboard, New loop and You tabs' snapshots, and one board (`_account`: the
    // account's own, a name no loop can have).
    const other = path.match(/^\/v2\/snapshot\/(moodboards|catalog|settings)$/);
    if (other) {
      try {
        json(res, 200, await hub.snapshot(other[1] as 'moodboards' | 'catalog' | 'settings'));
      } catch (err) {
        this.opts.log?.(`[phone] ${other[1]} snapshot: ${(err as Error).message}`);
        json(res, 404, { error: { message: 'Your Mac can’t show that yet.' } });
      }
      return;
    }
    const board = path.match(/^\/v2\/snapshot\/board\/([^/]+)$/);
    if (board) {
      try {
        // A bad escape (`%E0`) throws: inside the try, so it's the same 404 as an unknown board.
        const key = decodeURIComponent(board[1]!);
        json(
          res,
          200,
          // `_account` is outside loop names, so a loop called "account" keeps its own board.
          await hub.snapshot({ name: 'board', board: key === '_account' ? null : key }),
        );
      } catch (err) {
        this.opts.log?.(`[phone] board snapshot: ${(err as Error).message}`);
        json(res, 404, { error: { message: 'There’s no moodboard by that name on this Mac.' } });
      }
      return;
    }
    const loop = path.match(/^\/v2\/snapshot\/loop\/([^/]+)$/);
    if (loop) {
      try {
        json(res, 200, await hub.snapshot('loop', decodeURIComponent(loop[1]!)));
      } catch (err) {
        this.opts.log?.(`[phone] loop snapshot: ${(err as Error).message}`);
        json(res, 404, { error: { message: 'There’s no loop by that name on this Mac.' } });
      }
      return;
    }
    json(res, 404, { error: { message: 'No such thing.' } });
  }

  /**
   * One envelope per `data:` line. Hello and the home snapshot go first; anything the hub sends
   * meanwhile waits behind them, so the phone always sees them in that order.
   */
  private async openV2Stream(res: ServerResponse, hub: PhoneHub, phone: PairedPhone) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    const write = (env: PhoneEnvelope) => res.write(`data: ${JSON.stringify(env)}\n\n`);
    let held: PhoneEnvelope[] | undefined = [];
    const unsubscribe = hub.subscribe((env) => (held ? held.push(env) : write(env)));
    this.v2Streams.set(res, unsubscribe);
    this.track(res, phone);
    res.on('close', () => {
      unsubscribe();
      this.v2Streams.delete(res);
    });
    write(hub.hello());
    try {
      write(await hub.snapshot('home'));
    } catch (err) {
      this.opts.log?.(`[phone] home snapshot for ${phone.name}: ${(err as Error).message}`);
    }
    for (const env of held) write(env);
    held = undefined;
  }

  private openStream(res: ServerResponse, phone: PairedPhone): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(`: hello ${phone.name}\n\n`);
    this.streams.add(res);
    this.track(res, phone);
    res.on('close', () => this.streams.delete(res));
  }

  private track(res: ServerResponse, phone: PairedPhone): void {
    this.owners.set(res, phone.id);
    this.opts.onStreams?.();
    res.on('close', () => {
      this.owners.delete(res);
      this.opts.onStreams?.();
    });
  }
}

/** The phone's own name, percent-encoded in `X-InLoop-Device` (headers are Latin-1 only). */
export function deviceName(h: string | string[] | undefined): string | undefined {
  if (typeof h !== 'string') return undefined;
  let name: string;
  try {
    name = decodeURIComponent(h);
  } catch {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what's removed
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, 40) : undefined;
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Past the limit: keep draining, so the answer still reaches the phone, but keep nothing.
      if (size > max) over = true;
      else chunks.push(c);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
