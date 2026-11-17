# 113: Loupe, a light version: point at the page, tell the terminal

- **Status:** accepted. Renamed 2026-11-16 to **In the Loop for Chrome**, with `loop` as the command (ADR-115); read "Loupe" and `loupe` below as those. The "what exists" list covers Anthropic's own tools only: at least six third-party tools did the same thing by then (`docs/brain/research/2026-11-16-point-and-tell-tools.md`).
- **Date:** 2026-11-15
- **Works with:** ADR-112 (clicking the work on stage), ADR-060 (the identity)

## Context
The owner, 2026-11-15: "what about just a chrome extension that interacts as a layer between Claude code chats in terminal and a website / artifact … that lets you be on the website and give feedback directly to the claude terminal … so all work is still Claude Code in terminal." And: "may want to have just this launch individually, but alongside the bigger option too."

In the Loop asks a lot before its first payoff: a Mac app, a meeting, voice. People who already build in Claude Code need only one piece of it: react to the work where they see it.

What exists (checked 2026-11-15, Claude Code 2.1.325):
- Claude in Chrome runs terminal → browser. Nothing in it sends what the person clicks back to the session.
- Artifact comments reach a watching session, for artifacts only.
- **Channels** (research preview) let an MCP server push a message into a running session: `notifications/claude/channel`, a reply tool, and permission prompts relayed out. A custom one loads with `--dangerously-load-development-channels server:<name>`, behind a warning at each start.

## Options
1. **A Chrome extension and a channel server** (chosen). The only way to wake an idle session with a message. Costs: a preview protocol, and the startup warning.
2. **Hooks or a polled inbox.** A Stop hook can hand Claude waiting feedback with no flag, but only when a turn ends; an idle session never hears it.
3. **Type into the terminal** (tmux `send-keys`, AppleScript). Works on any session, breaks on focus, quoting and any prompt on screen.
4. **A mode of the Mac app.** Keeps one product, but puts the light thing behind the heavy install it's meant to avoid.

## Choice
1, in `light/`, with no dependencies and no imports from `src/`, so it can ship alone.
- `light/bin/loupe` starts `claude` with the channel registered for that run (`--mcp-config`), so nothing is written into the project.
- `light/server/channel.mjs`: MCP over stdio by hand, and HTTP on 127.0.0.1 (first free port, 47100–47119) for the extension. One per session.
- `light/extension/`: a side panel (session, thread, pins, Point, Send) and a picker injected on Point. A pin carries the note, the element (selector, text, size, styles) and a screenshot.
- Requests are accepted from this extension's Origin, or with an `x-loupe` header and no Origin (Chrome sends no Origin on an extension's GET), never from a web page.
- It wears the Open O and the app's colours and type: one family, two sizes.

## Why
- It is the same promise as the app, "see the result, react to it" (`docs/brain/philosophy.md`), at the smallest size, and it reaches people the app doesn't: those already in a terminal.
- Measured: a pinned note reached a live session, Claude edited the page and replied in 16 s.
- Separate code keeps a standalone launch open and keeps a preview protocol out of the app.

Revisit when channels leave preview or change shape; if Anthropic's allowlist is the only way past the warning; or if the app's own stage wants the same pins between meetings (then the pin format moves to `src/core`).
