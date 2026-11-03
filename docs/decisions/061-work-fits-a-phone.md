# 061: Work fits a phone: decks become cards, and the builder gets a phone check

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner, planning for the iPhone: "the presentation is set up so it can be optimized for mobile display. So instead of the 16:9 type of dimensions you'd have on a desktop … based on screen width, it adjusts and kind of just fits … In the Claude app some of the artifacts are too wide for phone and it's a bad experience. So want to ensure harness guides and fits."

Decks were a fixed 1280×720 frame scaled with `transform`. At the phone's 390 px stage that is about 0.29 scale: 28 px bullets read as 8 px. Documents already reflowed; sheets scrolled in their box; nothing checked builder-written pages at phone width, and the builder's mobile screenshot was a picture it had to judge by eye.

## Options
For decks:
1. **Responsive CSS in the same markup**: a media query turns the scaled slide into a column of full-width, screen-tall cards with fluid type.
2. **A second renderer** for phones (a separate `?phone` page). Two outputs to keep in step, and the ids and anchors could drift.
3. **Ask the builder to write mobile-friendly decks**. The deck format is Markdown; the layout is ours, so the fix belongs in the renderer.

For the check:
1. **Deterministic measurement** in the page (widths, font sizes, card heights) at 390×844.
2. **A model looks at the mobile screenshot.** Costs tokens on every commit and is not repeatable.

For getting it to the builder:
1. **In `commit_task`'s result.** Every commit is checked without the builder having to remember; no new tool for the guards.
2. **A `check_fit` tool.** The builder could check before committing, but would have to choose to.

## Choice
Decks option 1, check option 1, delivery option 1.

- **When:** `(max-width:700px),(max-aspect-ratio:4/5)` (`PHONE_DECK_QUERY`). Under 700 px a 16:9 slide is under half size; a tall view gets cards too.
- **Cards:** each slide is at least a screen tall (`--card-h`, the window's height set once per width, ignoring growth past 1.5×: a native full-page screenshot grows the view to the page and would otherwise stretch every card, and the iOS URL bar would make cards jump). Scroll snap, one per screen. A slide with more than fits grows taller rather than clipping, and the check calls that a problem.
- **Inside a card:** `clamp()` type (body 17–22 px, titles 32–46 px), columns written as inline grids or flex rows (or `.cols`, `.columns`, `.grid`, `.split`, `.row`) stack, images go full width, tables scroll in their own box (cell ids kept), notes stay hidden and the prev/next buttons go (you swipe).
- **Where the deck is:** the hash, `.slide.on` and `inloop:slide-at` follow the card in view; cards passed during a programmatic scroll aren't reported, so the meeting doesn't hear slides nobody chose.
- **Phone stage pictures** of a deck load it with `?card`, which shows only the slide's own card, and the picture is exactly that card (`windowFor`'s `card`): "show slide 3" is one card, slide 9 isn't past a full-page shot's 6000 px limit, and pointing boxes come from the reflowed page.
- **Sheets:** stay a scroll box (cards would lose the grid the cell ids name), with the row numbers sticky, the first column sticky too when every label is 24 characters or fewer (a long URL frozen there would cover the rest), and long text cells wrapping at 240 px. Their headers are 14 px on a phone so the check stays quiet on our own chrome.
- **The check** runs after the commit, outside the commit's in-flight set (a paused build never waits on it), on at most 8 pages, within 45 s, and never fails the commit. In the Mac app it uses the WebKit screenshot provider at 390×844, not full page, with the page posting its results.

## Why
- One markup means the ids (`#slide-3`, `#s3-2`), anchors (`{@price}`), pins, before/after and pointing are the same on both layouts; the phone's toggle on the Mac and the phone itself show the same thing.
- Measuring is free, fast (about a second a page) and repeatable, so it can run on every commit and in `work-shots`, and its findings are specific enough to fix ("Slide 4 is taller than a phone screen (1,130px of 844px)").
- Revisit: if real decks need a phone-specific arrangement (a chart that should become a list), give the deck format a way to say so; if the builder ignores warnings, consider holding `done` on problems the way receipts hold it (ADR-042). Tap targets stay warnings: a desktop-first page's nav links are fiddly, not broken.
