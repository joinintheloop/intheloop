# In the Loop: brand

The identity is **A, the Open O** (ADR-060, accepted 2026-10-31): a sage loop with a clean break at
half past one, and an amber dot centred in the break. Claude draws the loop; you close it when you
decide. The other two identities from the round, B (`handoff/`) and C (`circled/`), stay here for
the record and aren't used.

## The break

One construction, drawn by `tools/gen.py` (`open_o_geom`) and used by everything: the brand files,
both apps' icons, the website, the Mac app (`src/app/shared/open-o.ts`) and the iPhone
(`ios/Sources/Shared/OpenOMark.swift`). `test/open-o.test.ts` keeps the four in step.

| | Mark and icons | Wordmark's second o |
| --- | --- | --- |
| Stroke, as a share of the outer diameter | 0.19 | 0.212 (Figtree SemiBold's own o) |
| Dot diameter | 1.3 x the stroke | 1.3 x the stroke |
| Clear space, dot edge to each round arc end | 0.5 x the stroke | 0.3 x the stroke |
| Break, between the arc ends' centres | 91.1 degrees | 92.0 degrees |
| Centre of the break | 45 degrees (half past one) | 45 degrees |

- **The dot sits on the ring's centreline**, so it stands proud of the ring equally inside and
  out. It never touches the ring and never sits on top of it.
- **At 16 to 32 px** (`mark-small.svg`, the favicon, the spinner) the clear space is 0.75 x the
  stroke (a 105.9 degree break), because antialiasing eats about a pixel of it.
- **Closed** (`mark-closed.svg`: a decision) the arc has swept round to 0.25 x the stroke from the
  dot, a 76.7 degree break. The dot still sits in a break; the loop reads as whole.
- **In the wordmark** the break is tighter round the same dot, so "loop" never reads as "locp".
- Measured on the 100-unit mark: stroke 16, dot radius 10.4, clear space 8; on the 1024 icon grid
  the loop is 628 across, stroke 119, dot radius 77.6.

## Motion

- **Working** (Claude is at it): the loop turns slowly, once every 6 s, with the dot riding in its
  break. The spinner is the same, faster (1.4 s) and in one colour.
- **Close the loop** (a decision, the end of a meeting): the dot settles into the break, the arc
  sweeps shut round it on the app's one spring (`ORB_SPRING`: stiffness 210, damping 17), then a
  small hop, the orb's own decision hop.
- **Reduced motion:** nothing turns (the dot breathes instead), and closing is a cross-fade.
- On stage, the orb's loop round what Claude presents leaves the same break round its dot; while
  Claude thinks the break travels round with the dot, and on a decision it sweeps shut.

## What's here

| Path | What it is |
| --- | --- |
| `open-o/` | **The identity in use.** Wordmarks (paper, dark, one colour), marks (paper, dark, one colour, small, closed), favicon, avatar, seal, and every app icon. |
| `handoff/`, `circled/` | B and C, not used. |
| `concepts/` | The fifteen concepts the round started from, ranked. |
| `tools/` | The Python that draws everything. |

## Redrawing

Requires Python 3. Change the geometry in `tools/gen.py` (the `O_*` constants), then:

```sh
python3 brand/tools/openo.py        # brand/open-o, mac/packaging/icon.svg, ios/Icon, the iOS
                                    # Wordmark imageset, web/assets, web/open-o.css,
                                    # src/app/shared/open-o-data.ts
npx tsx scripts/make-icon.ts        # the Mac AppIcon.icns
npx tsx scripts/make-ios-icon.ts    # the iOS AppIcon PNGs
```

and change `OpenOMark.swift`'s constants to match (the test says if they don't). `identity.py`
redraws B and C; `gen.py <dir>` draws every concept. Fonts for the apps:
`python3 brand/tools/fonts.py <dir with Figtree.ttf and Fraunces.ttf>` (needs `fontTools` and
`brotli`). Glyph outlines, only if the font or weight changes:
`python3 glyphs.py Figtree[wght].ttf 600 figtree600.json "inthelopdcIL·"`.

## Using it

- **The wordmark is lowercase:** "in the loop". In a sentence the name stays "In the Loop".
- **Don't retype it.** It's Figtree SemiBold outlines with the o's redrawn: use the SVG (or
  `Wordmark` in the Mac app, `Image("Wordmark")` on iOS). Give it clear space of one x-height all
  round, and don't set it smaller than 96 px wide on screen. Below that, use the mark.
- **Colours are the app's own** (`src/app/renderer/src/styles.css`): room `#f3f5f2`, night
  `#141b19`, ink `#17201d`, pine `#2f6f62` (Claude on paper), sage `#67b8a4` (Claude on dark),
  amber `#e0a422`, red `#c4483c`. Sage is Claude and the brand. Amber is rare on purpose: you, or
  the moment (a decision, the next meeting). Red only means "leave" or "broken". Where the mark is a
  status (the spinner, "building") it's drawn in one colour, without the amber.
- **Type:** Fraunces (SOFT 100, WONK 0) for Claude's words and each screen's one big title, and
  Figtree for everything else, in the Mac app and on the web. The iPhone keeps SF for its interface
  and uses Fraunces for big titles. Both are SIL OFL 1.1 (`THIRD_PARTY_NOTICES.md`).
- **Open O rules:** the break is always at half past one and always wide, with the dot inside it.
  A thin gap at twelve o'clock is the power symbol.
