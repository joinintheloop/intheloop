# 011: Before/after screenshots are rendered from git, not stored as you go

- **Status:** accepted
- **Date:** 2026-10-28

## Context
M5's "what changed" opening should start each meeting with before/after screenshots of every change since the last one. The M5 proposal planned to take a screenshot at the end of each meeting and compare against it. That gives one before/after for the whole site, doesn't work for projects that already exist, and stores images that might never be looked at.

Every builder change is already its own commit with `InLoop-Run` and `InLoop-Task` trailers (ADR-003), and screenshots already run in the app process against a loopback server that serves only `site/` (M1).

## Options
1. **Screenshot at the end of each meeting**, compare against now. One image pair for everything, so a meeting with five changes can't show them one at a time.
2. **Screenshot after each builder commit.** Per-change pairs, but only for commits made after this ships, and images pile up in every project.
3. **Render from git on demand.** The site at commit X is `git archive X -- site`, unpacked into a temporary folder and screenshotted. A change's before is its parent commit, its after is the commit itself. Results are cached under `.inloop/shots/`, keyed by the full commit sha.

## Choice
Option 3. `changesSince` lists the builder commits after the last meeting ended. It leaves out the meeting's own commit and the live edits made during it, which the person already saw. `shotAt(sha, page)` renders one page at one commit. The opening shows the changes as a grid of screenshots you can click or name; each change has a before/after slider and a "Why this changed" link into the trace viewer's why chain for that commit (ADR-009). The host shows these with a new `show_segment` tool that puts a prepared script segment on stage by id.

## Why
- **Per change, for any history.** Any two commits can be compared, including in projects created before this existed.
- **Never stale.** A shot keyed by a commit sha shows exactly that commit forever, so the cache needs no invalidation. The app warms it after each build and again while the host opens the meeting, so the first screen doesn't wait.
- **Read-only.** `git archive` reads the object store; there's no checkout, so a running build or the live preview is never disturbed. The model can name shas and pages (a before/after is a stage item), so shas must look like hex and pages like plain `.html` paths before anything reaches git, and `changedFiles` refuses anything git could read as an option.
- **Choosing the page:** the first HTML page the commit touched, else the home page (a stylesheet-only change shows there). The shot is desktop width, full page, capped in height like the builder's own screenshots.
- Revisit if sites get a build step (the archive would need building before it can be screenshotted), or if projects stop being static sites.
