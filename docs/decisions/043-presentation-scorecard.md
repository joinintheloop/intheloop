# 043: The presentation scorecard

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner asked for "eval on presentations". The suite scored the host's honesty, the builder and the planner, but nothing scored whether a meeting was presented well: did the orb point at things that were there, was it paced, did it end in decisions, did the host stop when cut off, did it claim more than was built. The strategy pack (theme 2) laid out four options. The trace already had stage changes, decisions and the person's lines; it had nothing about which prepared beats were heard or what they pointed at.

## Options
1. **A. Judge the plan only.** Free and deterministic, but `plan_beats` already does most of it, and a good plan can still be presented badly.
2. **B. Score a replayed meeting.** A scripted person hears the orb's beats, interrupts one, answers decisions; the trace is scored. Repeatable before and after a prompt change.
3. **C. Score real meetings.** Every meeting gets a scorecard; the person's rating sits beside it; disagreement becomes a candidate case.
4. **D. Watch a video.** A vision model judges a recording of the stage. Most honest, slowest, most expensive.

## Choice
B and C, on one scorecard (`src/core/evals/presentation.ts`). A stays as the existing plan checks; D is left for orb regressions and demos.

- The session records `beats.heard` per run of beats: each beat, whether it was heard to the end, its anchor, and whether that anchor was on its page then. Person lines carry `interrupted`.
- Measures are code: pointing, pacing, decisions, interruptions, claims against the builder's commits, beats heard. "On screen" is checked by loading the page (or slide) at the stage's size and finding the anchor the way the orb's page client does. Clarity and "matched what was built" come from a judge with a fixed rubric in `prompts/judge.md`.
- With a scripted person nothing takes time to say, so the clock adds speaking time at 160 words a minute (150 for the person). Model latency stays real.
- The overall weights Decided 25, Matched 25, Clarity 20, Pointing 10, Pacing 10, Interruptions 10. The person's rating is never blended in.
- Judge and rating five or more points apart (rating × 2) makes the run a candidate.

## Why
- B gives a number to compare across prompt changes, and C makes real use feed the suite.
- The judge reads words, not the stage, so pointing and pacing stay code (the strategy's main risk).
- Claims use word overlap with commit subjects. That's a flag, not a proof; the judge catches what it misses. On real traces from 2026-10-28 it caught the known "presents earlier work as new" bug.
- On screen is re-rendered now, not what the window saw. For an old meeting the site may have changed. Revisit by having the window report each aim it resolved into the trace.
- Revisit the speaking rates if the natural voices' default speed changes.

## Revised 2026-10-31: the judge reads three times
`present-deck-walkthrough` failed its clarity check (min 7) in 0/3 control runs on two branches, so we asked whether the judge or the presentation was the noise. We re-judged the 14 kept deck meetings (failed runs keep their home) four times each with the same transcript and rubric: one reading moves by about a point (SD 0.38 within a meeting), less than the meetings differ from each other (SD 0.56 between meetings, mean 5.75). Four of the 14 flipped between pass and fail on identical text, all at 6 to 7; ten never reached 7. So the judge adds noise at the threshold, but the deck walkthroughs really are muddled (asks doubled, a decision asked again when the scripted person says "next", slides described twice), and that's what keeps clarity under 7.

- **Choice:** each judged scorecard takes the median of three readings (`JUDGE_SAMPLES`), per score, with the rationale of the reading closest to both medians; every reading is kept on the verdict (`samples`). About three times the judge's cost (a few cents a meeting, on the plan).
- **Against:** a short rubric per criterion (changes what's scored, so every baseline would need re-running); lowering the temperature (the Agent SDK has no temperature option); judging more than three times (five readings would barely move the median further at the threshold).
- **Not changed:** the threshold and the host. Clarity under 7 on the deck case is a presentation finding for the host's prompt, not a scorer bug.
