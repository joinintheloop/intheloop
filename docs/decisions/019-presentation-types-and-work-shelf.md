# 019: One stage for every kind of work, and notes between meetings

- **Status:** accepted
- **Date:** 2026-10-29

## Context
The stage could only show the website. The owner wants Claude to present whatever suits the work: websites (with a basic browser), slides, documents, spreadsheets, interactive pieces and other artifacts. Feedback should work the same on all of them: click a part, say or type what to change, and Claude gets it with a screenshot. They also want to work with Claude between meetings, not only in them. For docs, slides and sheets they chose Google Docs, Slides and Sheets.

## Options
1. **Google formats now.** This needs Google sign-in (an OAuth app, the `drive.file` permission, consent screens), and the work would live outside the project's git history, with no before/after and no pins inside Google's editor.
2. **Native Office files** (.pptx, .docx, .xlsx). They're hard to render on the stage, point at or compare.
3. **Web-native formats the builder writes in `site/`,** rendered by the same server the stage and screenshots use: `*.slides.md` decks, `*.md` documents, `*.csv` sheets, plus pages, images and PDFs as they are.

## Choice
Option 3 now, with Google as an export and sync step on top later.
- **Rendering:** `src/core/work/render.ts` turns decks, documents and sheets into pages, giving every part a stable id (`#slide-3`, `#cell-B4`, `#para-7`). That means pins, "looking at" context, before/after screenshots and the change overview all work unchanged. Decks are 16:9, one slide per screen, with speaker notes kept for the host. Sheets get column letters, row numbers and a highlighted total.
- **The Work shelf:** `listWork` lists everything a person would look at.
  - In a meeting, a bar over the stage is a small browser: the Work menu, back and forward, phone or desktop width, and slide controls for a deck.
  - Between meetings, "See the work" on Home opens the same stage with the shelf beside it.
- **Notes between meetings:** pin a part, write a note, and it becomes feedback with a screenshot, plus a plan task linked to it. The builder starts on it right away when Claude is free; otherwise it's done in the next build (the owner chose "act right away if small").
- **Teaching the agents:** the builder prompt says which format suits which work (a budget is a sheet, a pitch is a deck, a plan is a document), and each starter names its usual files. The host shows any of them with `show_on_stage` (`pitch.slides.md#3`).

## Why
- **Everything stays in the project's history.** Every piece of work is a file in git, so before/after, "why did this change" and pins work the same for a spreadsheet as for a web page.
- **No sign-in and nothing leaves the Mac.**
- **Measured:** a live build on a "Plan an event" project chose a sheet for the budget and the guest list, a document for the plan and a deck for the family pitch, all unprompted beyond the new guidance (`run_01m64kqxhkp873t9s3fkc90s4a`). `scripts/work-shots.ts` rendered all ten views with no errors or overflow.
- **Google later:** export a deck to Slides, a document to Docs and a sheet to Sheets, and read comments back, using `drive.file` (files the app created) to keep Google's review light. The stage model doesn't change. (Built in ADR-022, through the person's own Claude connectors instead of an OAuth client.)
