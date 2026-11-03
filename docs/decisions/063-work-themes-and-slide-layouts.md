# 063: The work Claude presents gets a designed look: four looks, slide layouts, colours from the loop

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner (Oct 31): "Currently very boring white bg text — that should not be default. Still simple-ish and general but better and more design forward. With software people associate quality and trust with design … Take inspiration from top apps." Decks, documents and sheets (ADR-019) rendered as a white 16:9 card or page with a heading and bullets in the system font. Every slide had the same layout, so a deck read like a document. The phone cards (ADR-061), sheet formulas (ADR-058), ids, anchors and before/after all run through `render.ts` and must keep working.

## Options
**How many looks.** (1) One designed default, colours swapped per loop. (2) **Four looks** (`paper` editorial, `bold` colour fields, `clean` modern, `night` dark), each taking the loop's colours. (3) The builder writes its own CSS per deck. One look can't serve a festival stall and a board pack; free CSS makes every first version a design project and breaks the phone cards.

**How a slide picks its layout.** (1) **Inferred from content, overridden by a `<!-- layout: quote -->` line.** (2) `::: quote` containers: needs a Markdown extension and shows as text in every other viewer. (3) Inference only: no way to ask for a closing slide. Comments are invisible on GitHub and in Google export (the hint is stripped in `splitSlides`).

**Where the colours come from.** First that says anything: a file's `<!-- theme: night -->`, the charter's "Look and feel" (hex, colour words, a font, "bold"/"dark"), the loop's moodboard summary, a sub-loop's parent's, else In the Loop's own palette (pine, paper, ink, rare amber; Fraunces and Figtree). Option B adds the account's "Everything you like" board as a last fallback, which would make every loop share one colour; option C is a theme picker in the app, a new control the UI principles ask us to avoid.

**Contrast.** Every derived colour used as text is moved darker (or, on night, lighter) until it passes WCAG AA, up to 0.22 of lightness; past that it is a different colour, so text falls back to the ink and the colour stays only as a fill. Option B, dropping the whole palette, loses a loop's yellow because one use fails.

**Fonts.** The bundled Fraunces and Figtree (OFL, `templates/work/fonts`) are inlined as data URLs; a charter or moodboard may also name a font every Mac has (Futura, Didot, Avenir, Helvetica …) with fallbacks. Option B serves fonts from a site-server route: lighter pages, but `renderWork` output stops being self-contained.

**Before/after.** Revisions exported to a temp folder are told the real loop (`themeFrom`), so both sides wear today's look. Option B, a `site/theme.json` committed with the work, would show old looks faithfully but adds a file the person never asked for.

## Choice
The first option in each. The hero colour is the first clearly colourful one listed (people and summaries list the main colour first; option B, the most saturated, picked a board's mustard over its terracotta). The paper look's motif is the Open O (ADR-060) drawn large and thin: the amber dot centred on the ring's centreline in a clean break at half past one, never on the line, with the mark's clear space scaled to the dot (0.5 / 1.3 of its diameter each side, since the decorative stroke is a hairline). Decoration sits in its own clipped `.deco` layer so the fit check never counts it as overflow. The fonts are the app's own wider-coverage Fraunces and Figtree (`src/app/renderer/src/assets/fonts`), copied to `templates/work/fonts` because the packaged service ships `templates/`, not the window's assets. Sheets group typed thousands (not years, ids or codes); prose gets typographer's quotes.

## Why
The person's content stays theirs; the look comes from what they already told the loop, and the default is the product's own identity. Revisit if people ask to pick a look by hand (add it to the charter card, not a new control), or if a fifth look keeps being asked for.
