import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpeakOptions, TextToSpeech } from './providers.js';

/**
 * How Claude's voice says a word, as the person corrected it ("it's pronounced…"). ADR-111.
 *
 * Only the sound changes. The transcript, the captions, the chat and everything Claude writes
 * keep the word as it's spelled: the swap happens on the text handed to the voice, nowhere
 * else. One list for the whole account, in `<home>/pronunciations.json`, so a name corrected in
 * one loop is right in all of them.
 */

export interface SayAs {
  /** The word or name as it's written: "Julianne". */
  word: string;
  /** How it should sound, in words or syllables the voice reads: "Julian", "KROH-ger". */
  like: string;
  at: string;
}

export const SAY_AS_FILE = 'pronunciations.json';
export const SAY_AS_MAX = 200;
const WORD_MAX = 60;
const LIKE_MAX = 80;

const tidy = (s: unknown, max: number): string =>
  typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** A written word: letters, digits, spaces and the marks names carry. */
const WORD_OK = /^[\p{L}\p{N}][\p{L}\p{N} .'’&-]*$/u;
/** How it sounds: letters and the marks a respelling uses. Nothing a voice could take as markup. */
const LIKE_OK = /^[\p{L}][\p{L} '’-]*$/u;

export type SayAsVerdict = { ok: true; entry: SayAs } | { ok: false; reason: string };

export function checkSayAs(
  word: unknown,
  like: unknown,
  at = new Date().toISOString(),
): SayAsVerdict {
  const w = tidy(word, WORD_MAX);
  const l = tidy(like, LIKE_MAX);
  if (!w || !WORD_OK.test(w))
    return { ok: false, reason: 'Give the word or name as it’s written.' };
  if (!l || !LIKE_OK.test(l))
    return {
      ok: false,
      reason: 'Write how it sounds in plain letters, like “Julie-Ann” or “KROH-ger”.',
    };
  return { ok: true, entry: { word: w, like: l, at } };
}

function parse(raw: unknown): SayAs[] {
  if (!Array.isArray(raw)) return [];
  const out: SayAs[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const e = r as Partial<SayAs> | null;
    const v = checkSayAs(e?.word, e?.like, typeof e?.at === 'string' ? e.at : undefined);
    if (!v.ok || seen.has(v.entry.word.toLowerCase())) continue;
    seen.add(v.entry.word.toLowerCase());
    out.push(v.entry);
    if (out.length >= SAY_AS_MAX) break;
  }
  return out;
}

/** The corrections, oldest first. A missing or damaged file is no corrections. */
export function readSayAs(home: string): SayAs[] {
  try {
    return parse(JSON.parse(readFileSync(join(home, SAY_AS_FILE), 'utf8')));
  } catch {
    return [];
  }
}

function save(home: string, entries: SayAs[]): void {
  const path = join(home, SAY_AS_FILE);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(entries, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** Adds a correction, or replaces the one for the same word (case ignored). */
export function setSayAs(home: string, word: unknown, like: unknown, at?: string): SayAsVerdict {
  const v = checkSayAs(word, like, at);
  if (!v.ok) return v;
  const rest = readSayAs(home).filter((e) => e.word.toLowerCase() !== v.entry.word.toLowerCase());
  if (rest.length >= SAY_AS_MAX)
    return { ok: false, reason: 'That’s the most corrections it keeps. Remove one first.' };
  save(home, [...rest, v.entry]);
  return v;
}

/** Removes a word's correction. True when there was one. */
export function removeSayAs(home: string, word: unknown): boolean {
  const w = tidy(word, WORD_MAX).toLowerCase();
  const have = readSayAs(home);
  const left = have.filter((e) => e.word.toLowerCase() !== w);
  if (left.length === have.length) return false;
  save(home, left);
  return true;
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` as the voice should read it: each corrected word swapped for how it sounds. Whole words
 * only, any capitals, with its "'s" kept ("Julianne's" → "Julian's"). Longer words first, so
 * "Harvard Market" wins over "Harvard".
 */
export function applySayAs(text: string, entries: SayAs[]): string {
  if (!entries.length || !text) return text;
  // One pass over the text, so a correction never lands inside another's replacement.
  const byLength = [...entries].sort((a, b) => b.word.length - a.word.length);
  const key = (w: string) => w.toLowerCase().replace(/’/g, "'");
  const like = new Map(byLength.map((e) => [key(e.word), e.like]));
  const words = byLength.map((e) => literal(e.word).replace(/['’]/g, "['’]")).join('|');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?=(?:['’]s)?(?![\\p{L}\\p{N}]))`, 'giu');
  return text.replace(re, (m) => like.get(key(m)) ?? m);
}

/** Reads the file again only when it changed: this runs for every sentence spoken. */
export function sayAsReader(home: string): () => SayAs[] {
  let stamp = '';
  let cached: SayAs[] = [];
  return () => {
    const path = join(home, SAY_AS_FILE);
    // Time and size: two saves in the same millisecond still differ.
    let now = 'none';
    try {
      if (existsSync(path)) {
        const st = statSync(path);
        now = `${st.mtimeMs}:${st.size}`;
      }
    } catch {
      now = 'none';
    }
    if (now !== stamp) {
      stamp = now;
      cached = now === 'none' ? [] : readSayAs(home);
    }
    return cached;
  };
}

/**
 * A voice that says corrected words the corrected way. It wraps any voice (the natural one, the
 * Mac's), so the swap is in one place and what's shown never passes through it.
 */
export class SaidRight implements TextToSpeech {
  constructor(
    private inner: TextToSpeech,
    private entries: () => SayAs[],
  ) {}
  speak(text: string, signal?: AbortSignal, opts?: SpeakOptions): Promise<void> {
    return this.inner.speak(applySayAs(text, this.entries()), signal, opts);
  }
  prepare(text: string, opts?: SpeakOptions): void {
    this.inner.prepare?.(applySayAs(text, this.entries()), opts);
  }
  discard(): void {
    this.inner.discard?.();
  }
}
