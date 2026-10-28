# 003: Guardrails in a PreToolUse hook, a builder with no shell, and app-owned git

- **Status:** accepted
- **Date:** 2026-10-28

## Context
The spec's guardrails were:
- `canUseTool` denies paths outside the project, `git push`, and network beyond the npm registry
- a Bash allowlist of `npm`, `npx`, `git status/add/commit/diff/log` and `playwright`

Three findings while planning (from reading the SDK docs, plus independent reviews by Codex and Fable) broke that design:

1. **`canUseTool` is the last of six permission steps**, and it's skipped for any call already approved by an allow rule or the permission mode. The docs: *"Auto-approved tools never reach canUseTool."* In `dontAsk` mode it's never called. Guards placed there would be silently bypassed.
2. **A command allowlist doesn't contain code execution.** `npm run` executes package scripts the agent can edit; install lifecycle scripts and `npx <pkg>` run arbitrary code; git runs hooks, filters and pagers, and `git -c …`, `git diff --output=…` and `-C` escape path checks. Any process started this way also bypasses the file-tool hooks entirely.
3. **`settingSources: ['project']` loads the project's `.claude/settings.json`**, including shell-command hooks. A builder that can write that file can give itself code execution on the next run.

## Options
1. **The spec's design** (canUseTool + Bash allowlist). Broken, for the reasons above.
2. **Bash with the SDK sandbox** (macOS seatbelt: filesystem and network allowlists for Bash). Real containment, but it needs verification on each macOS version, adds a startup failure mode, and a static site doesn't need a shell at all.
3. **No shell for the M1 builder.** File tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `Skill`), with everything that needs a process done by the app through custom tools: `commit_task` (git) and `screenshot_site` (Playwright).

## Choice
Option 3, with the checks layered in this order:
1. **`tools`** sets which built-ins exist at all. The host gets `[]`. `allowedTools` only pre-approves; it doesn't restrict.
2. **A catch-all `PreToolUse` hook** (`src/core/guards/hooks.ts`) is the single audit point:
   - it rejects tools not on the role's list;
   - it allows writes only inside `site/` (after resolving symlinks in the nearest existing ancestor, so new files and symlinked directories are both caught);
   - it blocks reads of `.git/`, `.env*` and app state;
   - it rejects glob patterns that escape the project.
   Every decision is traced as a `permission` event.
3. **Absolute-form deny rules** (`Edit(//<root>/plan.md)` etc.) as a declarative second layer.
4. **`permissionMode: 'dontAsk'`**: anything not pre-approved is denied rather than prompted.
5. **App-owned git:** fixed arguments, `core.hooksPath=/dev/null`, system and global config ignored, `GIT_*`/`CLAUDE*` stripped from the env.
6. **A Stop hook** blocks the end of a run once if the run's contract isn't met (a commit plus a task status change, or an explicit `NO_COMMIT:` reason). Code re-checks the contract after every run, because hooks don't fire when `maxTurns` cuts a run off.

## Why
- **Every layer is one the SDK guarantees to run.** No layer depends on a step that can be skipped.
- **Removing the shell removes the whole class of attacks** rather than filtering it. Every builder rule in the spec still works without one: screenshots, commits, task status and questions are all tools.
- The managed files are app-owned for a second reason: concurrency (see `ProjectStore`).

**Bash comes back only with a verified sandbox** (`sandbox.enabled`, `failIfUnavailable: true`, network limited to the npm registry), and only when a project needs a build step. That will be its own ADR, with escape tests through every allowed command.
