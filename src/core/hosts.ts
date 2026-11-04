/**
 * More hosts (ADR-101): the meeting host can be someone other than Claude, on the person's own
 * key. Claude (Haiku, on their Claude login) is the default and needs nothing set up; this is
 * the catalog the Settings › Who hosts › More hosts area offers, and what each one is told.
 *
 * Two connections, for now:
 * - **Gemini**, Google's API with the person's own key.
 * - **OpenAI-compatible**, any Chat Completions server: OpenAI, OpenRouter, Groq, Mistral, or a
 *   local Ollama or LM Studio (which need no key). A preset only fills in the base URL.
 *
 * No Node imports: the renderer reads this too.
 */

export const HOST_KINDS = ['claude', 'gemini', 'openai-compatible'] as const;
export type HostKind = (typeof HOST_KINDS)[number];
export type OtherHostKind = Exclude<HostKind, 'claude'>;

export function isOtherHostKind(k: unknown): k is OtherHostKind {
  return k === 'gemini' || k === 'openai-compatible';
}

export interface HostPreset {
  id: string;
  name: string;
  baseUrl: string;
  /** Local servers take no key. */
  needsKey: boolean;
  /** Where to get a key, or how to start the server. */
  keyUrl?: string;
  /** A few model names to start from; any name the server knows works. */
  models: string[];
  /** Free tiers may train on what they're sent; a local server sends nothing anywhere. */
  where: string;
}

/** Flash-lite first: its free tier sustains a meeting; flash's free tier is 20 requests a day. */
export const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-pro-latest'];
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_KEY_URL = 'https://aistudio.google.com/apikey';

export const OPENAI_PRESETS: HostPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    needsKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-5-mini', 'gpt-5', 'gpt-4.1-mini'],
    where: 'OpenAI',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    needsKey: true,
    keyUrl: 'https://openrouter.ai/keys',
    models: ['openai/gpt-5-mini', 'google/gemini-3.5-flash', 'meta-llama/llama-4-maverick'],
    where: 'OpenRouter and the model maker it routes to',
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    needsKey: true,
    keyUrl: 'https://console.groq.com/keys',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    where: 'Groq',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    needsKey: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    models: ['mistral-medium-latest', 'mistral-small-latest'],
    where: 'Mistral',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    keyUrl: 'https://ollama.com/download',
    models: ['qwen3:8b', 'llama3.2', 'gpt-oss:20b'],
    where: 'Ollama, on this Mac',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    needsKey: false,
    keyUrl: 'https://lmstudio.ai',
    models: ['qwen3-8b', 'openai/gpt-oss-20b'],
    where: 'LM Studio, on this Mac',
  },
];

/** The preset a base URL is, if it's one of them. */
export function presetFor(baseUrl: string | undefined): HostPreset | undefined {
  const norm = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();
  return baseUrl ? OPENAI_PRESETS.find((p) => norm(p.baseUrl) === norm(baseUrl)) : undefined;
}

/** A server on this Mac: nothing leaves it, and it takes no key. */
export function isLocalUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const h = new URL(baseUrl).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

/**
 * A base URL we'll send a key to: http(s), and https unless it's on this Mac (a key over plain
 * http to another machine could be read on the way). Returns why not, or undefined.
 */
export function baseUrlProblem(baseUrl: string): string | undefined {
  let u: URL;
  try {
    u = new URL(baseUrl.trim());
  } catch {
    return "That isn't a web address (it should look like https://api.example.com/v1).";
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    return 'The address should start with https://.';
  if (u.protocol === 'http:' && !isLocalUrl(baseUrl))
    return 'Use https:// for a server that isn’t on this Mac.';
  if (u.username || u.password) return 'Leave the key out of the address; it has its own field.';
  return undefined;
}

/** Model names are short, plain identifiers (with a provider prefix or a tag at most). */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;

/**
 * What leaves the Mac with a third-party host (ADR-097's scoping, kept by ADR-101), in the words
 * Settings shows before the person turns one on. Consent is recorded against this text's
 * version, so a change here asks again.
 */
export const HOST_NOTICE_VERSION = 1;
export function hostNotice(
  where: string,
  local: boolean,
): { sends: string; keeps: string; training?: string } {
  return {
    sends: local
      ? `In a meeting, ${where} gets the loop's own files and what's said. It stays on this Mac.`
      : `In a meeting, ${where} gets the loop's own files and what's said.`,
    keeps: 'Not your About me, your memory, your other loops, or any picture or screen share.',
    ...(!local && {
      training:
        'Free tiers may use what they’re sent to train their models. Use a paid key for real work.',
    }),
  };
}

/** Servers that aren't a preset but have a better name than their address. */
const KNOWN_SERVERS: Record<string, string> = {
  'generativelanguage.googleapis.com': 'Google',
};

export function hostName(kind: HostKind, baseUrl?: string): string {
  if (kind === 'claude') return 'Claude';
  if (kind === 'gemini') return 'Gemini';
  const origin = hostOrigin(baseUrl);
  return (
    presetFor(baseUrl)?.name ?? (origin && KNOWN_SERVERS[origin]) ?? origin ?? 'OpenAI-compatible'
  );
}

/** The host part of a base URL ("api.groq.com"), for names and the Keychain. */
export function hostOrigin(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const u = new URL(baseUrl);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return undefined;
  }
}

/** What Settings › Who hosts shows (`hosts:get`). Keys never leave the service; only a hint. */
export interface HostsView {
  /** Who hosts the next meeting. */
  use: HostKind;
  /** The Claude model, when Claude hosts (Haiku or Sonnet, ADR-076). */
  claudeModel: string;
  gemini: HostConnectionView;
  openai: HostConnectionView & { baseUrl: string; preset?: string };
  /** Turned on but not usable now (no key, or the consent is out of date): Claude hosts. */
  problem?: string;
}

export interface HostConnectionView {
  kind: OtherHostKind;
  model: string;
  /** A key is saved (or none is needed, for a local server). */
  ready: boolean;
  needsKey: boolean;
  /** The key's last four characters, "…a1b2". */
  keyHint?: string;
  /** When they agreed to what leaves the Mac, for these settings. */
  consentAt?: string;
}

/** `hosts:test`'s answer: one short exchange with nothing of theirs in it. */
export interface HostTestResult {
  ok: boolean;
  /** Request sent → first words. */
  firstWordsMs?: number;
  totalMs?: number;
  reply?: string;
  /** In plain words. */
  error?: string;
}
