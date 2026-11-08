# 104: A simpler first screen for a new loop

- **Status:** accepted
- **Date:** 2026-11-07
- **Works with:** ADR-034 (freeform start), ADR-055 (the gallery and roles), ADR-065 (starting points), ADR-091 (shared loops)

## Context
The owner, 2026-11-07: "simpler 1st screen around setting up a new [loop]".

The new-loop sheet had grown to everything at once: the question and the box, then a three-column **Start from** gallery of eleven cards (From scratch as a tall pine card, eight templates, your own loops, a starting point, a shared loop), a paragraph on what the pick means for Claude's role, the name, meeting length and frequency, and "Part of another loop". At 1024×680 the box and two rows of cards filled the sheet and the rest sat behind a scroll with only a soft fade to say so; From scratch stayed the biggest, greenest thing even after you picked a template. The one thing you have to do, say what you want, competed with a dozen things you don't.

## Options
1. **Keep the gallery, trim it** (fewer cards, smaller). Still a choice to read before you can answer.
2. **Two steps** (box first, then a full gallery screen). Adds a step for the person who only wants to type a sentence.
3. **One question, one box, a short row of common starts, everything else behind one quiet link** (chosen).

## Choice
3, in `StartProject` (`Home.tsx`), so the sheet and the empty Home share it:
- **The first screen:** "What do you want to work on?", the box (Enter starts), and "Or start from" with five one-tap picks as chips, each with its loop's glyph and a short label so the row fits on one line at the smallest width: Learn something, A website, An event, A logo and brand, A goal to stick with (`QUICK_LABEL`; the gallery keeps the loops' full labels). A pick is a toggle; not picking is From scratch, as before. A GitHub link typed in the box still offers "Review it" right there. Then **More ways to start**, a quiet text link, and the footer (Cancel, Start first meeting).
- **Behind More ways to start**, unchanged and in the same sheet: the whole gallery (From scratch, every template and your own loops, a starting point with its paste-a-link review, a shared loop while the beta is on), what the pick means for Claude's role, the name, length and frequency, and Part of another loop. It opens in place under the box (the sheet grows, and the body scrolls with its usual soft edge); there's no way back to the short row, because nothing there is lost by staying.
- The name, length and frequency the first screen no longer shows still default exactly as before (named from the text, the loop's rhythm), and the first meeting still settles the rest.

## Why
Most people start by typing a sentence; the gallery was a reason to stop and read before doing that. Five picks cover the starts people reach for, and a chip says "this kind of thing" without the promise-and-deliverable copy each card carried. Keeping every other path one click away, in the same sheet, removes nothing anyone relied on: each capability is still reachable, and the ui-shots steps for them now click through the link. The row is fixed rather than learned so it doesn't move under the person's hand.
