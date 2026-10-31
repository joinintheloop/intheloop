# 036: Recovering when the service or the page fails, and who decides notifications

- **Status:** accepted
- **Date:** 2026-10-30

## Context
A Codex audit of the Mac app (items 09 and 36) found that when the Node service exited, calls waiting on it never returned, the bridge had no time limits, and the window was never told: a polished screen could freeze for good while only the menu bar item changed. WebKit's page process crashing or the page failing to load had no handling at all. Notifications shared one `build` identifier across projects, said "Claude is ready" whatever the build's outcome (the service even emits `failed` with "Claude is ready: 0 changes"), always played a sound, and reminders were never cancelled when a meeting moved. The owner's limit is "at most one nudge a day per loop" (`docs/brain/ui-principles.md`).

## Options
1. **Show the failure and let the person restart.** Simple and honest, but a one-off crash (a native module, memory pressure) becomes a full-screen interruption.
2. **Restart silently, forever.** No interruption, but a service that crashes on start loops, and a meeting in progress silently vanishes.
3. **Restart once by itself, then show the failure.** One automatic restart after 2 seconds; a second stop within a minute shows "Lost the connection…" with Restart. After any recovery the window reloads to home, because what it showed (a meeting, a build's progress) belonged to the process that's gone.

For notifications: keep the decisions in Swift (where they're posted), or move them to the service (where the projects, bookings and build outcomes are) and have the shell only post, replace and remove.

## Choice
3, and the service decides notifications (`src/service/notices.ts`). The shell reconciles its pending reminders against `notices:plan` whenever bookings may have changed, instead of tracking each change.

Drafts survive the reload by being handed to the shell every 2 seconds, not kept in `sessionStorage`: the shell outlives a crashed page process, and nothing depends on WebKit keeping session storage across one.

## Why
- One restart covers the common case invisibly (measured: under 3 seconds from the kill to a reloaded home) and can't loop.
- Reloading to home is the one safe screen; any other choice means reconciling every screen's state with a fresh service.
- Notification rules are testable in TypeScript, and reconciling against a plan handles held-early, rebooked, cancelled and app-was-closed alike.
- Revisit if the service gains a way to resume a meeting (then a recovery could return to it), or if drafts need to survive quitting the app.
