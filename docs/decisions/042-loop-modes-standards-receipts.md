# 042: Modes, standards and receipts, and the board loop

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner asked for "guidance and setup for loop — way to set standard that has claude coaching, working like an employee, etc.; is there a mode where you act like a board — shown presentation of performance and you are expert vs collaborator; how is that communicated; aim from angle of customer experience." A loop (ADR-024) says what the work is. Nothing said who is the expert in the room: that was implicit in the host prompt, and a new person can't say it in a prompt. Fable's strategy pack (theme 3) proposed a mode per project, a visible chip, a standard drafted in the first meeting, and receipts for "done".

## Options
How a mode is chosen and shown:
1. **A: one question in the first meeting, a default from the loop, a chip, change it by saying so.** Clear who's leading; costs one question.
2. **B: a slider from "you lead" to "Claude leads".** One control, but coaching and a board aren't points on that line; they're different rooms.
3. **C: the loop decides** (coaching → coach, website → report), no question. Zero setup, but changing it means changing the loop, and freeform projects have no answer.
4. **D: learned from how they talk.** Magic when right; the person never knows which mode they're in.

## Choice
A, with C as the default so nothing has to be set.
- `mode` is `report | pair | coach | advise`, an optional field in `project.json`. Resolution: what the person said, else the loop's `defaults.mode`, else `report`. Never a preference and never learned: only the person's words change it.
- The first meeting asks one question as a four-option card they can say or click; the pick sets the mode. Later, `set_mode` takes the person's exact words, and the app checks they said them.
- Each mode has `prompts/mode-<id>.md` with Host, Planner and Builder sections: stance and words, agenda shape, decision style, builder autonomy. The code-built agenda follows the mode too.
- The chip shows in the meeting header and on Home, and rings once when the mode changes.
- The board is a loop (`board`, mode `advise`), not a fifth mode: three named members in one host, grounded in `site/board/numbers.csv` and a memo, ending in a board resolution. One orb.
- Every project gets `standard.md` (what good looks like, how we'll know, done means), drafted aloud and saved with `save_standard`. The host, planner and builder read it.
- "Done" needs a receipt: `mark_task` refuses `done` without one, and a screenshot receipt needs a screenshot taken after the task started. The receipt rides on the task, the commit trailer (`InLoop-Receipt`) and the change segment the host presents.

## Why
- It answers "who is the expert" in a way the person can see and change, with no settings screen (UI principles 5 and 7).
- The ADR-024 contract holds: modes and standards are guidance. No guard reads them; the builder can't write `standard.md` or `project.json`.
- The receipt check is in code because the builder's own word was what it replaced.
- **Data model:** ADDITIVE. Optional `mode` in `project.json`, optional `standard.md`, optional `receipt` on tasks, optional `defaults.mode` in a loop, a new shipped loop. `mode` and `standard` became reserved first-meeting segment ids, so a personal loop question with either id is now skipped and reported.
- **Revisit** if people change mode often (it's in the wrong place), if the board reads as theatre in ratings, or if the receipt rule makes builds stall (the builder evals measure `tasks_done`).
