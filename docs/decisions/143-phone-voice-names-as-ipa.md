# 143: The iPhone's own voice says the names layer's names as IPA from the Mac

- **Status:** accepted
- **Date:** 2026-12-12
- **Works with:** ADR-020 (Kokoro without eSpeak), ADR-070 (Claude's voice on the phone), ADR-111 (corrections), B22 (#170)

## Context
Ticket #209. In a meeting on the phone, when the Mac's voice can't be fetched, the phone speaks with its own `AVSpeechSynthesizer`. Since B22 it applies the person's corrections, but not the Mac's names layer: a word misaki's dictionaries lack is said from CMUdict on the Mac ("Kroger" as KROH-ger, "Nguyen" as noo-YEN), plus the hand fixes in `SAID_RIGHT` (Ikea, Siobhan, Shopify). The phone's voice guesses those from its own lexicon, so the same name can sound different when the voice switches mid-meeting.

## Measured first: which Apple voices honour IPA
A Swift script rendered words with `AVSpeechUtterance(attributedString:)` and `write(_:)` on this Mac (macOS 27.2, the six English voices installed: Samantha en-US, Daniel en-GB, Moira en-IE, Rishi en-IN, Tessa en-ZA, Karen en-AU, all compact). The test: the same IPA on two unrelated spellings ("Zqx", "Plumbing"). Every voice gave sample-identical audio for six IPA strings, alone and mid-sentence, and with a possessive after the word: **all six honour the attribute and ignore the spelling under it.** What else the voices showed:
- Stress has to sit at the start of the syllable: "kɹˈoʊɡəɹ" (misaki's place, on the vowel) and "ˈkɹoʊɡəɹ" came out differently on five of six.
- Five of six drop a flap "ɾ" entirely, so it goes as "t".
- "ʧ" and "tʃ" differ, so the standard two-letter forms are sent.
- An unknown symbol doesn't fail the utterance.
No Enhanced or Premium voice was installed to measure, and the iPhone wasn't measured (`jack:` in CLAUDE.md). Apple uses the same synthesizer API and voice families on both, so the phone is expected to behave the same. A voice that ignored IPA would say the word as written, which is what happens today.

## Options
1. **The Mac sends IPA for the names in each reply** (chosen). The Mac already has the dictionaries and the G2P that decides which words go through the names layer, so the phone gets exactly the Mac's words. It's a few words per reply, in the meeting's event stream, so it works over the Wi-Fi and Connect alike, which matters because the phone's voice is mostly used off the Mac's Wi-Fi.
2. **Ship CMUdict to the phone.** 3.6 MB plus misaki to know which words are names: a bigger app, and a second copy of logic that already exists on the Mac.
3. **Respell names in plain letters** like the corrections. Turning phonemes back into letters is lossy, and the voice would re-guess them.

## How
- `names-ipa.ts`: `namesTable` keeps the CMUdict words `G2P.fromNames` would take (not misaki's, not a known word with an ending, not an acronym): about 64,000, each marked when Kokoro also takes its plural from it ("Krogers"). Building it takes ~1.3 s and ~36 MB for a moment, yielding to the event loop as it goes (the longest stall measured was ~0.4 s, once per Mac); the table (word → ARPAbet, ~9 MB in memory) is written beside the dictionaries, named for their pinned hashes, and read back in ~50 ms afterwards. `NamesIpa.inText` finds a reply's names (possessive off, acronyms skipped, plurals as Kokoro makes them) and gives each in American and British IPA, from `fromArpabet` and `toIpa`; `SAID_RIGHT`'s words come from its own two accents, in capitals too ("IKEA"), marked `fixed`.
- `toIpa` moves misaki's stress mark back over the longest run of consonants that can start an English syllable ("mɑɹkˈAz" → "mɑɹˈkeɪz", "stɹˈɪk" → "ˈstɹɪk").
- The hub loads it when a meeting moves to the phone (once per meeting if it fails, e.g. offline on first use) and sends `{ type: 'names', names: [{ word, us, gb }] }` just ahead of each reply, up to 40, worked out from the reply with the corrections already swapped in (as Kokoro gets it). A reply with no names sends nothing; one said while the table was still loading gets its names right after.
- The phone keeps the meeting's names (`AppState.names`, cleared when it ends) and, in its own voice only, puts the IPA on each whole-word match (`NamesSaid.ranges`), British unless the voice is en-US. An all-capitals match stays letters unless the name is `fixed`, so the name "Seo" doesn't turn a later "SEO" into a name. Captions, the transcript and the echo guard see the text as written.

## Not done
The table is built from the American misaki files whichever accent the Mac's voice uses; the British files differ in a few words, so for a British Kokoro voice a handful of words may be sent as names that the Mac says from misaki.

Names are found in replies (`host` events) only. A bridge line said in the phone's voice gets the names this meeting's replies have already sent, not names of its own; bridge lines are stock phrases and rarely carry one.
