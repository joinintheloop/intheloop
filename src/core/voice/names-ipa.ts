import {
  type Accent,
  cmuLexicon,
  fromArpabet,
  G2P,
  Lexicon,
  type LexiconData,
  plural,
  SAID_RIGHT,
} from './g2p.js';

/**
 * The Mac voice's names layer, for the iPhone's own voice (ADR-143). Kokoro says a name that
 * misaki's dictionaries lack from CMUdict, and a few brands from `SAID_RIGHT`; the phone's
 * AVSpeechSynthesizer has its own lexicon and guesses those differently. So with each reply in
 * a phone meeting the Mac sends, for the names in it, how Kokoro says them as standard IPA, and
 * the phone hands that to Apple's voice (`AVSpeechSynthesisIPANotationAttribute`).
 *
 * Both accents go: the phone picks by its voice's language (en-US, or the rest).
 */

/** `fixed`: one of the hand fixes, said as a name in capitals too ("IKEA"), as on the Mac. */
export type NameIpa = { word: string; us: string; gb: string; fixed?: true };

/** misaki's one-letter diphthongs and a few others, as the IPA Apple's voices read. */
const IPA: Record<string, string> = {
  A: 'eɪ',
  I: 'aɪ',
  O: 'oʊ',
  Q: 'əʊ',
  W: 'aʊ',
  Y: 'ɔɪ',
  ʧ: 'tʃ',
  ʤ: 'dʒ',
  // Most of Apple's voices drop a flap outright (measured, ADR-143); a t they say, flapped.
  ɾ: 't',
  ᵻ: 'ɪ',
  ᵊ: 'ə',
};
// The length mark counts as part of its vowel: stress never lands between them.
const VOWEL = /[aeiouæɑɒɔəɛɜɪʊʌː]/;
const STRESS = /[ˈˌ]/;
/** The consonant clusters English starts a syllable with, in the IPA `toIpa` makes. */
const ONSETS = new Set([
  ...'pbtdkɡfvθðszʃʒhmnlɹjw',
  'tʃ',
  'dʒ',
  ...['p', 'b', 'k', 'ɡ', 'f', 's'].map((c) => `${c}l`),
  ...['p', 'b', 't', 'd', 'k', 'ɡ', 'f', 'θ', 'ʃ'].map((c) => `${c}ɹ`),
  ...['p', 'b', 'k', 'ɡ', 'f', 'v', 'm', 'h', 'n'].map((c) => `${c}j`),
  ...['t', 'd', 'k', 'ɡ', 's', 'θ'].map((c) => `${c}w`),
  ...['p', 't', 'k', 'm', 'n', 'f'].map((c) => `s${c}`),
  'spl',
  'spɹ',
  'stɹ',
  'skɹ',
  'skw',
  'skl',
  'spj',
  'stj',
  'skj',
]);

/**
 * Kokoro's phonemes as standard IPA. misaki marks stress on the vowel ("kɹˈOɡəɹ"); Apple's voices
 * read it at the start of the syllable ("ˈkɹoʊɡəɹ") and said the two differently, so the mark
 * moves ahead of the longest run of consonants before it that can start an English syllable
 * ("mɑɹkˈAz" → "mɑɹˈkeɪz", "stɹˈɪk" → "ˈstɹɪk"), and stays put when none can.
 */
export function toIpa(ps: string): string {
  const chars = [...ps].flatMap((c) => [...(IPA[c] ?? c)]);
  for (let i = 0; i < chars.length; i++) {
    if (!STRESS.test(chars[i]!)) continue;
    let start = i;
    while (start > 0 && !VOWEL.test(chars[start - 1]!) && !STRESS.test(chars[start - 1]!)) start--;
    let at = i;
    for (let j = start; j < i; j++)
      if (ONSETS.has(chars.slice(j, i).join(''))) {
        at = j;
        break;
      }
    if (at < i) {
      const [mark] = chars.splice(i, 1);
      chars.splice(at, 0, mark!);
    }
  }
  return chars.join('');
}

