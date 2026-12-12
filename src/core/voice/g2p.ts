/**
 * Text to Kokoro's phonemes, without eSpeak NG (GPL-3.0; ADR-020). Words come from misaki's
 * dictionaries (Apache-2.0), which use the phoneme set Kokoro v1.0 was trained on. The suffix
 * rules follow misaki's `en.py`. Numbers are spelled out here, and a word in no dictionary gets
 * simple spelling rules, so an odd name still comes out close.
 */

export type Accent = 'us' | 'gb';

/** A word's phonemes; a few words differ by part of speech, and we take the default. */
export type LexiconData = Record<string, string | Record<string, string | null> | null>;

export class Lexicon {
  private words = new Map<string, string>();
  constructor(
    readonly accent: Accent,
    ...layers: LexiconData[]
  ) {
    // Later layers win (misaki: silver, then gold).
    for (const layer of layers)
      for (const [w, v] of Object.entries(layer)) {
        const ps = typeof v === 'string' ? v : (v?.DEFAULT ?? null);
        if (ps) this.words.set(w, ps);
      }
  }
  get(w: string): string | undefined {
    return this.words.get(w);
  }
  get size() {
    return this.words.size;
  }
}

const VOWELS = new Set('AIOQWYaiuæɑɒɔəɛɜɪʊʌᵻ');
// Where American English flaps a t between vowels ("waited" → wˈAɾᵻd).
const US_TAUS = new Set('AIOWYiuæɑəɛɪɹʊʌ');
const PRIMARY = 'ˈ';
const SECONDARY = 'ˌ';

/** Every character Kokoro's tokenizer keeps; anything else is silently dropped by it. */
export const KOKORO_VOCAB = new Set(
  ' !"$(),.:;?AIOQSTWYabcdefhijklmnopqrstuvwxyzæçðøŋœɐɑɒɔɕɖəɚɛɜɟɡɣɤɥɨɪɯɰɲɳɴɸɹɻɽɾʁʂʃʈʊʋʌʎʒʔʝʣʤʥʦʧʨʰʲˈˌːβθχᵊᵝᵻ—“”…',
);

// ---------- Numbers ----------

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'];

