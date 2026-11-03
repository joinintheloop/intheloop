# 034: Freeform start, and the first meeting starts the loop

- **Status:** accepted
- **Date:** 2026-10-30

## Context
Starting a project meant picking one of five loop cards, with "Build a website" preselected, each bringing its own first-meeting questions (ADR-017, ADR-024). Looking at that sheet, the owner said: "those are fine as suggestions but first and default should be more freeform. maybe some rough setup and options. but don't force following a template. more about loop starting". Most things people bring (a thesis, a 40th, learning sourdough) don't fit a card, and a card's questions get asked even when the person already said the answer.

## Options
1. **Add an "Other" card.** Smallest change, but freeform stays second-class and the default is still a template.
2. **A free-text box first, loops as optional chips, and a default `open` loop whose first meeting agrees the project's own loop, saved to a project file the host writes through a typed tool.** One new shipped loop, one file, one host tool.
3. **Have a model pick (or write) a loop from the description at creation time.** Feels magic, but adds a model call before the first meeting and makes the choice invisible; the first meeting is a better place to settle it, with the person.

## Choice
Option 2.
- The sheet and the empty Home share one form: "What do you want to work on?", chips under it, a name filled from the text, meeting length and frequency inline. Nothing is preselected; a picked chip is removable.
- No pick is the shipped `open` loop. What they wrote goes to `project.json` as `description` and reaches the models through the brain digest.
- Every first meeting has a "How we'll work" segment: agree what Claude makes between meetings, what a good meeting looks like, and how long and how often to meet, then `save_loop`. `ProjectStore.saveOwnLoop` writes `loop.md` (locked, traced, capped, headings and angle brackets defused). Length and frequency become learned preferences, so preference resolution doesn't change.
- A loop's first-meeting questions become hints, never a checklist.
- Rhythm picked on the sheet is saved as learned preferences only if the person changed it, so a preference they set elsewhere still applies when they don't.

## Why
- It makes the template optional without losing what loops are good for: a picked loop still brings its builder and host guidance, and `loop.md` layers on top for everyone.
- The contract from ADR-024 holds: `loop.md` shapes what Claude makes and says, never its tools or where it writes. No guard reads it; the builder can't write it (it's outside `site/`); it's capped and defused like brain text. The same caveat applies as for loops: the host could be talked into writing something odd there, bounded by the person being able to read and edit the file.
- **Data model:** ADDITIVE. New optional `description` in `project.json`, new optional `loop.md`, a new shipped loop. Old projects keep loading as before (no `loop` still means website). New projects default to `open` instead of `website`.
- **Revisit** if first meetings often fail to save a loop (the `onboarding-open` eval measures this), or if people want to edit `loop.md` from the app rather than in a meeting.
