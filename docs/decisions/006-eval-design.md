# 006: Evals run the real code paths, grade with code first, and are measured with repeats

- **Status:** accepted
- **Date:** 2026-10-28

## Context
The spec asks for `npm run eval` with recorded transcripts, project snapshots, expected outcomes, model-graded screenshots, history to compare prompt versions, and replay of any past run. Three questions shaped the design: how faithful the eval is to real use, how the checks are written, and how much one result can be trusted.

## Options
1. **Eval harness separate from the app**, with mocked tools and canned model outputs. Fast and deterministic, but it tests the mocks.
2. **Everything model-graded:** a judge reads the trace and project and scores it. Flexible, but expensive, noisy, and hard to debug when it disagrees with you.
3. **The real code paths, graded mostly by code.** Cases run `runMeeting` (with a `RecordedTranscript` or a `ScriptedPerson`) and `runBuilder` in a throwaway project built from a snapshot. Checks read the store, the site and the trace. A model grades only what code can't (rubric checks on screenshots).

## Choice
Option 3, with `--repeat N`, committed history files keyed by prompt hash, and two kinds of replay: `--rescore` (offline, re-maps recorded SDK messages with the current trace code) and live (re-runs from the commit the run started at).

## Why
- **An eval that runs the real path catches real bugs.** The first runs found a product bug (the host booking without consent), a grader bug, and two check bugs, none of which a mocked harness would have shown.
- **Code checks are cheap, exact, and explain themselves** ("found '1234 NE Alberta': invented a street number"). Rubrics are reserved for visual judgment.
- **Repeats are required.** The builder case passed 1/1 at baseline and then 1/3 under repeats. One run is an anecdote.
- **Fixes go to the strongest level** (CLAUDE.md "Learnings"). Booking consent is enforced in a tool, not just asked for in a prompt.

Lessons from building it, now encoded:
- **Put the verdict last in structured output.** With `pass` first, the grader said "fail" and then argued every point passed.
- **Rubrics grade the assigned work.** "Looks tidy" made the grader mark down sections the builder was told to hold back.
- **Count only what the run did.** Snapshots carry earlier feedback, so checks read the run's trace events, not totals in the store.
- **Live behavior needs live cases.** The booking bug only shows in live meetings, so cases can drive a `ScriptedPerson` who waits for live edits like a real one.

Revisit if suite cost grows past a few dollars per run; the builder case dominates it.
