/**
 * Hides secrets before anything read from the person's past work reaches a model (ADR-064).
 * Errs towards hiding: a summary loses nothing when a long token becomes `[hidden]`, and a key
 * that slipped through can't be taken back. Each pattern replaces the secret, never the words
 * around it, so the note still reads ("the Stripe key is [hidden]").
 */

export const HIDDEN = '[hidden]';

/** Known key shapes, matched anywhere in the text. */
const TOKENS: RegExp[] = [
  // Anthropic, OpenAI and most `sk-` keys (sk-ant-…, sk-proj-…, sk-…).
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  // Stripe live and test keys, restricted keys, webhook secrets.
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  // GitHub tokens.
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // Slack tokens and webhooks.
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /https:\/\/hooks\.slack\.com\/[^\s"')]+/g,
  // AWS access key ids.
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  // Google API keys and OAuth client secrets.
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bGOCSPX-[A-Za-z0-9_-]{20,}/g,
  // JSON web tokens.
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // npm, Hugging Face, Twilio, SendGrid, Mailgun, Shopify, Vercel, Supabase, Cloudflare-style.
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  /\bkey-[a-f0-9]{32}\b/g,
  /\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}\b/g,
  /\bsbp_[a-f0-9]{40}\b/g,
  // `Bearer <token>` and `Basic <token>` in a header or a curl line.
  /\b(?<=(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{16,}/g,
  // A password in a URL: scheme://user:password@host.
  /(?<=[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(?=@)/gi,
];

/** A whole private key block. */
const KEY_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/**
 * `.env`-style lines whose name says secret: `STRIPE_SECRET=…`, `export API_KEY="…"`,
 * `password: hunter2`, `"apiKey": "…"`. The value goes, the name stays. The keyword has to end
 * its word part, so `keyboard` and `author` aren't secrets.
 */
const NAMED =
  /((?:^|[\s{,;])(?:export\s+)?["']?[A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d|pwd|passphrase|credentials?|auth|cookie|dsn|conn(?:ection)?_?str(?:ing)?)s?(?![a-z])[A-Za-z0-9_.-]*["']?\s*)([:=])(\s*)(?:"((?:[^"\\\n]|\\.){1,400})"|'((?:[^'\\\n]|\\.){1,400})'|([^\s"',;}]{6,}))/gim;

/**
 * A long run of letters and digits with no spaces, mixed case or digits in it, is most likely a
 * key nobody named. 32+ characters: commit hashes (40 hex) go too, which costs a summary nothing.
 */
const OPAQUE = /\b(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[A-Za-z])[A-Za-z0-9_+/=-]{32,}\b/g;

export interface Redacted {
  text: string;
  /** How many secrets were hidden. */
  hidden: number;
}

export function redactSecrets(input: string): Redacted {
  let hidden = 0;
  const count = () => {
    hidden++;
    return HIDDEN;
  };
  let text = input.replace(KEY_BLOCK, count);
  for (const re of TOKENS) text = text.replace(re, count);
  text = text.replace(
    NAMED,
    (
      m,
      lead: string,
      sep: string,
      gap: string,
      dq: string | undefined,
      sq: string | undefined,
      bare: string | undefined,
    ) => {
      // A quoted value goes whole, spaces and all ("correct horse battery staple").
      const quoted = dq ?? sq;
      const q = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
      const value = quoted ?? bare ?? '';
      if (!value.trim() || value.includes(HIDDEN)) return m;
      // Words that only describe a setting, not a value: `auth: required`, `token = none`.
      if (
        /^(?:true|false|null|none|required|optional|undefined|string|number|yes|no)$/i.test(value)
      )
        return m;
      // `name: words` is often prose ("Key: call Bob first"); only a value that looks like a
      // secret goes. `NAME=value` and a quoted value are settings, and go whatever they look like.
      if (sep === ':' && !q && !/\d/.test(value) && value.length < 16) return m;
      hidden++;
      return `${lead}${sep}${gap}${q}${HIDDEN}${q}`;
    },
  );
  text = text.replace(OPAQUE, (m) => (m.includes(HIDDEN) ? m : count()));
  return { text, hidden };
}

/**
 * Lines that name a password, PIN or account number are hidden whole. The redactor knows the
 * shapes of keys and tokens, not "my password is correct horse", and a pasted profile is prose.
 */
export function hidePrivate(text: string): string {
  const PRIVATE =
    /\b(passwords?|passcodes?|passphrases?|social security|account numbers?|card numbers?|routing numbers?|sort codes?)\b/i;
  const SHOUTED = /\b(PINs?|SSN|IBAN)\b/; // as capitals only: "pins" on a moodboard are fine
  return text
    .split('\n')
    .map((l) =>
      PRIVATE.test(l) || SHOUTED.test(l) ? `${l.match(/^\s*(?:[-*]\s+)?/)?.[0] ?? ''}${HIDDEN}` : l,
    )
    .join('\n');
}
