# 015: A self-contained Mac app, one download per chip

- **Status:** accepted
- **Date:** 2026-10-28

## Context
In development the app leans on things a developer has installed: Node and `tsx` to run the service, Homebrew's whisper.cpp plus a downloaded model for speech, Playwright's Chromium (a separate download of about 150 MB) for screenshots, and git. A public download can assume none of that. It also has to be signed with a Developer ID and notarized, which means signing every executable inside it with the hardened runtime.

## Options and choices
- **Running the service.** Choice: **bundle a Node binary and the service compiled into one JS file** (esbuild). The Claude Agent SDK stays a real package next to it, so it can find its Claude Code binary, which the app also points to explicitly (`INLOOP_CLAUDE_BIN` → `pathToClaudeCodeExecutable`).
  - Rejected: compiling the service to a single executable (Node SEA or Bun), which doesn't work well with the SDK spawning its own binary.
  - Rejected: requiring Node to be installed, which is a non-starter for most people.
- **Speech to text.** Choice: **Apple's on-device recognizer** (`SFSpeechRecognizer` with `requiresOnDeviceRecognition`). Nothing to download, audio stays on the Mac, and it works on both Apple Silicon and Intel. It costs a second permission prompt (speech recognition), asked right after the microphone and explained on the same screen. whisper.cpp stays as the fallback when on-device recognition isn't available, and for the CLI.
  - Rejected: bundling whisper.cpp (a static build per chip, plus a 140 MB model download on first run).
- **Screenshots.** Choice: **the app's own offscreen WebKit view** (`Screenshotter.swift`), reached through the stdio protocol (`shell: screenshot` → `screenshot:done`). A content rule list blocks every load except the loopback site server, the same containment as the Playwright route. Shots are 1x, full page, capped in height, so the builder's vision input is unchanged. Playwright stays for the CLI and evals.
  - Rejected: bundling Chromium (about 150 MB more), or downloading it on first run.
- **git.** Choice: **use Apple's command line tools,** which provide git. If they're missing, the lobby explains and offers Apple's installer (`xcode-select --install`).
  - Rejected: bundling git, which adds size and needs updates; the tools are free, come from Apple, and many people already have them.
- **Architectures.** Choice: **one DMG per chip** (arm64 and x64).
  - Rejected: a universal app. The Claude Code binary is about 270 MB per architecture, so universal would roughly double the download for everyone.

## Signing
Inside out, with the hardened runtime and a timestamp:
1. Node and the Claude Code binary, with `allow-jit`, `allow-unsigned-executable-memory` and `disable-library-validation`, since both compile JavaScript at runtime.
2. Then the app, with only `device.audio-input` and `device.camera`.

The DMG is signed too. Notarization runs when a `notarytool` keychain profile is given. `scripts/package-mac.sh arm64|x64 [--notarize profile]` does all of it.

## Why
Someone who downloads the app needs nothing else, except Apple's tools for git, which the app offers to install. Every piece that leaves the bundle (speech, screenshots) moved to an Apple framework that's already on the Mac, rather than to a bigger download.

Revisit if Anthropic ships the Claude Code binary as a universal build, or if an Apple framework appears that could do the builder's work without the Claude Code binary at all.
