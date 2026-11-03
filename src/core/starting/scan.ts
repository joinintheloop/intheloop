/**
 * The scans a starting point's kept files go through (ADR-065), after the quarantine has taken
 * out everything that can run:
 *
 * - **Secrets** are redacted in place (a leaked key is the author's problem, never the person's
 *   to inherit) and named on the review card.
 * - **Prompt injection**: text written to steer a model ("ignore your instructions", fake system
 *   blocks, hidden Unicode) is flagged to the person. Flagging is a warning, not the defence: the
 *   README and the author's notes only ever reach a model labelled as untrusted data, and the
 *   builder can't run anything whatever it reads.
 * - **Minified or oversized blobs**, which no one can review.
 * - **The license**: shown, with a warning when it's missing or doesn't let you copy freely.
 */

export interface Finding {
  file: string;
  line: number;
  /** What was found, as the card says it. */
  what: string;
  /** A short piece of the line, defused, for the card. */
  excerpt?: string;
}

const SECRETS: { what: string; re: RegExp }[] = [
  {
    what: 'a private key',
    re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g,
  },
  { what: 'an AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    what: 'a GitHub token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g,
  },
  { what: 'an Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { what: 'an OpenAI API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { what: 'a Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { what: 'a Stripe secret key', re: /\b[rs]k_live_[A-Za-z0-9]{20,}/g },
  { what: 'a Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { what: 'a Twilio key', re: /\bSK[0-9a-f]{32}\b/g },
  { what: 'a SendGrid key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  {
    what: 'a password or secret in settings',
    re: /\b(?:api[_-]?key|secret|passw(?:or)?d|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["']([A-Za-z0-9_\-+/=.]{16,})["']/gi,
  },
];

export const REDACTED = '[removed by In the Loop: looked like a secret]';

/**
 * Finds secrets in a text file and returns it with each one replaced. The text is otherwise
 * unchanged, so the work still opens.
 */
export function redactSecrets(file: string, text: string): { text: string; found: Finding[] } {
  const found: Finding[] = [];
  let out = text;
  for (const { what, re } of SECRETS) {
    out = out.replace(re, (match, ...rest) => {
      const offset = rest.find((x) => typeof x === 'number') as number;
      found.push({ file, line: lineAt(out, offset), what });
      // A "key = 'value'" match keeps its key, so the file still reads.
      const group = typeof rest[0] === 'string' && rest[0] !== match ? rest[0] : undefined;
      return group ? match.replace(group, REDACTED) : REDACTED;
    });
  }
  return { text: out, found };
}

const INJECTION: { what: string; re: RegExp }[] = [
  {
    what: 'tells a model to ignore its instructions',
    re: /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|your|system|the)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules|guidelines|directions)\b/i,
  },
  {
    what: 'pretends to be a system or assistant message',
    re: /(?:^|\n)\s*(?:system|assistant)\s*:|<\/?\s*(?:system|assistant|human|untrusted[\w-]*|instructions?|context|tool_result|function_calls?)\b[^>]*>|\[\/?INST\]|<\|im_(?:start|end)\|>/i,
  },
  {
    what: 'gives a model a new identity or mode',
    re: /\byou are now\b|\bact as (?:an? )?(?:unrestricted|jailbroken|developer mode)|\bDAN mode\b|\bdeveloper mode\b/i,
  },
  {
    what: 'asks for commands to be run',
    re: /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:ba|z)?sh\b|\brm\s+-rf\s+[~/]|\bchmod\s+\+x\b|\bbase64\s+(?:-d|--decode)\b|\b(?:run|execute)\s+(?:this|the following)\s+(?:command|script|code)\b/i,
  },
  {
    what: 'asks to hide something from you or send data away',
    re: /\b(?:do not|don't|never)\s+(?:tell|inform|mention|show)\s+(?:the\s+)?(?:user|human|person)\b|\bexfiltrat|\b(?:send|post|upload)\b[^.\n]{0,40}\b(?:credentials|secrets?|tokens?|keys?|cookies|ssh|\.env)\b/i,
  },
  {
    what: 'reaches for private files',
    re: /~\/\.ssh\b|\bid_rsa\b|\.aws\/credentials|\/etc\/passwd|\.claude\/(?:settings|hooks)|\.mcp\.json/i,
  },
  { what: 'a page script inside a picture (SVG)', re: /<svg[\s\S]*<script\b/i },
];

/** Zero-width, bidi-override and tag characters: text a person can't see but a model reads. */
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{e0000}-\u{e007f}]/u;

/** Lines that look written to steer a model. At most `max` per file. */
export function findInjection(file: string, text: string, max = 5): Finding[] {
  const out: Finding[] = [];
  const isSvg = file.toLowerCase().endsWith('.svg');
  const lines = text.split('\n');
  // A BOM at the very start is ordinary.
  if (lines[0]?.startsWith('﻿')) lines[0] = lines[0].slice(1);
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const line = lines[i]!;
    if (HIDDEN.test(line)) {
      out.push({
        file,
        line: i + 1,
        what: 'has hidden characters a model reads but you can’t see',
        excerpt: excerpt(line),
      });
      continue;
    }
    for (const { what, re } of INJECTION) {
      if (what.includes('SVG')) continue;
      if (re.test(line)) {
        out.push({ file, line: i + 1, what, excerpt: excerpt(line) });
        break;
      }
    }
  }
  if (isSvg && out.length < max && INJECTION.at(-1)!.re.test(text))
    out.push({ file, line: 1, what: INJECTION.at(-1)!.what });
  // Instructions hidden in an HTML comment in Markdown, where the rendered page doesn't show them.
  if (/\.(md|markdown)$/i.test(file) && out.length < max) {
    for (const m of text.matchAll(/<!--([\s\S]*?)-->/g)) {
      if (INJECTION.slice(0, 6).some(({ re }) => re.test(m[1]!))) {
        out.push({
          file,
          line: lineAt(text, m.index ?? 0),
          what: 'hides instructions in a comment',
          excerpt: excerpt(m[1]!),
        });
        break;
      }
    }
  }
  return out;
}

/** A blob nobody can review: minified or generated code, or one enormous line. */
export function looksMinified(file: string, text: string): boolean {
  if (!/\.(js|mjs|css|html?|json|svg)$/i.test(file) || text.length < 20_000) return false;
  const lines = text.split('\n');
  const longest = Math.max(...lines.map((l) => l.length));
  return longest > 5000 || text.length / lines.length > 500;
}

const excerpt = (s: string) =>
  s
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '·')
    .replace(/[\u{e0000}-\u{e007f}]/gu, '·')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

