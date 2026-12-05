# #251: one real Claude Code session, end to end, on Vite and Next

2026-12-04. Real `claude` 2.1.337 (Sonnet 5.5) started with `light/bin/loop --permission-mode
acceptEdits` in a pseudo terminal, the extension in Playwright's Chromium, driven by
`scripts/light-real.ts`. Nothing played Claude Code. Each app was a fresh scaffold in its own git
repository:

- Vite 8.4 + React 19.3 (`npm create vite --template react`), pin on the `<h1>` in `src/App.jsx`.
- Next 16.5, Turbopack, App Router, with a small client component `app/Hero.tsx`; pin on its `<h1>`.

Each folder has the run log (`run.log`), what the session received and did (`session.txt`, from
its transcript) and the panel and page screenshots.

| Step | Vite | Next |
| --- | --- | --- |
| Session found by the panel | passed | passed |
| Note reaches the real session with file and line | passed: `Source: src/App.jsx:19:11` | passed: `Source: app/Hero.tsx:9:7` |
| Panel shows working, then quiet | passed ("Claude is on it", hidden after the turn) | passed |
| File changes, page shows it | passed (`src/App.jsx`, 1 line) | passed (`app/Hero.tsx`, 1 line) |
| Before and after pictures | passed (2 pictures, "Changed App.jsx") | passed (2 pictures, "Changed Hero.tsx") |
| Undo refused after a further edit | passed ("App.jsx changed again since, ...") | passed |
| Undo puts the file back, page shows the old text | passed (git clean, "Undone. App.jsx put back.") | passed |
| Claude gets the Undo notice | passed (acknowledged, no new edit) | passed |

## Found and fixed

- **The first reply waited on a permission prompt.** In the first Vite run (`vite-run1/`)
  Claude made the edit, then Claude Code asked in the terminal for permission to use
  `mcp__loop__reply`. The panel showed the prompt, but nobody answered, so after four minutes the
  run timed out with the file changed and no reply. Answering Allow through the panel's
  `/permission` let the turn finish. Fix: `loop` now allows `mcp__loop__reply` in the
  `--settings` file it already passes for the hooks (test in `test/light-channel.test.ts`). The
  rerun had no prompt for the reply tool.

## Notes

- Claude asked to run Bash (`git diff`, `curl` of the page) in both runs; the prompt showed in
  the panel and Allow there worked (`3b-permission.png`). That is the permission relay working
  with a real session, and expected under `acceptEdits`.
- In both runs Claude replied with `reload: true` (the panel's "Reload the page when Claude's
  done" is on by default), so the page reloaded. The hot-update-only path, where the after
  picture is taken on the change event at the end of the turn with no reload, was not exercised.
  [#253](../253/README.md) ran it with the box off: passed.
- On Next, Claude's reply said "Reload the page if it hasn't updated already", though the panel
  reloads it. Small wording point in the reply, not a failure.
- Startup in a terminal needs two answers the first time in a folder: Claude Code's trust prompt
  (default "No, exit") and the development channels warning. As documented.
- Each request was a one-line heading change; about 10 to 15 seconds from Send to the reply.
