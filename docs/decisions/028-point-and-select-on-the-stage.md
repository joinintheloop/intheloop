# 028: Point and select on the stage, with one ring

- **Status:** accepted
- **Date:** 2026-10-30

## Context
Pointing at part of the stage meant pressing "Point at part of the page" first, and nothing told
the person the stage could be pointed at (#20). The owner's direction: a click on the work drops a
circle and starts discussing it; ⌘-click uses the page, taught by a hint until it has been used a few
times; things meant to be chosen (decision options, a row of options, choices in chat) select on
click, with a different cursor. The upcoming orb presenter (#38) needs the same ring for Claude,
in a different style (solid pine with an amber dot, where yours is thinner, translucent and dotless).

## Options
**What a click on the work does by default**
1. Keep pointing as a mode you turn on (today). It's safe for pages, but most people never find it.
2. **Pointing on by default while work is on stage.** ⌘-click (or the Point button, now the mode
   switch) uses the page.

**Where the cursor and rings are drawn**
1. An overlay in the app window over the iframe. It's easy to style, but it can't set the cursor
   inside the page, and it has to mirror the page's scrolling, slide scaling and reloads.
2. **Inside the page**, from the injected stage client, in a shadow root that ignores the pointer
   and the page's CSS. Scrolling, scaling and reflow come for free. The app sends state over the
   existing validated `postMessage` channel and re-sends it when a page loads.

**Where "you've ⌘-clicked three times" is remembered**
1. In the person's brain (`about-me`). But that's text Claude reads every session, so a UI counter
   would be noise in its context.
2. **The app's localStorage**, like the go-next hint (`inloop.hint.next`).

## Choice
2, 2 and 2.
- `src/core/preview/ring.ts` is the one ring: `ringBox` (tested geometry: the stroke straddles the
  element's border and follows its radius; tiny elements are inflated; text blocks are ringed
  round their words) plus `window.__inloopRing.place/clear/hint` in the page. Kinds are `you`
  (your tile's teal, 1.5px, translucent, no dot), `claude` (3px pine and the amber dot, used now for
  the host's `show_on_stage` highlight) and `preview` (a faint ring on hover).
- The stage client (`STAGE_CLIENT` in `live.ts`) decides per region:
  - `[data-inloop="select"]` or `[data-select]` selects. The page handles the click, and the
    choice shows as a chip ("You chose …") that rides with your next turn (`chose` on the anchor).
    It never sends a turn by itself, because the page is untrusted and any script in it could
    post the message.
    The meeting's own decision cards are app-drawn, so a click there answers at once.
  - ⌘-click uses the page. A same-origin link opens in the frame, because the stage has no tabs.
  - Anything else points. The press is swallowed too, so fields don't take focus and buttons don't fire.
- Messages: `inloop:point-mode {on, hints}`, `inloop:pin` (re-pin after a reload),
  `inloop:clear-pin`, `inloop:meta`, `inloop:highlight` in; `inloop:pointed {…, at?}`,
  `inloop:unpointed`, `inloop:used`, `inloop:selected`, `inloop:escape`, `inloop:ring-at {low}`,
  `inloop:ready {page}` out. Rings redraw on scroll, resize and DOM changes (a slide change).
- Hints (`src/app/shared/pointer.ts`):
  - On the first point on a built page: "Pointing here. Talk about it, or ⌘-click to use the page."
  - After that, on links ("⌘-click to open it") and buttons, fields or links drawn as buttons ("⌘-click to press it"),
    until three real ⌘-clicks.
  - Never on decks, documents or sheets.
- A point on a canvas, video or embed carries `at` (fractions of the element), and a page choice
  carries `chose`. Both go into the anchor's description for the host (ADDITIVE fields).

## Why
- The first click on the stage now does the thing the owner asked for, and the cursor says so
  before any click.
- Drawing in the page is the only way to own the cursor there, and it means #38's orb lives in the
  same layer and reuses the ring rather than inventing a second one.
- Revisit if people often ⌘-click by accident, or need to type into a page during a meeting more
  than the Point switch allows. Also revisit if nested frames or PDFs on stage become common:
  points there land on the frame as a whole.
