/**
 * Errors as a person should read them (C1): one plain line for each kind of failure, with the
 * raw text kept for a Details disclosure. The window never shows "Error invoking remote method",
 * a stack, or a code like ECONNREFUSED on its own.
 */

export type ErrorKind =
  | 'offline'
  | 'sign-in'
  | 'billing'
  | 'outdated'
  | 'limit'
  | 'timeout'
  | 'permission'
  | 'missing'
  | 'said'
  | 'unknown';

export interface FriendlyError {
  kind: ErrorKind;
  /** The sentence to show. */
  line: string;
  /** The original message, for Details; empty when it says nothing more than the line. */
  details: string;
}

const LINES: Record<Exclude<ErrorKind, 'said' | 'unknown'>, string> = {
  offline: "Couldn't reach the internet. Check your connection and try again.",
  'sign-in': "Couldn't sign in to Claude. Check Settings › Claude account (⌘,).",
  billing:
    'Your Anthropic account is out of credit. Add some in the Anthropic Console, under Billing, then try again.',
  outdated:
    'Claude Code on this Mac is too old for this. Update it in Settings › Claude account (⌘,).',
  limit: 'Claude has reached its usage limit for now. Try again in a little while.',
  timeout: 'That took too long to answer. Try again.',
  permission: "In the Loop wasn't allowed to do that. Check Privacy & Security in System Settings.",
  missing: "Couldn't find that. It may have been moved or deleted.",
};

export const UNKNOWN_LINE = 'Something went wrong. Try again.';

/**
 * At the key field, when the key works but its account has no credit (B3): Anthropic's models
 * list answers 200 at a zero balance, so the key check asks for one token to find out.
 */
export const NO_CREDIT_KEY_LINE =
  'This key works, but its Anthropic account has no credit, so Claude can’t build or meet yet. Add some in the Anthropic Console, under Billing.';

/** Where credit is added. */
export const BILLING_URL = 'https://console.anthropic.com/settings/billing';

// Most specific first: a timed-out sign-in is a sign-in problem to fix, not a wait.
const RULES: [Exclude<ErrorKind, 'said' | 'unknown'>, RegExp][] = [
  // Before sign-in: a key with no credit is a valid key.
  ['billing', /credit balance|billing[ _-]?error|purchase credits/i],
  // Claude Code's own words when a model needs a newer one (ADR-148).
  ['outdated', /Claude Code [\d.]+ does not support|claude update\b/i],
  [
    'sign-in',
    /\b(401|403)\b|unauthori[sz]ed|invalid[ _-]?(x-)?api[ _-]?key|authentication|not (signed|logged) in|log ?in again|credentials?/i,
  ],
  [
    'limit',
    /\b(429|529)\b|rate[ _-]?limit|usage limit|hit your [\w ]{0,20}limit|limit reached|overloaded|quota|max[ _-]?budget/i,
  ],
  [
    'offline',
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|network|fetch failed|offline|socket hang up/i,
  ],
  ['timeout', /ETIMEDOUT|timed? ?out|didn.t answer in time/i],
  ['permission', /EACCES|EPERM|permission|not allowed/i],
  ['missing', /ENOENT|no such file|not found/i],
];

/** Electron's wrapper, and a leading "Error:" from a rethrow. */
export function stripWrapper(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^(\w*Error:\s*)+/, '')
    .trim();
}

/**
 * Already written for a person: one short sentence, starting with a capital and ending with a
 * full stop, with nothing that looks like code. The service throws many of these on purpose
 * ("About me is limited to 20,000 characters.").
 */
function isPlainSentence(s: string): boolean {
  return (
    s.length <= 180 &&
    /^[A-Z]/.test(s) &&
    /[.!?]$/.test(s) &&
    !/[{}<>[\]=`$\\]|\bE[A-Z]{3,}\b|\bat \S+:\d+|https?:|\/\w+\/|\b[a-z]+[A-Z]\w*\(|\n/.test(s)
  );
}

/** The plain line (and details) for any thrown value or error message. */
export function friendlyError(e: unknown, fallback = UNKNOWN_LINE): FriendlyError {
  const raw =
    typeof e === 'string'
      ? e
      : e instanceof Error
        ? e.message
        : e && typeof e === 'object' && 'message' in e && typeof e.message === 'string'
          ? e.message
          : '';
  const message = stripWrapper(raw);
  for (const [kind, re] of RULES) {
    if (re.test(message)) return { kind, line: LINES[kind], details: message };
  }
  if (isPlainSentence(message)) return { kind: 'said', line: message, details: '' };
  return { kind: 'unknown', line: fallback, details: message };
}
