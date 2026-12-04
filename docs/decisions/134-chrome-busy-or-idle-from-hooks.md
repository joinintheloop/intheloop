# 134: In the Loop for Chrome knows busy or idle from the session's own hooks

- **Status:** accepted
- **Date:** 2026-12-04
- **Works with:** ADR-113 (In the Loop for Chrome)

## Context
The panel said "Claude is on it" from its own last send: work started by a prompt typed in the terminal never showed, and the line went away only when Claude used the `reply` tool. Ticket #191 (B41) is one of the three things the launch plan says must be built before the Show HN.

## Options
1. **Guess from the channel:** busy from feedback until `reply`. What it did; blind to the terminal.
2. **Watch the session's transcript file** in `~/.claude/projects/`. Works without changing how Claude Code starts, but the end of a turn has to be inferred from the file's shape, which is not a documented interface.
3. **Claude Code hooks for this run only** (chosen). `loop` passes `--settings` with `UserPromptSubmit` (busy), `Stop` and `StopFailure` (idle), and `Notification` matched to `idle_prompt` (idle, for a turn interrupted with Esc, which has no `Stop`). Each runs `light/bin/hook.mjs`, which finds the session's server by `LOOP_RUN` (an id `loop` puts in the environment Claude Code passes to both its hooks and its MCP servers) and posts the event's name.

## Choice
Option 3. The server keeps one state (`busy`, `by` panel or terminal, `queued` for feedback that arrived mid-turn) and sends it to the panel live and on connect, outside the thread's backlog. Feedback that arrives while Claude is idle marks it busy at once; mid-turn it is marked queued, and the turn's `Stop` hands it on. Until the first hook arrives the panel keeps its old guess, so a session whose hooks didn't load is never stuck on "working".

## Why
- Hooks are Claude Code's documented way to observe a session. `--settings` adds them for this run and leaves the person's own settings and hooks alone, as `--mcp-config` does for the server.
- The hook sends only which event happened and whether the prompt was the panel's own channel event, never the prompt's words.
- Checked on Claude Code 2.1.334 with a real `claude -p` run: the server saw busy (terminal) and then idle at the end of the turn.
- Cost: one short `node` process per prompt and per stop. Revisit if Claude Code exposes a session's state to channels directly.
