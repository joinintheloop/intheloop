# 111: "It's pronounced…": the person corrects how the voice says a word, once, for good

- **Status:** accepted
- **Date:** 2026-11-10
- **Works with:** ADR-020 (Kokoro without eSpeak), ADR-078 (the bridge)

## Context
In the owner's first meeting on a new loop (Nov 10) the voice said a person's name wrong. He said how to pronounce it; the host answered that it would say it that way from now on, and nothing changed, because nothing could. Afterwards: "I want a way to correct voice: it's pronounced 'X', that then is always used in future. Keep the same transcript (unless spelling is corrected), just change how voice pronounces it."

The same day the app had gained a names dictionary and a hand-fixed list (`SAID_RIGHT`), including a guess at that name that was itself wrong for the person he meant. A person's names can't be guessed from here.

## Options and choices

**Where the swap happens.** (A) On the text handed to the voice, and nowhere else: a wrapper round whichever voice is speaking (`SaidRight` in `src/core/voice/say-as.ts`). (B) In what the host writes (a memory telling it to spell the word differently). (C) In the phoneme dictionary. **A.** B changes the transcript, the captions and the plan, which is exactly what he asked not to happen, and depends on the model remembering. C would need phonemes from the person. With A the word is always written as it's spelled, and every voice (the natural one, the Mac's) gets the correction from one place.

**How a correction is written.** As a respelling in plain letters, "sounds like": "Shiv-AWN", "Julie-Ann", "KROH-ger". It's what a person says out loud and what speech recognition hands the host. No phoneme alphabet and no markup: letters, spaces, hyphens and apostrophes only.

**How one is made.** In a meeting, by saying it: the host's `say_it_like(word, like)` saves it, and its next sentence already uses it. And in Settings › Audio and voice › How Claude says things: the list, Hear it, Remove, and a row to add one (hear it before saving). A correction to the *spelling* is a different thing and stays with `remember`; the tool's description says so.

**Scope.** One list for the account (`<home>/pronunciations.json`), not per loop: a name sounds the same everywhere. Whole words only, any capitals, the possessive kept; a longer phrase wins over a word inside it; all applied in one pass so one correction never lands inside another.

**The guess.** The guessed name is out of `SAID_RIGHT`, which now holds brand names only.

## Why
- The promise the host made out loud is now true.
- A fix made once is used for good, in every loop, without anyone remembering it.
- The written record stays the written record.

## Consequences
- **Data model (ADDITIVE).** `<home>/pronunciations.json`: `[{ word, like, at }]`, at most 200. The trace gains `voice.corrected` (no words). `InLoopApi.says` is optional.
- Speech made ahead for a line is keyed by the text the voice was handed, so a new correction never plays stale audio.
- **Since (B22, 2026-12-02):** a meeting on the iPhone applies the list too. The Mac's voice made for the phone swaps the words in before making each sentence (kept by the swapped text, so a new correction is never played stale), and the phone's own voice swaps them in (`SaidRight` in InLoopKit, the same cases as `say-as.test.ts`). The list goes to the phone as a `says` meeting event ahead of the first reply and of any reply after a change, not only in the Settings snapshot: the phone fetches Settings only when a You screen opens, and over Connect it isn't re-read mid-meeting (Codex and Claude review). The phone's own voice doesn't use the CMU names layer; Apple's voices bring their own names.
- A respelling the voice still reads oddly needs another try; Hear it is there for that.
