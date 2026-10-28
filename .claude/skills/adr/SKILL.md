---
name: adr
description: Record an architecture decision for In the Loop as docs/decisions/NNN-title.md. Use whenever a real design choice is made (one where someone could reasonably have picked differently), or when the build diverges from SPEC.md.
---

1. Find the next number: `ls docs/decisions/`, take the highest `NNN` and add 1. Use 3 digits.
2. Copy `docs/decisions/000-template.md` to `docs/decisions/NNN-kebab-title.md` and fill it in:
   - **Context:** the forcing facts. Quote docs or show measurements, and link to the trace or PR.
   - **Options:** 2–4 real options, each with its main pro and con. No straw men.
   - **Choice** and **Why:** include what would make us revisit it.
3. If the decision changes how the system works, update `docs/ARCHITECTURE.md` in the same PR.
4. If it overrides something in `SPEC.md`, say so in the Context section ("The spec says X; …").

Keep it under about 400 words. Short ADRs get read.
