# 084: Getting back to the work: a library, a search, presenting, and no placeholder

- **Status:** accepted
- **Date:** 2026-11-01

## Context
Two asks from the owner on 2026-11-01. First, the Work view of a brand-new loop ("Learn something") listed "Pages › New project · index.html" and showed a plain white page reading "Nothing here yet. We'll build it together.": the project template's placeholder, listed as if Claude had made it. Second: "if artifacts are created between meetings, such as a powerpoint, logo, etc., like the big work that is being presented, should have easy way to come back to it, start it, search it, etc."

Before this, the only ways back to the work were the hero's "See the work" (only for the loop Home happened to feature, and only when it had work) and the stage's Work menu during a meeting. The phone had each loop's Work grid, but no way across loops, no search, and nothing said what was new.

## Options
**The placeholder**
- A. **Mark it and skip it.** The template's page carries `<meta name="inloop-placeholder">`; projects made before have the old page word for word, which is recognised exactly. `listWork` leaves either out, so every consumer (the Work view, Home's `workCount`, the phone's shelf, the stage's menu, work-shots, evals) agrees a new loop has made nothing.
- B. Stop shipping a placeholder at all. The meeting stage and the site server expect `site/index.html` to exist from the first meeting, so this would ripple through the stage, the phone's stage pictures and screenshots.
- C. Keep listing it and only restyle it. Still lies about what Claude has made.

**Where the library lives (ui-principles: four screens)**
- A. **A sheet over Home** ("Work", ⌘F, in the sidebar's footer with Moodboards and Settings) for every loop, and **search in the Work view's sidebar** for one loop. Opening a piece goes to its loop's Work view; a deck can go straight to presenting.
- B. A fifth top-level screen for the library. Against rule 1.
- C. Only per-loop search. Doesn't answer "across all loops".

**Search**
- A. **Local, in-memory, built from `site/`.** Titles, kinds (with their everyday names: "powerpoint" finds decks, "logo" finds images), loop names, and the words inside pages, decks, documents and sheets, read once per file version (by mtime and size) and kept while the service runs (`src/core/work/library.ts`, at most 600 files, 20,000 characters each). Every word must match somewhere; title matches rank first.
- B. A persistent on-disk index (SQLite FTS). Faster for thousands of files, but a loop has tens, and it's another thing to keep in step with git.
- C. A hosted or model-backed search. Costs money and sends the work off the Mac.

**Presenting**
- A. **The piece on the whole window, the window full screen**, a floating bar with the slides and Done (Esc), fading while the pointer is still; the arrow keys, Space and Page Up/Down move a deck. The native shell gets `app.fullScreen(on)`; elsewhere the page asks the browser.
- B. Open it in the browser. Leaves the app and loses the deck's controls.

**The phone**
- A. **The loop page's Work gets a search and New marks; the Loops tab gets "Search all your work"**, which pushes the library (search, kind filter, new first). No new tab. A new read, `work:library`, behind the capability `work-search`; the phone filters by name and kind itself, and asks the Mac for the words inside.
- B. A fifth tab. Not justified: the library is a way into the loops' own work, which lives under Loops.

## Choice
A in every case.

- **What's new** is anything changed after the loop's last meeting (`lastMeeting`), or everything before the first. The Work view says "3 new since your last meeting" and marks each piece; the library groups "New since your last meeting" and "Earlier"; the phone does the same from its own `LoopSummary.lastMeeting`.
- **The empty Work view** is the loop on the brand's field: its picture, title and goal, what will appear and when ("Claude makes things between meetings. After your first meeting, what it builds shows up here."), the kinds that can appear, the next meeting, and Home's one action for that loop (Start first meeting, Join now…). "See the work" now shows for every featured loop, so a new one leads here rather than nowhere.
- **The template page** is restyled for anything that still serves it (the first meeting's stage, a browser): the field, the Open O, no external assets, "Nothing made yet".
- **Protocol** (PROTOCOL stays 2, all additive): the method `work:library` (`[{ query?, project?, kinds? }]` → `WorkLibrary { items: WorkHit[] ≤ 40, total }`, each hit a `WorkPiece` without its thumbnail plus `project`, `projectTitle`, `isNew`, `snippet?` ≤ 240), the capability `work-search`, and the window's optional `workLibrary` and `app.fullScreen`. The hub clips the answer itself, so it fits a Connect receipt (64 KB) with room to spare. It's a read: not in the ledger, not queued.

## Why
- The placeholder was the bug the owner saw, and every consumer reads `listWork`, so one rule there fixes the Mac, the phone and the stage menu together.
- A sheet and a sidebar search add no screen and no persistent control to the meeting; the Work view was already where a loop's work lives.
- A loop's site is small; reading its text once per version costs milliseconds and nothing leaves the Mac, which keeps Connect's end-to-end promise and costs nothing.

## Consequences
- A builder that keeps the placeholder's meta tag while editing the page would hide its work; the tag's comment says to replace the whole page.
- The search doesn't read PDFs or images (only their names). OCR or PDF text would be the next step if the owner asks.
- Phones paired with an older Mac search names only and say so.
