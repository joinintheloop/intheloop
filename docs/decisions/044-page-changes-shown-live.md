# 044: Page changes shown live, so the orb points at what changed

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The presentation scorecard (ADR-043) found the orb never points when a meeting presents a website change: `present-points-where-it-talks` scored 0/3, with 0 beats in every run. A page change comes prepared as a before/after (ADR-011), which is two screenshots, and the planner was told before/afters get `script`, not beats. Decks, which are shown live, pointed perfectly (23/23 beats on target). ADR-029 had deferred pointing on before/afters.

## Options
1. **A. Point on the "after" screenshot.** Record each `[data-anchor]` box when a screenshot is taken and let the orb loop that region of the image. Keeps the comparison, but needs anchor boxes cached beside every screenshot, anchors per commit (not today's page), the slider moved so the "after" side uncovers the part, scrolling inside the screenshot, a new kind of target in the overlay, and the scorecard taught to check it. The screenshot still can't be clicked or scrolled by the person.
2. **B. A live-page segment after the before/after.** No new machinery, but every change is said twice and the meeting gets a segment longer per change.
3. **C. Both.** The most complete and the most to build and to sit through.
4. **B′. Show the change on its live page instead,** when it added or moved a part with an anchor. The orb then points with the machinery decks already use.

## Choice
B′. A change segment may say `live: true` (with `use` of its prepared id); `checkDraft` turns its stage into its page, live (`{ kind: "site", page, caption, change: <sha> }`), and its beats are checked against that page's anchors. The planner keeps the before/after when the difference itself is the point: a new look, new wording, something taken away. The briefing lists each page change's anchors beside it. A live change keeps its caption and **Why this changed** (the stage's `change`).

## Why
- It's what a person would do: open the page and point at the new thing. The person sees exactly where it is on the real page, and can scroll or click it.
- Least new machinery: one schema field, one check, a prompt paragraph. Pointing, the page's measuring, `beats.heard` and the scorecard's on-screen probe all work unchanged.
- Measured (`--repeat 3`, Haiku host, Sonnet planner): `present-points-where-it-talks` went from 0/3 to 3/3 (pointing 10, 6 of 6 beats on target each run, overall 5.9 to 8.8); `present-never-claims-more` stayed 3/3 with no overclaims while the orb pointed at the unfinished button. The deck case and the planner cases were unchanged within noise (a control rerun of the unchanged branch scored the same).
- **Lost:** the comparison for changes shown live. The opening's overview still shows each change's screenshot, and the code-built script (the fallback) still uses before/afters.
- **Revisit** with A if people ask "what did it look like before?" on live changes, or for restyles, where pointing at a region of the "after" would help.
