# 012: The app's logic is a shell-neutral service, reachable over stdio

- **Status:** accepted
- **Date:** 2026-10-28

## Context
After M5 the owner asked whether Electron was still the right shell. It was picked for familiarity with React, which matters less when an AI writes the code. The goal is the best possible Mac app, with Windows later. Independent reviews (Fable and Codex) agreed the TypeScript core must stay, since the Claude Agent SDK exists only for TypeScript and Python. They disagreed on the shell: keep Electron for launch, or move to a native SwiftUI shell before it. Either way, about 500 lines of the Electron main process were the app's real orchestration (meeting → build, voice in, trace and calendar lookups, all the input validation) tangled with window code.

## Options
1. **Leave it in Electron's main process.** No work, but any other shell would have to reimplement the orchestration.
2. **Extract `InLoopService`**, used in-process by Electron and over a stdio JSON-RPC protocol by anything else.
3. **Run the service as a separate process for Electron too.** One code path for every shell, but an extra hop and a process to supervise, for no gain today.

## Choice
Option 2. `src/service/service.ts` holds everything the app does, behind `call(method, args)`, and validates every argument once for every transport. `AppChannel` moved there too; it never depended on Electron. `src/app/main` is now the shell only: the window, permissions, links and OS hand-offs (opening an invite is the shell's job; the service returns what to open). `src/service/stdio.ts` speaks newline-delimited JSON: requests, results, `UiEvent` notifications, and optional shell-played speech with completion acks (so a native shell can route speech through the same audio engine as the mic, for echo cancellation).

## Why
- It's needed whichever shell wins the native spike, and by the roadmap's phone and email channels.
- Electron's behaviour is unchanged: same IPC channel names, same validation, verified by both app smoke tests.
- stdout is protocol-only; all logging is redirected to stderr, because one stray `console.log` in core would corrupt the stream.
- Revisit option 3 if Electron stays and crashes in the main process become a problem (a separate process would isolate them).
