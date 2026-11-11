import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cmuLexicon,
  fromArpabet,
  G2P,
  KOKORO_VOCAB,
  Lexicon,
  normalize,
  numberWords,
  ordinalWords,
  SAID_RIGHT,
  sounds,
} from '../src/core/voice/g2p.js';

// A few real misaki entries, so no download is needed.
const us = new Lexicon(
  'us',
  { hour: 'ˈWəɹ' },
  {
    bake: 'bˈAk',
    stop: 'stˈɑp',
    wait: 'wˈAt',
    guest: 'ɡˈɛst',
    box: 'bˈɑks',
    party: 'pˈɑɹɾi',
    thrift: 'θɹˈɪft',
    all: 'ˈɔl',
    day: 'dˈA',
    hello: 'həlˈO',
    world: 'wˈɜɹld',
    read: { DEFAULT: 'ɹˈid', VBD: 'ɹˈɛd' },
    jack: 'ʤˈæk',
  },
);
const g = new G2P(us);

describe('pronunciation without eSpeak', () => {
  it('reads dictionary words and keeps the punctuation Kokoro paces with', () => {
    expect(g.phonemize('Hello, world!')).toBe('həlˈO, wˈɜɹld!');
    expect(g.phonemize('read')).toBe('ɹˈid');
  });

  it('adds regular endings to known words', () => {
    expect(g.word('hours')).toBe('ˈWəɹz');
    expect(g.word('guests')).toBe('ɡˈɛsts');
    expect(g.word('boxes')).toBe('bˈɑksᵻz');
    expect(g.word('parties')).toBe('pˈɑɹɾiz');
    expect(g.word("Jack's")).toBe('ʤˈæks');
    expect(g.word('baked')).toBe('bˈAkt');
    expect(g.word('stopped')).toBe('stˈɑpt');
    expect(g.word('waited')).toBe('wˈAɾᵻd');
    expect(g.word('baking')).toBe('bˈAkɪŋ');
    expect(g.word('stopping')).toBe('stˈɑpɪŋ');
    expect(g.word('partied')).toBe('pˈɑɹɾid');
  });

  it('splits run-together words and spells acronyms', () => {
    expect(g.word('thriftallday')).toBe('θɹˈɪftˌɔldˌA');
    expect(g.word('FAQ')).toBe('ˌɛfˌAkjˈu');
  });

  it('never throws on odd tokens, and reads AM and PM as letters', () => {
    expect(() => g.phonemize("The symbol s' means seconds.")).not.toThrow();
    expect(g.phonemize("'")).toBe('');
    expect(g.phonemize('seven AM')).toContain('ˌAˈɛm');
  });

  it('changes "the", "a" and "to" by the next word', () => {
    expect(g.phonemize('the hour')).toBe('ði ˈWəɹ');
    expect(g.phonemize('the guest')).toBe('ðə ɡˈɛst');
    expect(g.phonemize('a guest')).toBe('ɐ ɡˈɛst');
  });

  it('spells out numbers, money, times, percentages, ordinals and years', () => {
    expect(numberWords(0)).toBe('zero');
    expect(numberWords(42)).toBe('forty two');
    expect(numberWords(1250)).toBe('one thousand two hundred fifty');
    expect(numberWords(3_000_007)).toBe('three million seven');
    expect(ordinalWords(21)).toBe('twenty first');
    expect(ordinalWords(12)).toBe('twelfth');
    expect(ordinalWords(40)).toBe('fortieth');
    expect(normalize('$1,250.50')).toBe('one thousand two hundred fifty dollars and fifty cents');
    expect(normalize('$1')).toBe('one dollar');
    expect(normalize('3:30 pm')).toBe('three thirty PM');
    expect(normalize('7:00')).toBe("seven o'clock");
    expect(normalize('9:05')).toBe('nine oh five');
    expect(normalize('12%')).toBe('twelve percent');
    expect(normalize('the 3rd')).toBe('the third');
    expect(normalize('in 1990')).toBe('in nineteen ninety');
    expect(normalize('the 1990s')).toBe('the nineteen nineties');
    expect(normalize('in 2005')).toBe('in two thousand five');
    expect(normalize('5-10 guests')).toBe('five to ten guests');
    expect(normalize('3.14')).toBe('three point one four');
    expect(normalize('thriftallday.com')).toBe('thriftallday dot com');
    expect(normalize('it was -5 out')).toBe('it was minus five out');
    expect(normalize('M5 and 3D')).toBe('M five and three D');
    expect(normalize('12.5%')).toBe('twelve point five percent');
    expect(normalize('at 7am')).toBe('at seven AM');
    expect(normalize('B2B')).toBe('B two B');
    expect(normalize('GPT-4o')).toBe('GPT four o');
  });

  it('gives an unknown word a close guess, stressed, in sounds Kokoro knows', () => {
    expect(sounds('zoltan', 'us')).toBe('zˈɑltæn');
    expect(sounds('kate', 'us')).toBe('kˈAt');
    const ps = g.phonemize('Xyzzy Quimby and Siobhan, 42 times.');
    expect([...ps].every((c) => KOKORO_VOCAB.has(c))).toBe(true);
    expect(ps.split(' ').length).toBeGreaterThan(5);
  });
});

