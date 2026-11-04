import { execFile } from 'node:child_process';
import { hostOrigin, type OtherHostKind } from './hosts.js';

/**
 * The person's own keys for other hosts (ADR-101), in the macOS Keychain and nowhere else: never
 * config.json, a log, a trace or an error. The service reads and writes them with `security`,
 * the same way the bench reads the Gemini key (providers/gemini.ts), so a key saved in Settings
 * and one the bench uses are the same item.
 *
 * - Gemini: account `inloop`, service `inloop-gemini-api-key`.
 * - OpenAI-compatible: account = the server's host (`api.groq.com`), service
 *   `inloop-openai-compatible-api-key`. One key per server, so a key is only ever sent to the
 *   server it was saved for: switching from OpenAI to Groq never sends the OpenAI key to Groq.
 *
 * Writing goes through `security -i` on stdin, so the key is never in a process's arguments
 * (which any process of the same user can list).
 */

export interface KeyStore {
  get(service: string, account: string): Promise<string | undefined>;
  set(service: string, account: string, key: string): Promise<void>;
  delete(service: string, account: string): Promise<void>;
}

export const GEMINI_KEY_ITEM = { service: 'inloop-gemini-api-key', account: 'inloop' };
export const OPENAI_KEY_SERVICE = 'inloop-openai-compatible-api-key';

export function keyItem(
  kind: OtherHostKind,
  baseUrl?: string,
): { service: string; account: string } | undefined {
  if (kind === 'gemini') return GEMINI_KEY_ITEM;
  const origin = hostOrigin(baseUrl);
  return origin ? { service: OPENAI_KEY_SERVICE, account: origin } : undefined;
}

/** Printable, no spaces or quotes: every provider's keys look like this, and it's safe on stdin. */
export const KEY_SHAPE = /^[\x21\x23-\x5b\x5d-\x7e]{8,400}$/;

export const keychain: KeyStore = {
  get: (service, account) =>
    new Promise((resolve) => {
      if (process.platform !== 'darwin') return resolve(undefined);
      execFile(
        'security',
        ['find-generic-password', '-a', account, '-s', service, '-w'],
        { encoding: 'utf8', timeout: 5000 },
        (err, out) => resolve(err ? undefined : String(out).trim() || undefined),
      );
    }),
  set: (service, account, key) =>
    new Promise((resolve, reject) => {
      if (process.platform !== 'darwin') return reject(new Error('The Keychain is macOS only.'));
      if (!KEY_SHAPE.test(key)) return reject(new Error("That doesn't look like an API key."));
      if (!/^[\w.:-]+$/.test(account) || !/^[\w.-]+$/.test(service))
        return reject(new Error('Not a Keychain item name.'));
      const child = execFile('security', ['-i'], { timeout: 5000 }, (err) =>
        err ? reject(new Error("Couldn't save the key in the Keychain.")) : resolve(),
      );
      child.stdin?.end(`add-generic-password -U -a ${account} -s ${service} -w "${key}"\n`);
    }),
  delete: (service, account) =>
    new Promise((resolve) => {
      if (process.platform !== 'darwin') return resolve();
      execFile(
        'security',
        ['delete-generic-password', '-a', account, '-s', service],
        { timeout: 5000 },
        () => resolve(),
      );
    }),
};

/** For tests and throwaway homes: keys in memory. */
export function memoryKeys(): KeyStore & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    get: async (s, a) => items.get(`${s}/${a}`),
    set: async (s, a, k) => {
      if (!KEY_SHAPE.test(k)) throw new Error("That doesn't look like an API key.");
      items.set(`${s}/${a}`, k);
    },
    delete: async (s, a) => {
      items.delete(`${s}/${a}`);
    },
  };
}

/** The key for a host: its environment variable (bench and smoke runs), else the Keychain. */
export async function hostKey(
  kind: OtherHostKind,
  baseUrl: string | undefined,
  store: KeyStore = keychain,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const fromEnv = (
    kind === 'gemini' ? env.INLOOP_GEMINI_API_KEY : env.INLOOP_OPENAI_API_KEY
  )?.trim();
  if (fromEnv) return fromEnv;
  const item = keyItem(kind, baseUrl);
  return item ? store.get(item.service, item.account) : undefined;
}

/** "…a1b2", for Settings: enough to tell keys apart, never enough to use one. */
export function keyHint(key: string | undefined): string | undefined {
  return key && key.length >= 12 ? `…${key.slice(-4)}` : key ? '…' : undefined;
}
