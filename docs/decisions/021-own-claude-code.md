# 021: The app runs the person's own Claude Code

- **Status:** accepted
- **Date:** 2026-10-29

## Context
The packaged app (ADR-015) bundled the Claude Code binary from the Agent SDK's platform package, about 270 MB per chip. Claude Code is © Anthropic under Anthropic's legal agreements, not an open source licence. Publishing the source is fine, because npm fetches the binary for whoever builds it. Offering a DMG that contains it is redistribution, which Anthropic hasn't said is allowed.

## Options
1. **Ask Anthropic** whether bundling is allowed, and keep bundling meanwhile.
2. **Run the person's own installed Claude Code,** and ship no copy of it.
3. **Download it on first run** from Anthropic, the way the voice model downloads.

## Choice
Option 2 ("should use person's own claude code", the owner, 2026-10-29).
- **The DMG has no Claude Code in it.** `scripts/package-mac.sh` no longer copies or signs it, and a test fails if it comes back.
- **The service finds it** for every run (`src/core/runtime/claude-bin.ts`): the native installer's `~/.local/bin/claude`, then the older `~/.claude/local/claude`, Homebrew and npm locations, then `PATH`. The Mac shell sets `INLOOP_OWN_CLAUDE=1`, and a run without Claude Code fails with how to install it. `INLOOP_CLAUDE_BIN` still overrides the search.
- **Onboarding checks first.** If Claude Code is missing, "Connect Claude" shows the one-line installer and a Check again button, and won't continue without it.
- **Auth is unchanged** (ADR-002): an API key by default, or the person's own Claude Code login. Both now run through their install.
- **Development is unchanged:** the CLI and dev builds use the copy the SDK package brings, unless `INLOOP_CLAUDE_BIN` says otherwise.
- The Agent SDK's JavaScript still ships in the app. It is the library Anthropic publishes for building apps on Claude Code, and it's listed in `THIRD_PARTY_NOTICES.md`.

## Why
- Nothing of Anthropic's is redistributed, so there's no question to wait on before the DMG goes public. This is also how OpenClaw and other open source tools on top of Claude Code work.
- The DMG drops from about 230 MB to about 120 MB.
- People who already use Claude Code get the version they keep updated. Their own install also keeps the app current with Claude Code fixes without an app release.

## Costs
- One more step for someone who doesn't have Claude Code: a Terminal command. The app shows it.
- The app no longer pins the Claude Code version. The SDK and the person's Claude Code can drift apart; an old install may fail in ways the app reports only as a run error. Tested with Claude Code 2.1.312. If drift bites, add a minimum-version check to onboarding.
- Option 3 stays open if the Terminal step turns out to lose people.
