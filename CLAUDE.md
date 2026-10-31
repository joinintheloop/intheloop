# In the Loop: developing this repo

This file is for agents (and people) working **on** In the Loop. It is not the prompt the product's own agents get; those live in `prompts/` and `templates/project/CLAUDE.md`.

## What this is
A Mac app where you work with Claude in scheduled meetings instead of chat. `SPEC.md` is the original v1 spec, `docs/ARCHITECTURE.md` is how it actually works now, `docs/decisions/` explains every place the two differ, and `docs/ROADMAP.md` lists what comes after v1.

## Commands
- `npm run inloop -- <cmd>`: run the CLI from source (`new`, `doctor`, `process`, `build`, `prepare`, `meet`, `trace`, `why`)
- `npm run app:build && mac/build.sh`: the native Mac app (ADR-013), at `mac/build/In the Loop.app`. `npx tsx scripts/mac-smoke.ts scratch/home/crumb scratch/fakemic.wav` drives it end to end (pre-join, meeting, a WAV through the native voice pipeline). Its logs are in `~/Library/Logs/In the Loop/shell.log`; apps opened from Finder have no visible stderr, so look there first when audio misbehaves
- `npx tsx scripts/voice-timing.ts scratch/home/crumb scratch/fakemic.wav --fresh-plan`: drives the Mac app and reports Join → first sound, end of speech → first sound, and when each caption changed, from the shell log (milliseconds). Measure here before and after any change to speech; a little plan usage
- `npm run app:build && npx tsx scripts/ui-shots.ts`: screenshots of every screen and state (home ready/building/empty, pre-join, meeting, reading, decision, after) at 1440 and 1180 wide, in `scratch/uishots/`. Free; look at them after any UI change. WebKit can differ, so finish with mac-smoke
- `npx tsx scripts/work-shots.ts <project-dir>`: renders every piece of a project's work (pages, each slide of a deck, documents, sheets) through the stage's server, screenshots it to `scratch/workshots/`, and flags page errors, sideways scrolling and slides that overflow
- `npm run app`: the Electron app in dev mode (kept until the native app is packaged).
- `scripts/package-mac.sh arm64|x64 [--notarize <profile>]`: the self-contained, Developer ID-signed app and DMG in `dist-mac/<arch>/` (ADR-015). Check one with `INLOOP_APP="dist-mac/arm64/In the Loop.app" npx tsx scripts/mac-smoke.ts …`. The Intel build runs here under Rosetta, slowly. Each build needs about 1 GB free `npx electron-vite build && npx tsx scripts/app-smoke.ts scratch/fakemic.wav` drives it end to end with a WAV in place of the microphone
- `INLOOP_HOME=<home> npx tsx scripts/trace-smoke.ts [project]` drives the trace viewer against existing runs (free; build first)
- `npx tsx scripts/link-smoke.ts <project-dir>` drives M5 in the app on a copy of a project: calendar link → pre-join → what-changed overview → before/after → why. A short host meeting, so a little plan usage; build first
- `npm run format`: Biome is the only formatter here (100 columns, single quotes). Prettier isn't configured; running it reformatted 67 files to 80 columns once, and Biome keeps Prettier's expanded objects, so the cleanup was slow
- `npm run check`: typecheck, lint and tests, and it must exit 0 before any PR. Run it bare and read the exit code. Piping it through `grep`/`tail` hid a lint failure that was a real bug: an unused helper meant a permission fix never applied <!-- crutch: opus-5.5, 2026-10, merged with failing lint after reading filtered output -->
- `npm run eval [-- <case> --repeat 3]`: the eval suite (spends tokens; the builder case is about $0.30 per run). Use `--repeat` before believing a change helped
- `npm run inloop -- replay <run> [--rescore]`: re-run a past run against current prompts, or re-map it offline
- `npm run redteam`: live guardrail check

## The brain
`docs/brain/` holds what isn't code: the philosophy, durable things the owner said (`owner-notes.md`), and dated research. Read it before product decisions. When the owner states a lasting preference or direction, add it to `owner-notes.md` (quoted, dated). When you research or measure something, add `research/YYYY-MM-DD-topic.md`. Anything that shouldn't go public goes in the private companion repo, `~/Documents/intheloop-private/brain/` (`docs/brain/private/` here is gitignored as a fallback). `docs/brain/field/` is what the field says, delivered from the private ai-brain hub as weekly `brain/<week>` PRs; `/brain add <url>` sends a source there, `/brain apply` records what a claim changed here (ADR-023).

