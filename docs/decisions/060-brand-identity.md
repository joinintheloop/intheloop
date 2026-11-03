# 060: Brand identity: the Open O, with the dot in a break

- **Status:** accepted (2026-10-31). The owner picked A.
- **Date:** 2026-10-31

## Context
The owner asked for logo ideas with "creative use of the 'o' for loop", a top 10+, and a whole identity: social logo, website, how it fits. Tone: warm, human, calm, a little playful, not techy, for non-technical people.

Three idea lists were written separately (Opus, Codex, Fable) and merged into fifteen drawn concepts (`brand/concepts/concept-sheet.svg`), and three were drawn in full: A, the Open O; B, Handoff; C, Circled. The product already had a character: the sage clay orb that presents, draws a loop round what it means, leaves an amber dot there and hops on a decision (`src/app/renderer/src/orb/`). The old icon was a full ring with an amber point sitting on it at half past one.

The owner, 2026-10-31: "Ok identity A is definitely best. Go with that. Also like the font for logo. Update the whole design of app with this style inspiration - or at least a polish pass of improvements. And maybe the idea of break in the circle for the dot as opposed to dot on top of circle - I like the break and think it looks better. So update graphics and animations to use that approach."

## Options
1. **A, the Open O**: the second o is a loop left open at half past one with an amber dot in the gap; it closes when you decide. One shape plus a dot, holds at 16 px. Risk: reads as a power symbol if the gap is drawn thin or at 12.
2. **B, Handoff**: an open o and a solid sage o. The clearest at any size. Risk: two dots are close to Flickr, and the person ends up as the outline.
3. **C, Circled**: the clay orb, circled by a hand-drawn pen line. The warmest. Risk: the weakest at 16 px, and the icon has three parts.

And for the dot, once A was picked: on top of the ring (the old icon, and the board's "decided" state), or in a break in it.

## Choice
**A, with the dot always in a clean break, never on the ring.** One construction everywhere (`brand/README.md` has the numbers): stroke 0.19 of the diameter, a dot 1.3 times the stroke centred on the ring's centreline at 45 degrees (half past one), half a stroke of clear space to each round arc end, so a 91 degree break; 0.75 of a stroke at 16 to 32 px; in the wordmark, Figtree's own stroke and 0.3 of clear space, so "loop" never reads as "locp". Closed (a decision) is not a full ring: the arc sweeps round to a quarter of a stroke from the dot, so the loop reads whole and the dot still sits in it.

- **One source:** `brand/tools/openo.py` draws the brand files, both apps' icons, the iOS wordmark, the website's assets and its motion CSS, and the constants the apps use (`src/app/shared/open-o-data.ts`); `test/open-o.test.ts` keeps the TypeScript, the Swift and the generated files the same shape.
- **Motion:** working, the loop turns slowly (6 s a turn) with the dot riding in its break, and the spinner is the same; closing, the dot settles, the arc sweeps shut on the orb's spring (`ORB_SPRING`) and the mark hops. Reduced motion: nothing turns, closing is a cross-fade. The orb's loop round the work, the explainer's loop and the in-page Claude ring all leave the same break round their dot.
- **Type:** Figtree for the Mac app's interface and Fraunces for Claude's words and each screen's one title, bundled (SIL OFL). The iPhone keeps SF for its interface (the platform norm) and uses Fraunces for big titles.
- **No screen is plain white with text** (the owner, later the same day: "design to be top level. Take inspiration from top apps"): Home's hero is a colour field (paper washed with sage, warmed with amber when Claude is ready) with a big quiet Open O as its structure, turning while Claude builds; pre-join sets the meeting's details in a pool of sage light with the loop behind them; the after screen closes the loop in a glow. The titles there are Fraunces display. Calm still wins: one field per screen, the loop at 8% and its dot softened, nothing new to click.
- **Colour roles unchanged:** sage is Claude and the brand, amber is rare and means you or the moment, red only means leave or broken. Where the mark is a status (the spinner, "building") it's one colour, without amber.

## Why
- A carries the product's promise in its shape (Claude shows the work, then you decide) and gives the brand a verb people already use: close the loop. It's the smallest step from the old icon.
- The break makes the dot part of the loop rather than a sticker on it, reads at 16 px on paper and on dark, and gives three honest states without a second shape: working (it turns), waiting for you (the dot in the break), decided (the arc swept round it).
- Figtree is the wordmark's own face, so the app and the name match; Fraunces gives Claude's words a warmer voice than the system serif. Both are free and small (28 KB and 195 KB).
- Revisit if first users read the mark as "power" or "loading" (B is the safe fallback), or if Figtree at 13 px reads worse than SF for long sessions (go back to SF for the interface and keep Figtree for the brand).
- Not done: no trademark search; a type designer should do a final spacing pass on the wordmark. The owner's note of 2026-10-29 puts the public site and brand sources in `intheloop-private`; they're here until that move.
