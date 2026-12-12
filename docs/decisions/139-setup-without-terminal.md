# 139: Setting up Claude Code without Terminal

- **Status:** accepted
- **Date:** 2026-12-11
- **Ticket:** B35 (jackinthesandbox/intheloop#185)

## Context
Connect Claude asked people to paste `curl -fsSL https://claude.ai/install.sh | bash` into Terminal, and, on their own login, to open Terminal again and type `claude` to sign in. That is the one place "consumer easy" still meant a terminal. ADR-002 says the app never implements a login flow, never reads Claude Code's credentials and never stores tokens; ADR-021 says the DMG doesn't redistribute Claude Code.

## Options
1. **Keep the Terminal steps.** Nothing new to maintain; the step most non-technical people stall on stays.
2. **Bundle Claude Code in the DMG.** No download, but it redistributes Anthropic's software (ADR-021 rejected that) and the copy goes stale.
3. **The app runs the same installer and Claude Code's own sign-in for the person.** A button runs the installer line with no terminal; another runs `claude auth login --claudeai`, which opens the browser on claude.ai and takes the answer on Claude Code's own localhost callback.
4. **Our own OAuth flow** to claude.ai. What ADR-002 rules out.

## Choice
Option 3, in the Mac shell (`ClaudeSetup.swift`), with Terminal kept as the fallback behind "Or install it from Terminal".

## Why
- It's the exact installer the page already told people to run, from claude.ai, so nothing new is trusted. `pipefail` means a failed download fails instead of handing bash an empty script.
- Signing in is Claude Code's own command. The app never sees a token: it waits for the process to end, then asks `claude auth status --json` as before (B4). ADR-002's line holds.
- `claude auth login` (2.1.340) was run with no terminal and stdin closed: it opened the browser by itself and waited on `http://localhost:<port>/callback`, so no code needs pasting.
- Sign-in only finishes the login route the person already chose, or the "I already use Claude Code" disclosure. The API key stays the default (ADR-002, M6); making a Claude plan the headline route is the owner's call.
- Limits: the install gives up after 5 minutes, the sign-in after 10 (the person is in the browser). A second sign-in click starts over; Cancel stops the waiting process.
