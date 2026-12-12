# 141: In the Loop for Chrome writes a morning review of the day's sessions

- **Status:** accepted
- **Date:** 2026-12-11
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-135 (Undo)

## Context
Ticket #195 (B45): "Off hours, read the day's sessions (what was asked, tool errors, retries, corrections like 'no, I meant', permission stops) and write one page: where things went wrong, what the prompt was, and a proposed CLAUDE.md line or test for each. Keep / Adjust / Undo on each, like the running review."

Claude Code already keeps every session's transcript in `~/.claude/projects/<folder>/<session>.jsonl`. Read on 2026-12-11 across 58 project folders on the owner's Mac: tool errors are `tool_result` blocks with `is_error: true`; a refused permission reads "The user doesn't want to proceed with this tool use", a rule or classifier "Permission to use … has been denied" or "Permission for this action was denied", a hook block "PreToolUse:… hook error"; an interruption is a user text "[Request interrupted by user]" (or "… for tool use"); panel feedback arrives as `<channel source="loop" kind="feedback" n="…">` with the person's words on `Note:` lines, and Undo as `kind="undo"`. Corrections are rare in typed prompts (3 of the interactive prompts read matched a correction phrase).

## Options
When it runs:
1. **A cron job or launch agent** the person installs: truly off hours, but one more thing to set up, and `light/` would be writing into the person's crontab.
2. **At the first `loop` of the day, in the background** (chosen): the review covers everything since the last one, so it is ready by the time the person looks at the panel. `loop review` runs one by hand (and works from cron for anyone who wants a fixed hour). `loop review off` stops the automatic one.

Who writes the proposals:
1. **Rules only:** each item gets a canned line ("Bash failed: …"). Cheap, but it can't say what to change.
2. **One `claude -p` call on the person's own plan** (chosen), only when something went wrong, with `--tools ""` and `--no-session-persistence`, from a temporary folder so the project's settings don't load; the CLAUDE.md goes in the prompt so a line already there isn't proposed again. Without Claude (`--no-claude`, or not reachable) the page still lists what happened.

Where the page lives:
1. **A file in the project:** it would show in `git status` and be committed by accident.
2. **`~/.intheloop/reviews/<folder>/<date>.json` and `.md`, shown by an extension page** (chosen): `review.html` fetches it from the session's server, which already only answers the extension, and applies Keep, Adjust and Undo.

What Keep does with a test: the session writes it. Keep sends it into the session as a channel event (`kind="review"`), and Undo after that tells Claude to drop or remove it. A CLAUDE.md line is written by the server directly, under "## From the morning review", and Undo takes out exactly that line (refused if it was edited since).

## Choice
`light/server/review.mjs` reads the main-thread transcripts of the folder and of its `.claude/worktrees/*` (Claude Code names those folders after the worktree's path) touched since the last review (at most three days back; 24 hours for the first), groups the same failure across sessions into one counted item, ranks corrections and Undo first, keeps twelve, and asks Claude for `{ wrong, proposal: { kind: claude-md | test, text } }` per item. The panel shows "Morning review: N proposals to look at" under the top bar while any proposal is unmarked; Open opens the page in a tab.

## Why
- The person's own words ("no, I meant", Undo, a refused command) are the strongest signal of a miss, and they are already on disk; reading them costs nothing.
- One short call a day, only on days with a problem, keeps the plan usage small; proposals made from the actual prompt and error are specific enough to keep as they are (on the owner's last day of sessions: 5 of 6 items got a concrete CLAUDE.md line).
- Keep / Adjust / Undo matches the owner's running review: the person decides, and nothing goes into CLAUDE.md without a press.

## Limits
- Corrections are found by phrase ("no,", "I meant", "that's not", "still broken"); a correction worded otherwise is missed, and a prompt that starts with "No" for another reason is counted.
- Transcripts are Claude Code's format, not a published API; a change there would empty the review rather than break the session.