## Layout
- `src/core/`: everything headless. **No CLI or Electron imports here.** The Electron main process (M3), the eval runner (M2) and a future phone or email channel all reuse it, so anything UI-specific goes behind the `Channel` port.
- `src/cli/`: the commander CLI. Thin; it parses arguments and renders, and holds no logic.
- `prompts/`: versioned prompts. Every run records a content hash of these, so changing one is a harness change that shows up in traces and evals.
- `templates/project/`: copied into each new project at `~/InTheLoop/<name>/`. Product skills live at `templates/project/.claude/skills/`, **not** in this repo's `.claude/skills/`, because skills there would load into dev sessions on this repo.

## Rules of the road
- **Real architecture decisions get an ADR** in `docs/decisions/NNN-title.md` (use the `adr` skill): context, options, choice, why. A decision is "real" if someone could reasonably have picked differently.
- **Keep `docs/ARCHITECTURE.md` current** in the same PR as the change.
- **End of a work session:** append to `docs/DEVLOG.md` with the `devlog` skill. Plain language, since parts get published.
- **Branch + small PR per slice, squash-merged.** The squash message explains *why*. Never commit to `main`.
- **Every PR is reviewed and checked on GitHub before it merges.** CI (`.github/workflows/check.yml`) runs `npm run check` on each PR; wait for it with `gh pr checks <n> --watch`. Code changes get a Codex review, and its findings go on the PR with `gh pr review <n> --comment --body-file …`, with what was fixed or pushed back on. Why: reviews that only came back to the session left no record, and the repo's plan can't require checks, so this is the gate.
- **UI changes follow `docs/brain/ui-principles.md`:** four screens, one control bar, one side panel, and say it before you click it. The PR says where the change lives and what it replaced. Why: the owner approved many features at once and asked that the app stay as simple as a video call.
- **Several sessions share this checkout.** Stage files by name and never `git commit -a` or `git add -A`: a docs commit once swept another terminal's uncommitted Swift and renderer work into main (#7). Read `git status` before every commit and leave anything you didn't change alone. <!-- crutch: fable-5.1, 2026-10, swept another session's work into a PR with commit -a -->
- **Read the SDK, not memory.** The installed `.d.ts` at `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` is the source of truth for Agent SDK options. Several spec assumptions turned out wrong (see ADR-003).

## Changing prompts or tools
Run the affected eval cases with `--repeat 3` before and after, then `inloop eval compare`. Don't edit `prompts/` while an eval is running: sessions read prompts from disk when they start, so a mid-run edit contaminates the results.

## Gotchas
- Runs that make throwaway folders in the system temp directory (tests, smoke tests, evals) remove their own when they finish, and keep them only on failure. About 700 leftovers (~5 GB) once helped fill the owner's disk. A new script that makes temp folders must clean up after itself too. Each packaged build needs about 1 GB free: check `df -h` first.
- Launching the Mac app's binary straight from a terminal makes the terminal the "responsible" app for privacy prompts. Asking for speech recognition then gets the app killed (TCC: "must contain an NSSpeechRecognitionUsageDescription key"), even though the app has the key. Automated runs use `INLOOP_FAKE_MIC`, which never asks; to try real speech, open the app from Finder or with `open`.
- Under Rosetta, touching AVAudioEngine's voice processing raises an Objective-C exception that Swift can't catch. Engine setup goes through `Voice.guarded` (an `@try` shim in `mac/Sources/ObjCCatch`), and voice processing is skipped when translated.
- A new screen header that should move the window needs `data-drag-region`. The Mac app's WKWebView ignores `-webkit-app-region`, so the page reports drag regions to the shell, and only that attribute (plus the title-bar strip) counts (ADR-035). Anything clickable inside it is left out automatically; mark other clickable things `data-no-drag`.
- In the renderer, give effects braces. Newer Chromium returns a Promise from `scrollIntoView`, and an arrow-expression effect hands that Promise to React as its "cleanup" ("destroy_ is not a function").
- macOS waits on microphone permission even for Chromium's fake capture device, so automated runs can't use getUserMedia. Use `INLOOP_FAKE_MIC`.
- `canUseTool` is never called for tools that an allow rule or the permission mode already approved, and `dontAsk` mode never calls it at all. All guards live in the `PreToolUse` hook (`src/core/guards/`). Why: ADR-003.
- `total_cost_usd` and `modelUsage` on result messages are **cumulative** in streaming sessions. Take the latest value; never sum them.
- `options.env` **replaces** `process.env` for the Claude Code subprocess. Always spread `process.env`.
- A single-shot `query()` throws *after* yielding an error result (`error_max_turns`, `error_max_budget_usd`). Catch it, and still record the result.
