# 002: Auth modes, with the shipped default deferred to launch

- **Status:** accepted; the shipped default was decided at M6 (see the end)
- **Date:** 2026-10-28

## Context
Jack would like the app to run on the user's existing Claude subscription by default, the way Claude Code itself does, and to support other providers too.

The Agent SDK docs say: *"Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead."*

OpenClaw, a popular open source agent, reuses the user's own installed `claude` CLI and its login, and its docs cite an informal OK from Anthropic staff. That is not published policy, and an earlier version of the same docs called it a user-choice risk.

The SDK runs a bundled Claude Code binary, which resolves auth in this order: `ANTHROPIC_API_KEY` > `apiKeyHelper` > `CLAUDE_CODE_OAUTH_TOKEN` > the credentials saved by `claude /login`. So if no key is set, an SDK process on a machine where the user has logged into Claude Code already runs on that login, without the app doing anything.

## Options
1. **Subscription login as the product default.** The best first-run experience, but it is what the docs say third parties may not offer without approval.
2. **API key only.** Clearly compliant, but it puts a billing setup in front of every new user, and a dev loop on API spend costs real money.
3. **Profiles, decided per user, with no OAuth code in the app.** Modes are `inherit-local-cli` (whatever the user's own Claude Code install is logged into), `api-key` and `gateway` (`ANTHROPIC_BASE_URL` + token). The app never implements a login flow, never reads the Keychain and never stores tokens.

## Choice
Option 3. **`inherit-local-cli` is the default during development** (personal local use). Which mode the *public* app defaults to is decided at M6, after asking Anthropic.

## Why
- It's honest about the policy without blocking development. The repo stays private until M6, so nothing is shipped before the question is settled.
- With no auth code of our own, there is nothing that "offers" claude.ai login. A user who has already logged into their own Claude Code is just running their own tools.
- Every run records `apiKeySource` from the SDK's init message, so traces always show which credential a run used.
- Other vendors aren't an auth question. They need a second runtime (ADR-001).

The README will state the policy plainly, whatever M6 decides.

## The shipped default (M6, 2026-10-28)
**The owner chose: an API key by default, with the person's own Claude Code login as an opt-in.**
- **First run asks for an Anthropic API key** (the "Connect Claude" step).
  - The key is checked against the free models endpoint, then stored in the macOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
  - It reaches the service only through its environment when the app starts it, and never touches disk, a config file or the window.
- **"I already use Claude Code on this Mac"** is behind a disclosure. It switches to `inherit-local-cli` with a plain note: Anthropic's terms for apps built on Claude don't clearly cover a personal login used this way, so the key is the supported route.
  - The app never reads Claude Code's credentials. It only checks that `~/.claude` exists, to warn if Claude Code isn't set up.
- **The choice travels as `INLOOP_AUTH`** (with `ANTHROPIC_API_KEY` for a key) and overrides the config file. The app strips any key inherited from the launching shell, so only the in-app choice counts.
- **Changing the choice restarts the service process,** except during a meeting or build.
- The CLI and dev runs keep reading `config.json`, so development stays on the developer's own login.
- **Why:** it's the route the SDK docs name for third-party apps. The cost display already switches to dollars on API billing (ADR-007). People who prefer their own plan can still opt in, knowingly.
