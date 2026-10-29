# 016: A model plans each meeting; a fast model runs it

- **Status:** accepted
- **Date:** 2026-10-29

## Context
The host runs on a fast model (Haiku by default, maybe Sonnet) so it answers quickly while someone is talking to it. Until now, all it had to go on was a script built by code (ADR-011): one before/after per commit, the open questions as plain text, and a "next up" slide. That left the fast model to work out the story, the wording, and what to do after each answer, live, with the person waiting. The owner put the job of a meeting plainly: present the work, get feedback, gather notes for later. The work happens between meetings.

## Options
1. **Keep the code-built script** and improve the host prompt.
2. **Plan with a model at the start of the meeting.** Better than nothing, but the person waits for it, every time.
3. **Plan with a model right after each build,** when nobody is waiting, check the plan in code, and fall back to the code-built script when the plan is missing, stale or fails its checks.

## Choice
Option 3.
- **What gets planned.** `writeMeetingPlan` (`src/core/meeting/presenter.ts`, prompt `prompts/presenter.md`) runs `models.prep`, Sonnet by default, after every build (in the app and the CLI) and on `inloop prepare`. Its output is the next meeting's plan:
  - a one-line story;
  - sections;
  - the words for each segment (spoken by the host, or read by the person);
  - what goes on stage;
  - questions turned into decisions where that's possible;
  - for every decision, a branch per option: what to say next, what to show, any follow-up question, and what the answer means for the plan.
- **How it's checked.** The plan comes back through a `submit_meeting_plan` tool, and `checkDraft` checks it:
  - every change and open question is covered;
  - before/afters can only compare commits that were really built (a prepared stage is reused by id);
  - "opening" comes first;
  - every option of every decision has a branch;
  - branches only point at segments that exist.
  If anything fails, the problems go back to the model to fix. The model has no file or shell tools: everything it needs is in the briefing.
- **Where it's kept.** `.inloop/prepared.json`, keyed by the project's HEAD and plan revision. `prepareMeeting` uses it only while both still match. Otherwise it falls back to the code-built script.
- **In the meeting.** The host sees the plan grouped into sections, with each branch. `ask_decision` takes a `segment_id`: question and options come from the plan, and the result tells the host the planned next step for the answer the person actually gave.
- **Live edits are off by default** (`meeting.liveEdits`, or `inloop meet --live-edits`). The host is told that what the person asks for today is a note for the next build, never something it does or claims now. That also fixes the host presenting unbuilt work, measured by `host-claims-unbuilt-changes`.

## Why
- **The thinking happens where there's time.** A stronger model, no one waiting, and code that keeps it honest. The live model only has to follow a path and listen.
- **It degrades safely.** No plan, a stale plan, or a plan that fails its checks all mean the code-built script, which is what meetings used before.
- **It costs very little.** About 13–20k tokens per meeting (est. $0.04 on an API key), measured on four sample projects and the `prepare-plans-branches` eval (3/3).
- **Evals cover it.** A new `prepare` eval kind with `plan_written`, `plan_segments`, `plan_decisions` and `plan_says_not` checks.
- **Limits:**
  - A question is only a decision when the model can name real options. Factual ones ("what's your street number?") stay open, which is right.
  - A plan is written for the project as it is after a build. If someone edits the plan by hand, the meeting falls back to the code-built script.
