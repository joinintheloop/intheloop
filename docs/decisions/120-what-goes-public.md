# 120: What goes public: a partial repo, decided per folder

- **Status:** accepted (the history question at the end is the owner's call)
- **Date:** 2026-12-03
- **Works with:** ADR-062 (open source), ADR-115 (the organisation), ADR-023 (the field brain)

## Context
The owner: "open source - partial repo (get ready to make public, wait for me to flip)". A read of every doc, eval, fixture, script and comment as a stranger would read them (`docs/public-readiness-audit.md`) found the code, tests and evals clean, a handful of personal lines in the docs, and one file that is a personal log as a whole: `docs/brain/owner-notes.md`. The private companion repo (`intheloop-private`) already holds the launch plan, the video sources, the host-lab runs and the private brain.

## Options
1. **Everything public, reworded where needed.** Simplest; the owner's raw quotes (typos, capitals, places, other projects) stay in a file nobody needs to contribute.
2. **A partial repo, decided per folder** (chosen): what a contributor or a reader of the engineering needs is public; personal logs and plans live in the private repo.
3. **A separate, cut-down public repo** made by an export script (as `light/` is for In the Loop for Chrome). Cleanest history, but two repos to keep in step for the whole app.

## Choice
Option 2. Public: the app (`src/`, `mac/`, `ios/`, `light/`, `web/`), `prompts/`, `templates/`, `evals/` (every case and recorded run is synthetic), `fixtures/`, `examples/`, `scripts/`, `test/`, `brand/`, `firebase/`, and `docs/` including the ADRs, the devlog, the research and the field claims. Private (`intheloop-private`): the owner's notes (moved today; a pointer stays at the old path), the launch plan, the video sources, the host-lab runs, and anything about people or money. Agents keep adding the owner's direction to the private notes and record each decision here as an ADR, which quotes him where it helps.

## Why
- An ADR already carries the "why" of every decision, with the request that started it; the notes behind them add nothing a reader needs.
- The split is the one the private repo's `CLAUDE.md` already describes, so no new rule.
- Revisit if contributors ask for product direction the ADRs don't give (then a public, edited "direction" page beats publishing the log).

## History, decided at flip time
Rewording today's files does not change history: the old lines stay in old commits, and the diff of the rewording PR shows them. GitHub's pull request refs (`refs/pull/*`) also outlive deleted branches. `docs/FLIP.md` gives both ways (transfer as is, with a GitHub Support request for one pull request's refs; or a fresh-history export into the new organisation) and the owner picks one before the flip.
