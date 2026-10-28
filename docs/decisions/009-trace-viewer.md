# 009: The trace viewer reads JSONL on demand, inside the app

- **Status:** accepted
- **Date:** 2026-10-28

## Context
M4 asks for a trace viewer: a timeline of each meeting and builder run, the agent's reasons, and a way to answer "why does this change exist?". Traces are already `runs/*.jsonl` files with normalized events (ADR-004), and every hop from a spoken line to a commit already carries an id: the transcript line, `fb_…`, `task_…`, `run_…`, and the commit trailers. The open questions were where the viewer lives, whether it needs an index, and how much it should be able to do.

## Options
1. **Export to an observability tool** (OpenTelemetry into Langfuse, Phoenix and similar). Rich UIs for free, but it means a second process or a cloud account, and those tools model LLM spans, not "this sentence became this commit". The why chain would still have to be built.
2. **A standalone web viewer** (`inloop trace --serve`). It works without the app, but it's a second UI to maintain and you'd leave the meeting to use it.
3. **A panel in the app, reading the JSONL files on demand.** It opens over the meeting (⌘⇧D) without interrupting it, follows a live run, and the same read functions back a CLI command (`inloop why`).
4. **Option 3 plus a SQLite index** for fast queries across runs.

## Choice
Option 3. `src/core/trace/explore.ts` turns traces into runs, timelines and why chains; the app and `inloop why` both call it. There's no index, and the viewer writes nothing except a run's rating.

## Why
- **The why chain is just a join on ids.** Commit trailers give the run, task and feedback; the feedback event gives the meeting and, through the line id, the words. No new data was needed, which is the payoff of designing the trace format in M1.
- **No index needed yet.** A project with dozens of runs parses in milliseconds. If projects reach thousands of runs, an index can be rebuilt from the JSONL at any time, since it would only be a cache.
- **Inside the app** because that's where you'd ask the question: mid-meeting, after a live edit. The panel sits over the room, so the meeting keeps running underneath.
- **Honest about guesses.** When the feedback event doesn't record which line it came from (usual in live meetings, where the host isn't shown line ids; transcripts have them), the viewer uses the nearest thing the person said before it and labels it "nearest". It never presents a guess as a recorded link.
- **Replay stays a CLI command.** A replay is a real run that uses your plan, so the viewer shows the command to copy instead of a one-click button. Rating and promoting to an eval case are free and local, so they're buttons. Promoting is dev-only, because eval cases live in the source repo.
- Revisit if a second agent runtime lands (an OpenTelemetry export would then let one tool compare them) or if run counts make on-demand parsing slow.