/** CMUdict's text as word → ARPAbet, first pronunciation only, as `cmuLexicon` reads it. */
export function cmuArpabet(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const at = line.indexOf(' ');
    if (at < 1) continue;
    const word = line.slice(0, at);
    if (!/^[a-z][a-z']*$/.test(word)) continue;
    out.set(
      word,
      line
        .slice(at + 1)
        .replace(/#.*$/, '')
        .trim(),
    );
  }
  return out;
}

/** A table entry's mark: Kokoro also takes the word's plural from this entry ("Krogers"). */
const PLURAL = '|s';

/**
 * The names Kokoro takes from CMUdict: every CMUdict word the American G2P resolves through its
 * names layer (not in misaki, not a known word with an ending, not an acronym), as ARPAbet,
 * marked when its plural goes through the names layer too. Built once from the same files
 * Kokoro loads, then only this table is kept (misaki's ~36 MB of maps go). It yields to the
 * event loop every few thousand words, since the service builds it mid-meeting.
 */
export async function namesTable(
  misaki: LexiconData[],
  cmuText: string,
): Promise<Map<string, string>> {
  const pause = () => new Promise<void>((r) => setImmediate(r));
  const arpa = cmuArpabet(cmuText);
  await pause();
  const lex = new Lexicon('us', ...misaki, SAID_RIGHT.us);
  await pause();
  const g = new G2P(lex, new Lexicon('us', cmuLexicon(cmuText, 'us')));
  await pause();
  const out = new Map<string, string>();
  let n = 0;
  for (const [w, pron] of arpa) {
    if (++n % 4000 === 0) await pause();
    if (g.fromNames(w) === undefined) continue;
    const many = `${w}s`;
    out.set(w, !arpa.has(many) && g.fromNames(many) !== undefined ? pron + PLURAL : pron);
  }
  return out;
}

const WORDS = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;

export class NamesIpa {
  constructor(private names: Map<string, string>) {}

  get size() {
    return this.names.size;
  }

  private ipa(lw: string): { us: string; gb: string } | undefined {
    const bare = lw.replace(/'/g, '');
    let entry = this.names.get(lw) ?? this.names.get(bare);
    let many = false;
    // "Krogers": the plural of a name, as Kokoro makes it from the singular.
    if (!entry && bare.length > 3 && bare.endsWith('s')) {
      const stem = this.names.get(bare.slice(0, -1));
      if (stem?.endsWith(PLURAL)) [entry, many] = [stem, true];
    }
    if (!entry) return undefined;
    const pron = entry.endsWith(PLURAL) ? entry.slice(0, -PLURAL.length) : entry;
    const as = (a: Accent) => {
      const ps = fromArpabet(pron, a);
      return ps && toIpa(many ? plural(ps, a) : ps);
    };
    const us = as('us');
    const gb = as('gb');
    return us && gb ? { us, gb } : undefined;
  }

  /**
   * The names in a sentence as the voice gets it (corrections already swapped in), each once,
   * as written without a possessive ("Kroger's" → "Kroger"), so the phone marks the bare word.
   */
  inText(text: string): NameIpa[] {
    const out: NameIpa[] = [];
    const seen = new Set<string>();
    for (const [token] of text.matchAll(WORDS)) {
      const word = token.replace(/['’]s$/i, '');
      const lw = word.toLowerCase().replace(/’/g, "'");
      if (seen.has(lw)) continue;
      seen.add(lw);
      // The hand fixes first: Kokoro finds them before its acronym check, so "IKEA" too.
      const fixed = SAID_RIGHT.us[lw];
      if (fixed) {
        out.push({ word, us: toIpa(fixed), gb: toIpa(SAID_RIGHT.gb[lw] ?? fixed), fixed: true });
        continue;
      }
      // An acronym stays letters, as Kokoro's G2P keeps it.
      if (isAcronym(word)) continue;
      const ipa = this.ipa(lw);
      if (ipa) out.push({ word, ...ipa });
    }
    return out;
  }
}

/** Kokoro's acronym rule: short and all capitals, or no vowels at all ("FAQ", "NYC"). */
export function isAcronym(word: string): boolean {
  const bare = word.replace(/['’]/g, '');
  return (
    (bare.length <= 5 && bare.length > 1 && bare === bare.toUpperCase()) || !/[aeiouy]/i.test(bare)
  );
}
