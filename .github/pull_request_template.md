## Why

<!-- What problem this solves, in plain words. Link the issue: "Fixes #123". -->

## What changed

<!-- The change in a few lines. For a UI change: where it lives and what it replaced. -->

## How it was checked

- [ ] `npm run check` exits 0 (typecheck, lint and tests)
- [ ] UI change: before and after screenshots from `scripts/ui-shots.ts`, and it follows `docs/brain/ui-principles.md`
- [ ] A real decision: a record in `docs/decisions/`, and `docs/ARCHITECTURE.md` updated if it changes how the app works
- [ ] A prompt or tool change: the affected eval cases, before and after, with `--repeat 3`
- [ ] A new loop: `npx tsx scripts/loop-check.ts templates/loops/<id>` passes
- [ ] A review is posted on this pull request, with what was fixed or answered