export function numberWords(n: number): string {
  if (!Number.isFinite(n) || n >= 1e15) return String(n).split('').map(digitWord).join(' ');
  if (n < 0) return `minus ${numberWords(-n)}`;
  n = Math.floor(n);
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : '');
  if (n < 1000)
    return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`;
  const parts: string[] = [];
  for (let i = 0; n > 0; i++, n = Math.floor(n / 1000)) {
    const chunk = n % 1000;
    if (chunk) parts.unshift(`${numberWords(chunk)}${SCALES[i] ? ` ${SCALES[i]}` : ''}`);
  }
  return parts.join(' ');
}

const digitWord = (d: string) => (/\d/.test(d) ? ONES[Number(d)]! : d);

/** "twenty one" → "twenty first". */
export function ordinalWords(n: number): string {
  const words = numberWords(n).split(' ');
  const last = words.pop()!;
  const irregular: Record<string, string> = {
    one: 'first',
    two: 'second',
    three: 'third',
    five: 'fifth',
    eight: 'eighth',
    nine: 'ninth',
    twelve: 'twelfth',
  };
  const ord = irregular[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return [...words, ord].join(' ');
}

/** 1990 → "nineteen ninety", 2005 → "two thousand five", 1900 → "nineteen hundred". */
function yearWords(y: number): string {
  if (y < 1100 || y >= 10000 || (y % 1000 < 10 && y >= 2000)) return numberWords(y);
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (lo === 0) return `${numberWords(hi)} hundred`;
  return `${numberWords(hi)} ${lo < 10 ? `oh ${ONES[lo]}` : numberWords(lo)}`;
}

/**
 * Spells out what a voice can't read as letters: money, times, percentages, ordinals, years
 * and plain numbers. Kokoro-js's normalisation (Apache-2.0) is the model for the first steps.
 */
export function normalize(text: string): string {
  return (
    text
      .replace(/[‘’]/g, "'")
      .replace(/[«»]/g, '"')
      .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
      .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
      .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
      .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Missus')
      .replace(/\betc\.(?! [A-Z])/gi, 'etc')
      .replace(/(?<=\d),(?=\d{3}\b)/g, '')
      // A minus sign before a number (not a range: that needs a digit before it)
      .replace(/(^|[\s(])[-−](?=\d)/g, '$1minus ')
      // Web addresses: thriftallday.com → thriftallday dot com
      .replace(/(?<=[a-z0-9])\.(?=(?:com|org|net|io|dev|app|ai|co|uk|us)\b)/gi, ' dot ')
      // Money: $12, $12.50, £3
      .replace(/([$£])(\d+)(?:\.(\d{1,2}))?\b/g, (_, sym: string, whole: string, frac?: string) => {
        const [unit, units, sub, subs] =
          sym === '$'
            ? ['dollar', 'dollars', 'cent', 'cents']
            : ['pound', 'pounds', 'penny', 'pence'];
        const w = Number(whole);
        const c = frac ? Number(frac.padEnd(2, '0')) : 0;
        const main = `${numberWords(w)} ${w === 1 ? unit : units}`;
        return c ? `${main} and ${numberWords(c)} ${c === 1 ? sub : subs}` : main;
      })
      // Times: 3:30, 3:05, 3:00, with am/pm
      .replace(
        /\b(1[0-2]|0?[1-9]):([0-5]\d)(?:\s?([ap])\.?m\.?\b)?/gi,
        (_, h: string, m: string, ap?: string) => {
          const mm = Number(m);
          const said = `${numberWords(Number(h))} ${mm === 0 ? (ap ? '' : "o'clock") : mm < 10 ? `oh ${ONES[mm]}` : numberWords(mm)}`;
          return `${said.trim()}${ap ? ` ${ap.toUpperCase()}M` : ''}`;
        },
      )
      .replace(
        /\b(\d+)(?:\.(\d+))?\s?%/g,
        (_, n: string, d?: string) =>
          `${numberWords(Number(n))}${d ? ` point ${d.split('').map(digitWord).join(' ')}` : ''} percent`,
      )
      // An hour with am/pm and no minutes: 7am, 7 p.m.
      .replace(
        /\b(1[0-2]|0?[1-9])\s?([ap])\.?m\b\.?/gi,
        (_, h: string, ap: string) => `${numberWords(Number(h))} ${ap.toUpperCase()}M`,
      )
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, n: string) => ordinalWords(Number(n)))
      // Ranges: 5-10 → 5 to 10
      .replace(/(?<=\d)\s?[-–]\s?(?=\d)/g, ' to ')
      // Other hyphens join words: read them as separate words ("one-page", "GPT-4o")
      .replace(/(?<=[A-Za-z0-9])-(?=[A-Za-z0-9])/g, ' ')
      .replace(
        /\b(\d+)\.(\d+)\b/g,
        (_, a: string, b: string) =>
          `${numberWords(Number(a))} point ${b.split('').map(digitWord).join(' ')}`,
      )
      // Years (four digits, optionally plural: 1990s)
      .replace(/\b(1[1-9]\d\d|20\d\d)(s?)\b/g, (_, y: string, s: string) => {
        const w = yearWords(Number(y));
        return s
          ? w.replace(/(\w+)$/, (x) => (x.endsWith('y') ? `${x.slice(0, -1)}ies` : `${x}s`))
          : w;
      })
      // Letters and digits run together ("M5", "3D", "mp3"): read them apart
      .replace(/(?<=\d)(?=[A-Za-z])|(?<=[A-Za-z])(?=\d)/g, ' ')
      .replace(/\b\d+\b/g, (n) =>
        n.length > 1 && n.startsWith('0')
          ? n.split('').map(digitWord).join(' ')
          : numberWords(Number(n)),
      )
      .replace(/&/g, ' and ')
      .replace(/\+/g, ' plus ')
      .replace(/(?<=\s)@(?=\s)/g, ' at ')
  );
}

// ---------- Words ----------

const LETTERS: Record<Accent, Record<string, string>> = {
  us: {
    A: 'ˈA',
    B: 'bˈi',
    C: 'sˈi',
    D: 'dˈi',
    E: 'ˈi',
    F: 'ˈɛf',
    G: 'ʤˈi',
    H: 'ˈAʧ',
    I: 'ˈI',
    J: 'ʤˈA',
    K: 'kˈA',
    L: 'ˈɛl',
    M: 'ˈɛm',
    N: 'ˈɛn',
    O: 'ˈO',
    P: 'pˈi',
    Q: 'kjˈu',
    R: 'ˈɑɹ',
    S: 'ˈɛs',
    T: 'tˈi',
    U: 'jˈu',
    V: 'vˈi',
    W: 'dˈʌbᵊljˌu',
    X: 'ˈɛks',
    Y: 'wˈI',
    Z: 'zˈi',
  },
  gb: {
    A: 'ˈA',
    B: 'bˈiː',
    C: 'sˈiː',
    D: 'dˈiː',
    E: 'ˈiː',
    F: 'ˈɛf',
    G: 'ʤˈiː',
    H: 'ˈAʧ',
    I: 'ˈI',
    J: 'ʤˈA',
    K: 'kˈA',
    L: 'ˈɛl',
    M: 'ˈɛm',
    N: 'ˈɛn',
    O: 'ˈQ',
    P: 'pˈiː',
    Q: 'kjˈuː',
    R: 'ˈɑː',
    S: 'ˈɛs',
    T: 'tˈiː',
    U: 'jˈuː',
    V: 'vˈiː',
    W: 'dˈʌbᵊljuː',
    X: 'ˈɛks',
    Y: 'wˈI',
    Z: 'zˈɛd',
  },
};

/** An acronym, letter by letter, with the main stress on the last letter (misaki's get_NNP). */
function spell(word: string, accent: Accent): string | undefined {
  const ps = [...word.toUpperCase()].map((c) => LETTERS[accent][c]);
  if (ps.some((p) => p === undefined)) return undefined;
  const joined = (ps as string[]).map((p) => p.replace(PRIMARY, SECONDARY)).join('');
  const at = joined.lastIndexOf(SECONDARY);
  return at < 0 ? joined : `${joined.slice(0, at)}${PRIMARY}${joined.slice(at + 1)}`;
}

export function plural(stem: string, accent: Accent) {
  const last = stem.at(-1)!;
  if ('ptkfθ'.includes(last)) return `${stem}s`;
  if ('szʃʒʧʤ'.includes(last)) return `${stem}${accent === 'gb' ? 'ɪ' : 'ᵻ'}z`;
  return `${stem}z`;
}

function past(stem: string, accent: Accent) {
  const last = stem.at(-1)!;
  if ('pkfθʃsʧ'.includes(last)) return `${stem}t`;
  if (last === 'd') return `${stem}${accent === 'gb' ? 'ɪ' : 'ᵻ'}d`;
  if (last !== 't') return `${stem}d`;
  if (accent === 'gb' || stem.length < 2) return `${stem}ɪd`;
  if (US_TAUS.has(stem.at(-2)!)) return `${stem.slice(0, -1)}ɾᵻd`;
  return `${stem}ᵻd`;
}

function gerund(stem: string, accent: Accent) {
  if (accent === 'us' && stem.length > 1 && stem.at(-1) === 't' && US_TAUS.has(stem.at(-2)!))
    return `${stem.slice(0, -1)}ɾɪŋ`;
  return `${stem}ɪŋ`;
}

export class G2P {
  private cache = new Map<string, string>();
  /**
   * `names`: a second dictionary (CMUdict) asked only after the main one and the acronym check,
   * so "ROI" and "SEO" stay letters (it lists "roi" as "roy") and misaki's words stay misaki's.
   */
  constructor(
    private lex: Lexicon,
    private names?: Lexicon,
  ) {}

  /** The names arrive after speech is already working (they're optional and downloaded). */
  setNames(names: Lexicon): void {
    this.names = names;
    this.cache.clear();
  }

  /** `w` as written, apostrophes and all: CMUdict lists "o'rourke" and "orourke" apart. */
  private named(w: string): string | undefined {
    if (!this.names) return undefined;
    const lw = w.toLowerCase();
    const bare = lw.replace(/'/g, '');
    const hit = this.names.get(lw) ?? this.names.get(bare);
    if (hit) return hit;
    // "Kroger's", "Krogers".
    const stem =
      (lw.endsWith("'s") ? this.names.get(lw.slice(0, -2)) : undefined) ??
      (bare.endsWith('s') && bare.length > 3 ? this.names.get(bare.slice(0, -1)) : undefined);
    return stem ? plural(stem, this.lex.accent) : undefined;
  }

  private look(w: string): string | undefined {
    if (!w) return undefined;
    return (
      this.lex.get(w) ??
      this.lex.get(w.toLowerCase()) ??
      this.lex.get(w[0]!.toUpperCase() + w.slice(1).toLowerCase())
    );
  }

  /** A dictionary word, or a known word with a regular ending (misaki's stem_s/ed/ing). */
  private known(w: string): string | undefined {
    const hit = this.look(w);
    if (hit) return hit;
    const a = this.lex.accent;
    const lw = w.toLowerCase();
    const k = (s: string) => this.look(s);
    if (lw.endsWith("s'") && k(lw.slice(0, -2))) return plural(k(lw.slice(0, -2))!, a);
    if (lw.endsWith("'s") && k(lw.slice(0, -2))) return plural(k(lw.slice(0, -2))!, a);
    if (lw.length >= 3 && lw.endsWith('s') && !lw.endsWith('ss') && k(lw.slice(0, -1)))
      return plural(k(lw.slice(0, -1))!, a);
    if (lw.length > 4 && lw.endsWith('es') && !lw.endsWith('ies') && k(lw.slice(0, -2)))
      return plural(k(lw.slice(0, -2))!, a);
    if (lw.length > 4 && lw.endsWith('ies') && k(`${lw.slice(0, -3)}y`))
      return plural(k(`${lw.slice(0, -3)}y`)!, a);
    if (lw.length >= 4 && lw.endsWith('d') && !lw.endsWith('dd') && k(lw.slice(0, -1)))
      return past(k(lw.slice(0, -1))!, a);
    if (lw.length > 4 && lw.endsWith('ied') && k(`${lw.slice(0, -3)}y`))
      return past(k(`${lw.slice(0, -3)}y`)!, a);
    if (lw.length > 4 && lw.endsWith('ed') && !lw.endsWith('eed') && k(lw.slice(0, -2)))
      return past(k(lw.slice(0, -2))!, a);
    if (lw.length > 5 && /([bdgklmnprtvz])\1ed$/.test(lw) && k(lw.slice(0, -3)))
      return past(k(lw.slice(0, -3))!, a);
    if (lw.length >= 5 && lw.endsWith('ing')) {
      const s = lw.slice(0, -3);
      if (s.length > 2 && k(s)) return gerund(k(s)!, a);
      if (k(`${s}e`)) return gerund(k(`${s}e`)!, a);
      if (/([bcdgklmnprstvxz])\1$/.test(s) && k(s.slice(0, -1)))
        return gerund(k(s.slice(0, -1))!, a);
    }
    if (lw.length > 4 && lw.endsWith('ly') && k(lw.slice(0, -2))) return `${k(lw.slice(0, -2))}li`;
    return undefined;
  }

  /** One word (letters and apostrophes) to phonemes. Never fails. */
  word(w: string): string {
    const cached = this.cache.get(w);
    if (cached !== undefined) return cached;
    const ps = this.resolve(w);
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(w, ps);
    return ps;
  }

  /** An acronym: short and all capitals, or no vowels at all ("FAQ", "NYC", "HTML"). */
  private static acronym(bare: string): boolean {
    return (
      (bare.length <= 5 && bare === bare.toUpperCase() && bare.length > 1) ||
      !/[aeiouy]/i.test(bare)
    );
  }

  /**
   * The names layer's phonemes when `resolve` would take them (not a known word, not an
   * acronym); undefined otherwise. What the iPhone's voice is told (names-ipa.ts, ADR-143).
   */
  fromNames(w: string): string | undefined {
    if (this.known(w) || G2P.acronym(w.replace(/'/g, ''))) return undefined;
    return this.named(w);
  }

  private resolve(w: string): string {
    const known = this.known(w);
    if (known) return known;
    const bare = w.replace(/'/g, '');
    if (G2P.acronym(bare)) return spell(bare, this.lex.accent) ?? '';
    const named = this.named(w);
    if (named) return named;
    // A compound of two known words ("thriftallday" → thrift + all + day).
    const parts = this.split(bare.toLowerCase(), 2);
    if (parts) return parts.join('');
    return sounds(bare.toLowerCase(), this.lex.accent);
  }

  private split(w: string, depth: number): string[] | undefined {
    for (let i = w.length - 3; i >= 3; i--) {
      const left = this.look(w.slice(0, i));
      if (!left) continue;
      const rest = w.slice(i);
      const right =
        this.known(rest) ?? (depth > 1 ? this.split(rest, depth - 1)?.join('') : undefined);
      if (right) return [left, right.replace(PRIMARY, SECONDARY)];
    }
    return undefined;
  }

  /** A sentence to phonemes, keeping the punctuation Kokoro uses for pacing. */
  phonemize(text: string): string {
    const tokens = normalize(text).match(/[A-Za-z]+(?:'[A-Za-z]+)*'?|[;:,.!?—…"“”()]|\s+/g) ?? [];
    const out: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (/^\s+$/.test(t)) {
        if (out.length && out.at(-1) !== ' ') out.push(' ');
      } else if (/^[A-Za-z]/.test(t)) {
        const next = tokens.slice(i + 1).find((x) => /^[A-Za-z]/.test(x));
        out.push(this.special(t, next) ?? this.word(t));
      } else {
        if (out.at(-1) === ' ' && /[;:,.!?…)”]/.test(t)) out.pop();
        out.push(t === '(' ? '«' : t === ')' ? '»' : t);
      }
    }
    return [...out.join('').replace(/[«»]/g, '"')]
      .filter((c) => KOKORO_VOCAB.has(c))
      .join('')
      .replace(/ {2,}/g, ' ')
      .trim();
  }

  /** Short words whose sound depends on the next word (misaki's get_special_case). */
  private special(w: string, next: string | undefined): string | undefined {
    const vowelNext = next ? /^[aeiou]/i.test(next) || /^h(our|onest|onor)/i.test(next) : undefined;
    switch (w) {
      case 'a':
      case 'A':
        return w === 'A' && !next ? 'ˈA' : 'ɐ';
      case 'an':
      case 'An':
        return 'ɐn';
      case 'the':
      case 'The':
        return vowelNext ? 'ði' : 'ðə';
      case 'to':
      case 'To':
        return vowelNext === undefined ? undefined : vowelNext ? 'tʊ' : 'tə';
      // "AM" in a time is letters, not the verb.
      case 'AM':
      case 'PM':
        return spell(w, this.lex.accent);
      case 'I':
        return `${SECONDARY}I`;
      default:
        return undefined;
    }
  }
}

// ---------- Spelling rules, for words in no dictionary ----------

/** Letter groups to sounds, longest first. Rough, but stress and vowels land close enough. */
const RULES: [RegExp, string][] = [
  [/^tch/, 'ʧ'],
  [/^sch/, 'sk'],
  [/^ch/, 'ʧ'],
  [/^sh/, 'ʃ'],
  [/^th/, 'θ'],
  [/^ph/, 'f'],
  [/^wh/, 'w'],
  [/^ck/, 'k'],
  [/^ng(?![aeiouy])/, 'ŋ'],
  [/^qu/, 'kw'],
  [/^gh/, ''],
  [/^x/, 'ks'],
  [/^c(?=[eiy])/, 's'],
  [/^c/, 'k'],
  [/^g(?=[eiy])/, 'ʤ'],
  [/^g/, 'ɡ'],
  [/^j/, 'ʤ'],
  [/^r/, 'ɹ'],
  [/^y(?=[aeiou])/, 'j'],
  [/^z/, 'z'],
  [/^s/, 's'],
  [/^(ee|ea|ie)/, 'i'],
  [/^oo/, 'u'],
  [/^ou/, 'W'],
  [/^ow$/, 'O'],
  [/^ow/, 'W'],
  [/^(oi|oy)/, 'Y'],
  [/^(ai|ay|ei|ey)/, 'A'],
  [/^(au|aw)/, 'ɔ'],
  [/^oa/, 'O'],
  [/^(ue|ew)/, 'u'],
  [/^er$/, 'əɹ'],
  [/^ar/, 'ɑɹ'],
  [/^or/, 'ɔɹ'],
  [/^(er|ir|ur)/, 'ɜɹ'],
  [/^a(?=[^aeiouy]e$)/, 'A'],
  [/^e(?=[^aeiouy]e$)/, 'i'],
  [/^i(?=[^aeiouy]e$)/, 'I'],
  [/^o(?=[^aeiouy]e$)/, 'O'],
  [/^u(?=[^aeiouy]e$)/, 'u'],
  [/^e$/, ''],
  [/^o$/, 'O'],
  [/^y$/, 'i'],
  [/^i$/, 'i'],
  [/^a$/, 'ə'],
  [/^a/, 'æ'],
  [/^e/, 'ɛ'],
  [/^i/, 'ɪ'],
  [/^o/, 'ɑ'],
  [/^u/, 'ʌ'],
  [/^y/, 'ɪ'],
  [/^([bdfhklmnptvw])\1/, '$1'],
  [/^[bdfhklmnptvw]/, '$&'],
];

export function sounds(word: string, accent: Accent): string {
  let rest = word.replace(/[^a-z]/g, '');
  let out = '';
  while (rest) {
    let hit = false;
    for (const [re, to] of RULES) {
      const m = re.exec(rest);
      if (!m) continue;
      // Expand $1/$& here: the match alone loses the lookahead's context.
      out += to.replace('$1', m[1] ?? '').replace('$&', m[0]);
      rest = rest.slice(m[0].length || 1);
      hit = true;
      break;
    }
    if (!hit) rest = rest.slice(1);
  }
  if (accent === 'gb') out = out.replace(/O/g, 'Q').replace(/ɹ(?![AIOQWYaiuæɑɒɔəɛɜɪʊʌ])/g, 'ː');
  // Main stress on the first vowel.
  const v = [...out].findIndex((c) => VOWELS.has(c));
  return v < 0 ? out : `${out.slice(0, v)}${PRIMARY}${out.slice(v)}`;
}

// ---------- Names and brands: the CMU Pronouncing Dictionary as the bottom layer ----------

/** ARPAbet (CMUdict) to Kokoro's phonemes. Vowels take their stress digit separately. */
const ARPA: Record<string, string> = {
  AA: 'ɑ',
  AE: 'æ',
  AO: 'ɔ',
  AW: 'W',
  AY: 'I',
  EH: 'ɛ',
  EY: 'A',
  IH: 'ɪ',
  IY: 'i',
  OW: 'O',
  OY: 'Y',
  UH: 'ʊ',
  UW: 'u',
  B: 'b',
  CH: 'ʧ',
  D: 'd',
  DH: 'ð',
  F: 'f',
  G: 'ɡ',
  HH: 'h',
  JH: 'ʤ',
  K: 'k',
  L: 'l',
  M: 'm',
  N: 'n',
  NG: 'ŋ',
  P: 'p',
  R: 'ɹ',
  S: 's',
  SH: 'ʃ',
  T: 't',
  TH: 'θ',
  V: 'v',
  W: 'w',
  Y: 'j',
  Z: 'z',
  ZH: 'ʒ',
};

/** One CMUdict pronunciation ("K R OW1 G ER0") in Kokoro's phonemes; undefined if it has no vowel. */
export function fromArpabet(pron: string, accent: Accent): string | undefined {
  const parts = pron.trim().split(/\s+/);
  let out = '';
  let vowels = 0;
  for (let i = 0; i < parts.length; i++) {
    const m = /^([A-Z]+)([012])?$/.exec(parts[i]!);
    if (!m) return undefined;
    const [, sym, stress] = m as unknown as [string, string, string | undefined];
    if (stress === undefined) {
      const c = ARPA[sym];
      if (c === undefined) return undefined;
      // American English flaps a t between a vowel and an unstressed one ("water").
      const flap =
        accent === 'us' &&
        sym === 'T' &&
        i > 0 &&
        /[012]$/.test(parts[i - 1]!) &&
        /0$/.test(parts[i + 1] ?? '');
      out += flap ? 'ɾ' : c;
      continue;
    }
    vowels++;
    const mark = stress === '1' ? PRIMARY : stress === '2' ? SECONDARY : '';
    if (sym === 'AH') out += stress === '0' ? 'ə' : `${mark}ʌ`;
    else if (sym === 'ER') out += stress === '0' ? 'əɹ' : `${mark}ɜɹ`;
    else {
      const c = ARPA[sym];
      if (c === undefined) return undefined;
      out += `${mark}${c}`;
    }
  }
  if (!vowels) return undefined;
  if (accent === 'gb')
    out = out
      .replace(/O/g, 'Q')
      .replace(/ɹ(?![ˈˌ]?[AIOQWYaiuæɑɒɔəɛɜɪʊʌ])/g, 'ː')
      .replace(/əː/g, 'ə');
  return out;
}

/**
 * CMUdict's text ("kroger K R OW1 G ER0" a line) as a dictionary. `G2P` asks it only for words
 * misaki doesn't have: mostly names and brands ("Kroger" came out "krah-jer" from the spelling
 * rules). First pronunciation only; "word(2)" variants are skipped.
 */
export function cmuLexicon(text: string, accent: Accent): LexiconData {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(' ');
    if (at < 1) continue;
    const word = line.slice(0, at);
    if (!/^[a-z][a-z']*$/.test(word)) continue;
    const ps = fromArpabet(line.slice(at + 1).replace(/#.*$/, ''), accent);
    if (ps) out[word] = ps;
  }
  return out;
}

/**
 * Brand names both dictionaries get wrong or lack, fixed by hand; the top layer. A person's own
 * names and words aren't guessed here: they correct those themselves (say-as.ts, ADR-111), since
 * only they know how their Julianne says it.
 */
export const SAID_RIGHT: Record<Accent, Record<string, string>> = {
  us: {
    ikea: 'Ikˈiə',
    siobhan: 'ʃəvˈɔn',
    shopify: 'ʃˈɑpɪfˌI',
  },
  gb: {
    ikea: 'Ikˈɪə',
    siobhan: 'ʃəvˈɔːn',
    shopify: 'ʃˈɒpɪfˌI',
  },
};
