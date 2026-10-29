# 020: Claude's voice ships with no GPL code

- **Status:** accepted
- **Date:** 2026-10-29

## Context
Kokoro, Claude's voice (ADR-018), turns text into phonemes before it can speak. `kokoro-js` does that with `phonemizer`, an npm package labelled Apache-2.0 that bundles eSpeak NG, which is GPL-3.0. Shipping it inside an MIT app would make the app's licence a question. The owner chose to replace it ("2 -- lets do a").

The packaged app also carried `sharp`, which transformers.js imports for images. sharp's native library, libvips, is LGPL-3.0.

## Options
1. **Replace the pronunciation step** with a permissive one.
2. **Make the voice a separate download** that the person agrees to, so the app itself stays MIT.
3. **License the whole app as GPL.**

## Choice
Option 1.
- **Words** come from misaki's US and British dictionaries (Apache-2.0, by Kokoro's author). Together they hold about 180,000 words in the exact phoneme set Kokoro v1.0 was trained on. They download once on first use (~6 MB per accent), from a pinned commit, and are checked against pinned SHA-256 hashes.
- **Regular endings** (`hours`, `baked`, `waited`, `baking`) follow misaki's own rules, applied to the dictionary word.
- **Numbers, money, times, percentages, ordinals, years and web addresses** are spelled out in `g2p.ts`. eSpeak used to do this, worse: it read "$1,250.50" as "dollar one thousand two hundred fifty point five zero zero".
- **Unknown words:** a run-together word is split into dictionary words ("thriftallday"), a short all-capitals word is spelled out ("FAQ"), and anything else gets simple spelling rules. Odd names come out close, not perfect.
- **The engine** now runs on transformers.js directly (model, tokenizer, voice style vectors), which is all `kokoro-js` did besides the pronunciation step, so `kokoro-js` is gone too.
- **sharp** is replaced in the packaged app by a stub that loads but never runs. Speech never touches images.
- **A guard:** `scripts/license-check.mjs` runs on every packaged build and fails on any GPL, LGPL or AGPL package. A test also fails if `phonemizer`, eSpeak or `kokoro-js` come back into the lockfile.

## Why
- The app stays plainly MIT, with nothing for the person to agree to.
- misaki is what Kokoro was trained against, so dictionary words should sound at least as right as eSpeak made them. Pauses improve too, because punctuation now reaches the model; eSpeak's output dropped it.
- **Checked:** the Mac's own speech recognition, fed Kokoro's new output through the app's native mic pipeline, transcribed "We are building a one-page website for my bakery, crumb, and co, in Portland. It is for locals who want our hours." word for word. The app passed all 13 of its smoke checks with the new voice.

## Costs
- About 12 MB more to download on first use. The voice falls back to the Mac voice if it can't.
- Words that aren't in the dictionaries (some names, brands) can sound off. eSpeak's rules were better there. If that bites, misaki's planned fallback model, or a per-project list of names, is the next step.
- Context-dependent words ("read" now or in the past) take the dictionary's default. misaki uses a part-of-speech tagger for that, and we don't.
