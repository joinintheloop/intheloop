import { type Config, ConfigSchema } from './config.js';
import { hostKey, KEY_SHAPE, type KeyStore, keyHint, keyItem } from './host-keys.js';
import {
  baseUrlProblem,
  DEFAULT_GEMINI_MODEL,
  type HostKind,
  type HostsView,
  type HostTestResult,
  isLocalUrl,
  isOtherHostKind,
  MODEL_NAME,
  OPENAI_PRESETS,
  type OtherHostKind,
  presetFor,
} from './hosts.js';
import { consentKey, settingsHost } from './meeting/host-provider.js';
import { probeGemini } from './meeting/providers/gemini-text.js';
import { probeOpenAICompat } from './meeting/providers/openai-compat.js';

/**
 * Settings › Who hosts › More hosts (ADR-101), for the service: what's set, changing it, keys
 * and the Test. Everything here checks what it's given, as every service method does: the
 * window is trusted no more than a phone.
 */

type Raw = Record<string, Record<string, unknown> | undefined>;

const DEFAULT_OPENAI_URL = OPENAI_PRESETS[0]!.baseUrl;

export async function hostsView(
  config: Config,
  keys: KeyStore,
  env = process.env,
): Promise<HostsView> {
  const h = config.hosts;
  const geminiKey = await hostKey('gemini', undefined, keys, env);
  const baseUrl = h.openai.baseUrl ?? DEFAULT_OPENAI_URL;
  const local = isLocalUrl(baseUrl);
  const openaiKey = local ? undefined : await hostKey('openai-compatible', baseUrl, keys, env);
  const s = settingsHost(config);
  const consented = (kind: OtherHostKind) =>
    kind === 'gemini'
      ? h.gemini.consentFor === consentKey('gemini')
      : h.openai.consentFor === consentKey('openai-compatible', baseUrl);
  const preset = presetFor(baseUrl);
  const use = s && !('problem' in s) ? h.use : 'claude';
  const keyless =
    (use === 'gemini' && !geminiKey) || (use === 'openai-compatible' && !local && !openaiKey);
  const problem =
    s && 'problem' in s
      ? `${s.problem[0]?.toUpperCase()}${s.problem.slice(1)}. Claude hosts until then.`
      : keyless
        ? 'No key is saved for it, so Claude hosts until there is one.'
        : undefined;
  return {
    use,
    claudeModel: config.models.host,
    gemini: {
      kind: 'gemini',
      model: h.gemini.model ?? DEFAULT_GEMINI_MODEL,
      ready: Boolean(geminiKey),
      needsKey: true,
      ...(keyHint(geminiKey) && { keyHint: keyHint(geminiKey) }),
      ...(consented('gemini') && h.gemini.consentAt && { consentAt: h.gemini.consentAt }),
    },
    openai: {
      kind: 'openai-compatible',
      baseUrl,
      ...(preset && { preset: preset.id }),
      model: h.openai.model ?? (h.openai.baseUrl ? '' : (OPENAI_PRESETS[0]!.models[0] ?? '')),
      ready: local || Boolean(openaiKey),
      needsKey: !local,
      ...(keyHint(openaiKey) && { keyHint: keyHint(openaiKey) }),
      ...(consented('openai-compatible') &&
        h.openai.consentAt && { consentAt: h.openai.consentAt }),
    },
    ...(problem && { problem }),
  };
}

export interface HostsChange {
  kind: OtherHostKind;
  model?: string;
  baseUrl?: string;
}

/** Checks a `hosts:set` from the window. */
export function parseHostsChange(a: unknown): HostsChange {
  const p = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
  if (!isOtherHostKind(p.kind)) throw new Error('not a host');
  const out: HostsChange = { kind: p.kind };
  if (p.model !== undefined) {
    const m = typeof p.model === 'string' ? p.model.trim() : '';
    if (!MODEL_NAME.test(m)) throw new Error("That isn't a model name.");
    out.model = m;
  }
  if (p.baseUrl !== undefined) {
    if (p.kind !== 'openai-compatible')
      throw new Error('Only an OpenAI-compatible host has an address.');
    const u = typeof p.baseUrl === 'string' ? p.baseUrl.trim().replace(/\/+$/, '') : '';
    const problem = baseUrlProblem(u);
    if (problem) throw new Error(problem);
    out.baseUrl = u;
  }
  return out;
}

/**
 * Saves a host's model or address. A new address for the host in use is a new server: it goes
 * back to Claude until the person agrees to that server (its key is its own, too).
 */
