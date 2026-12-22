# 149: The site's samples are live pages from real loops, never touched up

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-099 (a model plays the person), ADR-016 (builds between meetings)

## Context
The owner asked to improve "the examples & demos shown on site". The home page had flat pictures of thin work: a title and a button, a bare table, and a meeting picture whose logo was an empty circle. The page says the work comes from sample loops, and that has to be true.

## Options
1. **Better pictures.** Cheap, but a visitor still can't try anything.
2. **Demo pages written by hand** to look their best. The strongest look for the least effort, and no longer what the app makes.
3. **Run real loops and publish what they made** (chosen).

## Choice
Three loops ran through the app's own meetings, builds and meeting plans (`scripts/sample-loops.ts`), with a model playing a person who has strong taste. The person can't see the stage, so whoever runs the script looks at each build and writes the next round's feedback in `scripts/sample-loops.json`. The finished `site/` folders are copied to `web/examples/`, and `publish` adds only `noindex` and a line that says it's a sample and links back.

## What it costs
- Nine meetings and ten builds were about $21 of plan usage, as an API estimate.
- The samples are frozen at what the builder made that day. A fix means another round, not an edit.
- The site refuses all frames (`web/_headers`), so a page that frames another page is left out. Emberbuoy's print sheet was.