describe('licences', () => {
  it('the packaging guard catches every common spelling of a copyleft licence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inloop-lic-'));
    try {
      const check = (license: string) => {
        rmSync(join(dir, 'pkg'), { recursive: true, force: true });
        mkdirSync(join(dir, 'pkg'));
        writeFileSync(join(dir, 'pkg', 'package.json'), JSON.stringify({ name: 'pkg', license }));
        return spawnSync(process.execPath, ['scripts/license-check.mjs', dir]).status;
      };
      for (const l of ['GPL-3.0', 'GPLv3', 'LGPLv3', 'AGPL-3.0-only', 'LGPL-2.1+'])
        expect(check(l), l).toBe(1);
      for (const l of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC']) expect(check(l), l).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships no eSpeak (GPL-3.0): nothing in the lockfile pulls in phonemizer or espeak', () => {
    const lock = readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8');
    expect(lock).not.toMatch(/node_modules\/(phonemizer|espeak[^"]*|kokoro-js)"/);
  });
});

describe('names and brands (CMUdict under misaki)', () => {
  const cmu = cmuLexicon(
    [
      ';;; a comment',
      'kroger K R OW1 G ER0',
      'kroger(2) K R OW1 JH ER0',
      'julianne JH UW1 L IY0 EH2 N',
      'water W AO1 T ER0',
      'roi R OY1',
      'hmm HH M',
      "d'angelo D IY0 AE1 N JH AH0 L OW0",
    ].join('\n'),
    'us',
  );
  const named = new G2P(new Lexicon('us', { jack: 'ʤˈæk' }, SAID_RIGHT.us), new Lexicon('us', cmu));

  it('turns ARPAbet into Kokoro’s phonemes, stress before the vowel', () => {
    expect(fromArpabet('K R OW1 G ER0', 'us')).toBe('kɹˈOɡəɹ');
    expect(fromArpabet('W AO1 T ER0', 'us')).toBe('wˈɔɾəɹ');
    expect(fromArpabet('W AO1 T ER0', 'gb')).toBe('wˈɔtə');
    expect(fromArpabet('HH M', 'us')).toBeUndefined();
    for (const ps of Object.values(cmu))
      for (const c of ps as string) expect(KOKORO_VOCAB.has(c), c).toBe(true);
  });

  it('says a name the main dictionary lacks from CMUdict, not from spelling rules', () => {
    expect(named.word('Kroger')).toBe('kɹˈOɡəɹ');
    expect(named.word("Kroger's")).toBe('kɹˈOɡəɹz');
    expect(g.word('Kroger')).toBe('kɹˈɑʤəɹ');
  });

  it('keeps the first pronunciation, and skips sounds with no vowel', () => {
    expect(cmu.kroger).toBe('kɹˈOɡəɹ');
    expect(cmu.hmm).toBeUndefined();
    expect(cmu['kroger(2)']).toBeUndefined();
  });

  it('a hand fix beats both, and an acronym stays letters', () => {
    expect(named.word('Ikea')).toBe('Ikˈiə');
    // A person's name isn't guessed by hand: CMUdict's reading, until they correct it.
    expect(named.word('Julianne')).toBe('ʤˈuliˌɛn');
    expect(named.word('ROI')).toBe(g.word('ROI'));
    expect(named.word('jack')).toBe('ʤˈæk');
  });

  it('keeps an apostrophe for the lookup, and takes names that arrive late', () => {
    expect(named.word("D'Angelo")).toBe(cmu["d'angelo"]);
    const late = new G2P(new Lexicon('us', { jack: 'ʤˈæk' }));
    expect(late.word('Kroger')).toBe('kɹˈɑʤəɹ');
    late.setNames(new Lexicon('us', cmu));
    expect(late.word('Kroger')).toBe('kɹˈOɡəɹ');
  });
});