export function applyHostsChange(raw: Raw, c: HostsChange): void {
  const hosts = { ...((raw.hosts as Record<string, unknown> | undefined) ?? {}) };
  const slot = c.kind === 'gemini' ? 'gemini' : 'openai';
  const cur = { ...((hosts[slot] as Record<string, unknown> | undefined) ?? {}) };
  if (c.model !== undefined) cur.model = c.model;
  if (c.baseUrl !== undefined) {
    const before = consentKey('openai-compatible', (cur.baseUrl as string) ?? DEFAULT_OPENAI_URL);
    cur.baseUrl = c.baseUrl;
    if (consentKey('openai-compatible', c.baseUrl) !== before && hosts.use === 'openai-compatible')
      hosts.use = 'claude';
  }
  hosts[slot] = cur;
  raw.hosts = hosts;
}

/**
 * Who hosts from the next meeting. Another host needs the person's agreement to what leaves the
 * Mac (the notice Settings shows): it's recorded with the notice's version and the server, and
 * `settingsHost` checks it when each meeting starts.
 */
export function applyHostUse(raw: Raw, kind: HostKind, consent: boolean, now = new Date()): void {
  const hosts = { ...((raw.hosts as Record<string, unknown> | undefined) ?? {}) };
  if (kind === 'claude') {
    hosts.use = 'claude';
    raw.hosts = hosts;
    return;
  }
  if (!isOtherHostKind(kind)) throw new Error('not a host');
  if (consent !== true) throw new Error('Agree to what leaves your Mac first.');
  const slot = kind === 'gemini' ? 'gemini' : 'openai';
  const cur = { ...((hosts[slot] as Record<string, unknown> | undefined) ?? {}) };
  if (kind === 'gemini') cur.model ??= DEFAULT_GEMINI_MODEL;
  else {
    cur.baseUrl ??= DEFAULT_OPENAI_URL;
    if (!cur.model) throw new Error('Name the model first.');
  }
  cur.consentAt = now.toISOString();
  cur.consentFor = consentKey(kind, cur.baseUrl as string | undefined);
  hosts[slot] = cur;
  hosts.use = kind;
  raw.hosts = hosts;
  // What was written must read back as usable, or it isn't saved as such.
  const check = settingsHost(ConfigSchema.parse(raw));
  if (!check || 'problem' in check) throw new Error(check?.problem ?? "Couldn't turn it on.");
}

/** Saves or forgets a key, for the host's current server. */
export async function setHostKey(keys: KeyStore, config: Config, a: unknown): Promise<void> {
  const p = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
  if (!isOtherHostKind(p.kind)) throw new Error('not a host');
  const baseUrl =
    p.kind === 'openai-compatible'
      ? (config.hosts.openai.baseUrl ?? DEFAULT_OPENAI_URL)
      : undefined;
  const item = keyItem(p.kind, baseUrl);
  if (!item) throw new Error('Set the address first.');
  if (p.key === null) return keys.delete(item.service, item.account);
  const key = typeof p.key === 'string' ? p.key.trim() : '';
  if (!KEY_SHAPE.test(key)) throw new Error("That doesn't look like an API key.");
  await keys.set(item.service, item.account, key);
}

/** One short exchange with the host as set (or as typed, before it's saved). */
export async function testHost(
  keys: KeyStore,
  config: Config,
  a: unknown,
  o: { fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {},
): Promise<HostTestResult> {
  const c = parseHostsChange(a);
  if (c.kind === 'gemini') {
    const model = c.model ?? config.hosts.gemini.model ?? DEFAULT_GEMINI_MODEL;
    const key = await hostKey('gemini', undefined, keys, o.env);
    if (!key) return { ok: false, error: 'Add your Gemini key first.' };
    return probeGemini({ model, key, ...(o.fetch && { fetch: o.fetch }) });
  }
  const baseUrl = c.baseUrl ?? config.hosts.openai.baseUrl ?? DEFAULT_OPENAI_URL;
  const model = c.model ?? config.hosts.openai.model;
  if (!model) return { ok: false, error: 'Name the model first.' };
  const key = isLocalUrl(baseUrl)
    ? undefined
    : await hostKey('openai-compatible', baseUrl, keys, o.env);
  if (!key && !isLocalUrl(baseUrl)) return { ok: false, error: 'Add your key first.' };
  return probeOpenAICompat({
    baseUrl,
    model,
    ...(key && { key }),
    ...(o.fetch && { fetch: o.fetch }),
  });
}
