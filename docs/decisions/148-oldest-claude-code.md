# 148: The app has an oldest Claude Code it works on, and updates it

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-021 (the person's own Claude Code), ADR-139 (setup without Terminal)

## Context
The app runs on whatever Claude Code is on the Mac. ADR-021 said to add a minimum version if the two drifted apart. They have, and in the worst way. Measured with `scripts/claude-code-floor.ts`, which runs two short sessions on each version with the options the host and the builder use:

| Claude Code | Host (Haiku 5.5) | Builder (Opus 5.5) |
|---|---|---|
| 2.1.144 | works | refused |
| 2.1.200 | works | refused |
| 2.1.280 | works | works (Opus 5.6 too) |
| 2.1.312 | works | works (Opus 5.6 too) |

The refusal comes from Anthropic: "Claude Code 2.1.200 does not support this model; version 2.1.280 or newer is required." So the first meeting goes well, and then every build fails.

## Options
1. **Only word the error better.** The person still finds out after giving a whole meeting.
2. **Build with an older model on an older Claude Code.** Quietly worse work, for a problem that takes a minute to fix.
3. **Check the version when connecting, and offer the update** (chosen).

## Choice
Option 3. `Account.status()` in the Mac shell runs `claude --version`. Below 2.1.280 the Connect step says so and shows Update Claude Code, which runs the same Anthropic installer as a fresh install. A meeting can't be joined until it's done. If the version can't be read, nobody is stopped on a guess. Claude Code's own refusal is also worded plainly wherever it still turns up.

## What it costs
- About a tenth of a second more each time the account status is checked.
- The number has to be raised when a default model or the SDK needs more. It lives in two places (TypeScript and Swift), and a test keeps them the same. Run the script when changing a model.
