# 108: Brain and In the Loop share moodboards

- **Status:** accepted
- **Date:** 2026-11-09
- **Works with:** ADR-056 (moodboards and the inbox), ADR-022 (Connected tools), ADR-003 (guards), ADR-059 (no project MCP servers)

## Context
The owner, 2026-11-09: "make it friendly and connect to in the loop. Sync with moodboards, show connection in settings, etc". Brain is the owner's other app: one folder of plain markdown notes and saves (Apple Notes, articles, Instagram and Chrome saves), with a helper that sorts them with Claude, a privacy gate that holds back anything sensitive, and an MCP server any Claude can use. Both apps run on the same Mac. In the Loop's moodboards are the person's taste for a loop; Brain is where most of that taste is first saved.

"Brain" is a different thing from In the Loop's own brain (ADR-017: About me, memory, a loop's notes). In code the notes app is `brainApp` (config, IPC) and `fromBrain` (a pin), and in copy it is always "Brain", the name the person sees in its own app.

## Options
**How Brain's notes get onto a moodboard.** (1) Brain writes an inbox entry, as the phone and the kickoff do: `from: 'brain'`, always with a target, and `brainNote`, the note's id. (2) In the Loop reads Brain's vault and offers notes in its own window. (3) Brain calls an In the Loop method over its service. The inbox is the place ADR-056 left for "other writers", it needs no running app (a save waits until In the Loop starts), and the filer already honours a target without a model call. Option 2 would put a second notes browser in a four-screen app and make In the Loop parse Brain's files; option 3 needs both apps running and a new local socket.

**How pins get into Brain.** (1) Brain's helper reads each board's `items.json` and writes saves with its own save writer. (2) In the Loop writes markdown into Brain's vault. Option 1 keeps each app the only writer of its own files: Brain's privacy scan runs on every pin as it comes in, and a pin holding a secret is held in Brain like any other note. Option 2 would make In the Loop responsible for Brain's front matter and its rules.

**What In the Loop reads of Brain.** Only what Brain publishes for other apps: `vault` from Brain's settings file, the helper's heartbeat, `_brain/intheloop.json` (counts and switches), and `helper-here.json` in Brain's local state folder (how to start its MCP server). Never a note. Option B, reading notes directly, would bypass Brain's privacy gate, which is the one thing Brain promises.

**Letting Claude search Brain while it builds.** (1) Brain's MCP server, read-only tools only, behind a switch that's off. (2) Always on when Brain is found. (3) Not at all. The builder runs with `strictMcpConfig` (ADR-059) and a guard that allows only named tools, so adding Brain is one server and six exact tool names (`search`, `read_note`, `list_topics`, `get_topic`, `recent`, `related`); `add_to_inbox` and the sorting tools are never allowed. Brain's MCP server already hides held notes. Off by default because notes are personal and a loop may be shared or built for someone else (option 2); option 3 leaves the builder guessing at taste the person already wrote down. The command comes from `helper-here.json`, which Brain's helper writes on this Mac and which never syncs, and In the Loop checks both paths are absolute, exist, and are a Python and `brain_mcp.py`, so a file arriving through iCloud can't choose what runs. The planner and the host don't get it yet.

**Where it shows.** Settings › Connected tools, above the claude.ai tools, as a Brain block: connected, its helper isn't running, update Brain, or not on this Mac; where the notes are; what syncs in one sentence; and the one switch. Option B, its own Settings pane, adds a pane for one switch; option C, Beta, would hide a finished feature. Pins from Brain carry a small "from Brain" tag (the same tag a sub-loop's inherited pins use) and their sheet says "Pinned by you, from Brain". Nothing else in the window changes (ui-principles: no new screen or control).

## Choice
All the first options. In code:
- `InboxEntry.from` gains `'brain'` and an optional `brainNote`; `MoodItem` gains an optional `fromBrain: { note }`, kept through moves (ADDITIVE: older boards and the phone ignore it).
- `src/core/brain-link.ts` finds Brain and its MCP server; `config.brainApp.search` (default off); `brainapp:get` and `brainapp:set` on the service; the builder adds the server, the tool names and one line saying notes are data.
- Copying pins into Brain is Brain's switch, in Brain's Settings, and Brain's job (in Brain's own private repository): every ten minutes, or at once from Brain's Copy now, never copying back what Brain sent.

## Why
- One more writer of a file contract that already had three, and no new process, socket or timer in In the Loop.
- Brain's privacy gate stays the gate: only notes it lets reach Claude can be sent, because In the Loop shows moodboards to Claude, and In the Loop's agents see Brain only through Brain's own MCP server.
- No cost: no model call either way. A Brain save is filed by its target; the search switch spends builder tokens only when Claude chooses to search.
- Revisit if Brain runs on a different Mac from In the Loop (both read local folders), if the planner or host should search Brain too, and if people want a pin removed in In the Loop to leave Brain as well (today it stays, as a note they kept).