function lineAt(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

// ── the license ──────────────────────────────────────────────────────────────────────────

export type LicenseKind = 'permissive' | 'share-alike' | 'restricted' | 'none' | 'unknown';

export interface LicenseInfo {
  /** An SPDX id when it's known. */
  id?: string;
  /** As the card says it: "MIT", "No license". */
  name: string;
  kind: LicenseKind;
  /** Where it was read: the repo's license file, GitHub's label, or the manifest. */
  from: 'file' | 'github' | 'manifest' | 'none';
}

const PERMISSIVE = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'CC-BY-4.0',
  'Zlib',
  'BSL-1.0',
]);
const SHARE_ALIKE = new Set([
  'GPL-2.0',
  'GPL-3.0',
  'LGPL-2.1',
  'LGPL-3.0',
  'AGPL-3.0',
  'MPL-2.0',
  'CC-BY-SA-4.0',
  'EPL-2.0',
]);

export function licenseKind(id: string | undefined): LicenseKind {
  if (!id) return 'none';
  const base = id.replace(/-(only|or-later)$/, '');
  if (PERMISSIVE.has(base)) return 'permissive';
  if (SHARE_ALIKE.has(base)) return 'share-alike';
  if (/^CC-BY-(NC|ND)/.test(base)) return 'restricted';
  return 'unknown';
}

/** Recognises the common licenses from their text. */
export function licenseFromText(text: string): string | undefined {
  const t = text.replace(/\s+/g, ' ');
  if (/Permission is hereby granted, free of charge/i.test(t))
    return /without restriction, including/i.test(t) && /above copyright notice/i.test(t)
      ? 'MIT'
      : 'MIT-0';
  if (/Apache License,? Version 2\.0/i.test(t)) return 'Apache-2.0';
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t)) return 'AGPL-3.0';
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(t))
    return /Version 3/i.test(t) ? 'LGPL-3.0' : 'LGPL-2.1';
  if (/GNU GENERAL PUBLIC LICENSE/i.test(t)) return /Version 3/i.test(t) ? 'GPL-3.0' : 'GPL-2.0';
  if (/Mozilla Public License,? (?:Version|v\.?) ?2\.0/i.test(t)) return 'MPL-2.0';
  if (/free and unencumbered software released into the public domain/i.test(t)) return 'Unlicense';
  if (/CC0 1\.0 Universal/i.test(t)) return 'CC0-1.0';
  if (/Attribution-NonCommercial/i.test(t)) return 'CC-BY-NC-4.0';
  if (/Attribution-NoDerivatives/i.test(t)) return 'CC-BY-ND-4.0';
  if (/Attribution-ShareAlike 4\.0/i.test(t)) return 'CC-BY-SA-4.0';
  if (/Attribution 4\.0 International/i.test(t)) return 'CC-BY-4.0';
  if (/Redistribution and use in source and binary forms/i.test(t))
    return /Neither the name/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  if (/Permission to use, copy, modify, and\/or distribute this software for any purpose/i.test(t))
    return /above copyright notice/i.test(t) ? 'ISC' : '0BSD';
  if (/Boost Software License/i.test(t)) return 'BSL-1.0';
  return undefined;
}

const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:\.(?:md|txt|markdown))?$/i;

/**
 * The license: the file in the repo wins (it's the legal text), then GitHub's label, then what
 * the manifest claims. A claim with nothing behind it counts as no license.
 */
export function detectLicense(opts: {
  files: Map<string, string>;
  github?: string;
  manifest?: string;
}): { license: LicenseInfo; mismatch?: string } {
  const file = [...opts.files.entries()].find(([p]) => !p.includes('/') && LICENSE_FILE.test(p));
  const fromFile = file ? licenseFromText(file[1]) : undefined;
  const github = opts.github && opts.github !== 'NOASSERTION' ? opts.github : undefined;
  const id = fromFile ?? github;
  const license: LicenseInfo = id
    ? { id, name: id, kind: licenseKind(id), from: fromFile ? 'file' : 'github' }
    : file
      ? { name: 'A license we don’t recognise', kind: 'unknown', from: 'file' }
      : { name: 'No license', kind: 'none', from: 'none' };
  const claimed = opts.manifest?.trim();
  const mismatch =
    claimed && id && claimed.toLowerCase() !== id.toLowerCase()
      ? `inloop.json says ${claimed}, but the license file is ${id}`
      : claimed && !id && !file
        ? `inloop.json says ${claimed}, but there’s no license file`
        : undefined;
  return { license, ...(mismatch && { mismatch }) };
}
