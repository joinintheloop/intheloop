import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { HostProviderError } from '../host-provider.js';
import type { InboxItem } from '../inbox.js';

/**
 * What the Gemini hosts share (ADR-097): the key, keeping it out of everything that's written
 * down, reading the API's errors, pacing requests to the free tier, and what a third-party host
 * may be sent.
 *
 * The key is the owner's free-tier key: `INLOOP_GEMINI_API_KEY`, else the Keychain (account
 * `inloop`, service `inloop-gemini-api-key`), the way the Mac shell keeps it. It's never logged,
 * traced or put in an error: `scrub` takes it out of anything that might echo a URL.
 */

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export async function geminiKey(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const fromEnv = env.INLOOP_GEMINI_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform !== 'darwin')
    throw new HostProviderError('refused', 'no Gemini key (INLOOP_GEMINI_API_KEY)');
  const key = await new Promise<string>((resolve) => {
    execFile(
      'security',
      ['find-generic-password', '-a', 'inloop', '-s', 'inloop-gemini-api-key', '-w'],
      { encoding: 'utf8', timeout: 5000 },
      (err, out) => resolve(err ? '' : String(out).trim()),
    );
  });
  if (!key)
    throw new HostProviderError('refused', 'no Gemini key in the Keychain (inloop-gemini-api-key)');
  return key;
}

/** Text with the key taken out (an error that echoes a URL, say). */
export function scrub(text: string, key: string): string {
  let out = key ? text.split(key).join('<key>') : text;
  // Anything shaped like a Google API key, in case another one turns up.
  out = out.replace(/AIza[0-9A-Za-z_-]{20,}/g, '<key>');
  return out;
}

/** A failed response as a provider error: what kind, and the quota a 429 names. */
export function httpError(
  status: number,
  body: string,
  key: string,
): HostProviderError & { quota?: string } {
  const flat = scrub(body, key).replace(/\s+/g, ' ');
  const quota =
    flat.match(/"quotaId":\s*"([^"]+)"/)?.[1] ??
    flat.match(/Quota exceeded for metric: ([^,"]+)/)?.[1]?.trim();
  const value = flat.match(/"quotaValue":\s*"(\d+)"/)?.[1];
  const kind =
    status === 429 ? 'rate' : status >= 500 ? 'server' : status === 0 ? 'network' : 'malformed';
  const message = flat.match(/"message":\s*"([^"]{0,300})/)?.[1] ?? flat.slice(0, 300);
  const e = new HostProviderError(kind, `${status} ${message}`, status) as HostProviderError & {
    quota?: string;
  };
  if (quota) e.quota = value ? `${quota}=${value}` : quota;
  return e;
}

/**
 * Paces requests to the free tier's per-minute limit: a request waits only when the last minute
 * is full, and the wait is reported (it's the free tier's latency, not the model's). A 429 is a
 * failed turn, never a retry storm.
 */
export class RateLimiter {
  private sent: number[] = [];
  constructor(
    readonly rpm: number,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}
  /** Room for `n` more requests within the minute right now. */
  room(): number {
    const t = this.now();
    this.sent = this.sent.filter((s) => t - s < 60_000);
    return Math.max(0, this.rpm - this.sent.length);
  }
  /** Waits until there's room for `n` requests (the bench calls it between turns). */
  async ready(n = 1): Promise<number> {
    const start = this.now();
    while (this.room() < Math.min(n, this.rpm)) {
      const oldest = this.sent[0]!;
      await this.sleep(Math.max(50, 60_000 - (this.now() - oldest) + 50));
    }
    return this.now() - start;
  }
  /** Takes a slot; resolves with how long it waited. */
  async take(): Promise<number> {
    const waited = await this.ready(1);
    this.sent.push(this.now());
    return waited;
  }
}

const limiters = new Map<string, RateLimiter>();
/**
 * One limiter per model in the process: the free tier counts a project's requests, not a
 * meeting's, so back-to-back meetings share the minute (the first bench run hit 429s with a
 * limiter per meeting).
 */
export function limiterFor(model: string, rpm: number): RateLimiter {
  const key = `${model}:${rpm}`;
  let l = limiters.get(key);
  if (!l) {
    l = new RateLimiter(rpm);
    limiters.set(key, l);
  }
  return l;
}

/** Server-sent events from a fetch body, one parsed JSON object per `data:` line. */
export async function* sseJson(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf('\n');
      if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
    }
  }
  const rest = buf.trim();
  if (rest.startsWith('data:')) yield JSON.parse(rest.slice(5));
}

/**
 * Added to the host's system prompt for a third-party model, which reads it differently from
 * Claude: its words are spoken, so no markdown and no narrating its own calls (both seen in the
 * spike: "show_segment: Calls the function…" read aloud; "I've put the memo on stage").
 */
export const THIRD_PARTY_HOST_NOTE = `

## For this host
- Everything you write is spoken aloud as it streams. Plain sentences only: no markdown, no lists, no headings, no emoji.
- Never write the name of a tool or describe a call you're making. Make the call; say only what the person should hear.
- Don't narrate the screen ("I've put the memo up"): show it and talk about it.
- When there's nothing worth saying (a quiet update, an app note that needs no reply), reply with nothing.
- You can't see pictures. If one matters, hand the question to Claude with look_into.`;

export const THIRD_PARTY_NOTE_HASH = createHash('sha256')
  .update(THIRD_PARTY_HOST_NOTE)
  .digest('hex')
  .slice(0, 12);

/**
 * An inbox item as a third-party host gets it: text only. Pictures (a screenshot, frames of a
 * live share) never leave the Mac for it, even on a test loop: a screen share shows a real
 * screen. The host is told one was sent.
 */
export function thirdPartyText(item: InboxItem): string {
  const pics = item.images?.length
    ? ` (${item.images.length === 1 ? 'a picture was' : `${item.images.length} pictures were`} sent with this; you can't see pictures)`
    : '';
  return `${item.prefix}${item.body}${pics}`;
}
