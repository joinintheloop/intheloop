import { describe, expect, it } from 'vitest';
import { cmuArpabet, NamesIpa, namesTable, toIpa } from '../src/core/voice/names-ipa.js';

/**
 * The names layer for the iPhone's own voice (ADR-143): the names Kokoro takes from CMUdict and
 * SAID_RIGHT, as the IPA Apple's voices read.
 */
describe('names for the phone’s voice', () => {
  it('turns Kokoro’s phonemes into the IPA Apple’s voices read', () => {
    // Diphthongs spelled out, stress moved to the syllable's start.
    expect(toIpa('kɹˈOɡəɹ')).toBe('ˈkɹoʊɡəɹ');
    expect(toIpa('ʃəvˈɔn')).toBe('ʃəˈvɔn');
    expect(toIpa('ʧəpˈOtlA')).toBe('tʃəˈpoʊtleɪ');
    expect(toIpa('ʤˈuliˌɛn')).toBe('ˈdʒuliˌɛn');
    expect(toIpa('stɹˈɪklənd')).toBe('ˈstɹɪklənd');
    // A stressed vowel at the start, or after another vowel, keeps its mark where it is.
    expect(toIpa('Ikˈiə')).toBe('aɪˈkiə');
    expect(toIpa('ˈIə')).toBe('ˈaɪə');
    // The flap, which most of Apple's voices drop, as a t.
    expect(toIpa('wˈɔɾəɹ')).toBe('ˈwɔtəɹ');
  });

  it('moves the stress mark only over consonants that can start a syllable', () => {
    // Marquez, Montoya, Fernandez, Deschutes: the coda stays with the syllable before.
    expect(toIpa('mɑɹkˈAz')).toBe('mɑɹˈkeɪz');
    expect(toIpa('mɑːkˈAz')).toBe('mɑːˈkeɪz');
    expect(toIpa('mɑntˈYə')).toBe('mɑnˈtɔɪə');
    expect(toIpa('fəɹnˈændɛz')).toBe('fəɹˈnændɛz');
    expect(toIpa('dˈɛskhˌʌts')).toBe('ˈdɛskˌhʌts');
    // Nothing can start a syllable with ŋ: the mark stays.
    expect(toIpa('sɪŋˈə')).toBe('sɪŋˈə');
  });

  it('keeps only the CMUdict words the Mac’s voice takes from CMUdict', async () => {
    const cmu = [
      'kroger K R OW1 G ER0',
      'water W AO1 T ER0',
      'walked W AO1 K T',
      'roi R OY1',
      'nguyen N UW0 Y EH1 N',
      'kroger(2) K R OW1 JH ER0',
    ].join('\n');
    const misaki = [{ water: 'wˈɔɾəɹ', walk: 'wˈɔk', roi: 'ɹˈY' }];
    const table = await namesTable(misaki, cmu);
    // Not misaki's words, nor a known word with an ending; the first pronunciation only, marked
    // when its plural goes through the names layer too.
    expect([...table.keys()].sort()).toEqual(['kroger', 'nguyen']);
    expect(table.get('kroger')).toBe('K R OW1 G ER0|s');
    expect(cmuArpabet('# comment\nfoo F UW1 # note').get('foo')).toBe('F UW1');
  });

  it('finds the names in a sentence, once each, possessive off, acronyms and plain words left', () => {
    const n = new NamesIpa(
      new Map([
        ['kroger', 'K R OW1 G ER0|s'],
        ['seo', 'S IY1 OW0'],
        ['nguyen', 'N UW0 Y EH1 N'],
        ["o'rourke", 'OW0 R AO1 R K'],
      ]),
    );
    expect(n.inText("Kroger's SEO team met O’Rourke at KROGER, then read the plan.")).toEqual([
      { word: 'Kroger', us: 'ˈkɹoʊɡəɹ', gb: 'ˈkɹəʊɡə' },
      { word: 'O’Rourke', us: 'oʊˈɹɔɹk', gb: 'əʊˈɹɔːk' },
    ]);
    // A plural, as Kokoro makes it from the singular; only for names it does that for.
    expect(n.inText('The Krogers and the Nguyens.')).toEqual([
      { word: 'Krogers', us: 'ˈkɹoʊɡəɹz', gb: 'ˈkɹəʊɡəz' },
    ]);
    // The Mac's hand fixes (SAID_RIGHT), in each accent, in capitals too.
    expect(n.inText('Ikea, IKEA and Shopify.')).toEqual([
      { word: 'Ikea', us: 'aɪˈkiə', gb: 'aɪˈkɪə', fixed: true },
      { word: 'Shopify', us: 'ˈʃɑpɪˌfaɪ', gb: 'ˈʃɒpɪˌfaɪ', fixed: true },
    ]);
    expect(n.inText('Nothing here.')).toEqual([]);
  });
});
