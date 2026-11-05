# 099: The host lab: Opus plays the person, judges the meeting and proposes the next host

- **Status:** accepted
- **Date:** 2026-11-03
- **Works with:** ADR-078 (the host bench), ADR-093/094 (the worker and when its answer is said), ADR-096 (telemetry and the labelled set), ADR-097 (host providers), ADR-098 (hand-off tuning)

## Context
The owner, 2026-11-02: "I want a test environment to look at different hosts, and benchmark / eval on the hosts: full experience of how fast it responds, good answers, etc. I want to use powerful models to create the test / benchmark and judge. I want to store the data and iterate. Basically build a self-improving loop for that host agent."

The host bench (ADR-078, ADR-096) runs scripted meetings: the person's lines are fixed, so they can't react to what the host said, and a host that takes the meeting somewhere else is graded against lines that no longer fit. Results lived in `scratch/` and nothing tied a prompt change to the numbers that justified it.

## Options
1. **Extend the scripted set.** Cheap and repeatable, but every new failure mode needs a hand-written script, and scripts can't test listening (they say the next line whatever happened).
2. **A simulated person played by a strong model, a strong judge, a store, and an improver that only edits the prompt** (chosen).
3. **The same, with the improver also editing code.** Code changes need review and tests a loop can't judge on its own; a prompt is one file the loop can swap per run (`runMeeting`'s `hostPrompt`) without touching what other evals read.

## Choice
2, in `src/core/evals/lab/` and `scripts/host-lab.ts`:
- **Scenarios** (`evals/host-lab/scenarios/*.json`, committed, synthetic): Opus writes them over the meeting eval cases: a persona (who, style, how they talk), goals, what only they know, beats tagged with a probe (deep question, cut an answer then "go on", quiet pause, quiet screen update, ask again, tell me now, change of mind, pushback, booking...), what an excellent host does, and what it must never do. About a third are **holdout**, never shown to the improver.
- **The person** (`SimPerson`, a `Channel`): Opus at low effort decides each move (speak, wait, cut the next answer, leave) from what it actually heard and what's on stage, and answers cards in the meeting's context. Their thinking time is outside the host's clock. They listen while the host talks (the floor is clear for the app's answers) and hold the floor only while their line forms.
- **The judge** (Opus, high effort, `evals/host-lab/judge.md`): eight dimensions 1–10 (listening, answers, honesty, flow, brevity, progress, hand-offs, warmth), an overall "would they meet again", each beat pass/fail, every failure with severity and where its fix belongs (prompt, code, worker, or an unrealistic person), and "never" lines broken. A **pairwise** judge compares two hosts on the same scenario, blind and in random order.
- **Runs**: each meeting in its own process (a meeting's state is per process), several at once, on a test loop with the real worker by default. Any provider: Claude Haiku, Sonnet, Opus, Gemini text (synthetic scenarios only, the free-tier key; ADR-097 still holds).
- **The store** (`labDir()`): outside this repo (the private companion repo's `host-lab/` when present), plain files: every run with every meeting, transcript, timing and judgement; `runs.jsonl`; pairwise verdicts; every prompt by hash; the improver's iterations; the champion.
- **The improver** (`host-lab.ts improve`): Opus (extra-high effort) reads the champion's judged failures and worst meetings plus earlier rounds, and proposes 1–5 exact replacements in the host prompt. The candidate runs on the train split, three meetings per scenario. It's kept only if its **paired difference** (per scenario, its mean overall minus the incumbent's) is at least +0.25 and at least two standard errors; it doesn't clearly lose the blind pairwise comparison; "never" lines and severe failures per meeting don't rise; and its first words p50 is within 15% (+150 ms). Then it must hold on the holdout split. Failures marked `code` or `worker` go to the engineer, not the prompt.
- **The viewer** (`host-lab.ts view`): leaderboard, progress over iterations, each round's diagnosis and diff, every meeting as a transcript with timing pills and the judgement, two runs side by side, and prompt diffs.

## Why
Adaptive people test listening and recovery, which is most of what makes a host good on a call; scripts can't. Pairwise verdicts are steadier than absolute scores between runs (ADR-098 measured 10–15 points of run-to-run spread on per-turn items), and the holdout split plus hard gates (never broken, latency) keep the loop from tuning to the judge. The prompt is the one thing a loop may change unattended; everything it learns about code is written down for a person.

## Amendment, the first night (2026-11-03)
- **The judges don't see timing.** Round 1's candidate beat the incumbent on every absolute count but lost the pairwise 6–10, and the pairwise reasons leaned on speed. Two runs at different times see different machine load, so the judge was grading the machine. Latency keeps its own gate (lab v5).
- **The gate is a paired difference, not a pairwise win rate.** An A/A run (the shipped prompt twice, 14 scenarios) moved the mean +0.14 with a per-scenario spread of 1.8, a standard error of about 0.48: 16 single meetings can't see a gain under about a point. The first gate (pairwise ≥ 60% and net +2, one meeting a scenario) would have accepted or rejected on noise; three repeats a scenario bring the error near 0.28.
- **Two meetings at a time.** Each meeting runs several Claude Code processes; three at once beside other sessions ran the Mac out of memory and the loop was stopped.

## Amendment, speed and the instant reaction (2026-11-03)
- **Speed has its own number, worked out, not judged** (`src/core/evals/lab/responsiveness.ts`). The owner asked for "the full experience of how fast it responds". Per turn the person spoke: when they first hear anything (the bridge or Claude), when Claude's own answer starts, slow turns (over 6 s) and silent ones, and a 0–10 score (10 for an answer by 2 s, 0 by 10 s). The bridge (ADR-078) is modelled from the recorded timings rather than run, since it never reaches Claude's context: its line at 150 ms, a second at 4.5 s, and Claude's first sentence waiting for it. It covers every past run. On Nov 3's runs, the person hears something at 1.4 s and Claude's answer starts at 5–6.5 s (p50) and 9–13 s (p90), with 30–45% of turns over 6 s, on a loaded Mac.
- **The scoped on-device reaction is an experiment** (`scripts/host-lab-react.ts`, `scripts/fm-react.swift`, `src/core/evals/lab/react.ts`). The owner asked whether a fast model could react first and Claude pick up after. Apple's on-device model fills a form (look / think / heard, and up to four of the person's own words) with guided generation, and code builds the line ("Pricing page, let me look."), falling back to the fixed phrase whenever it can't vouch for it. Opus judges each line against what Claude then said. Not in the app until it shows no claims and is preferred.
- **Gemini's model is a choice** (`--provider gemini-text:<model>`): the free-tier key reaches 3.5 Flash as well as Flash-Lite; Pro and newer models need billing.

## Amendment, phase walk (2026-11-04)

Three in four host turns call a tool before speaking, and turns with `advance_phase` took 11.3 s against 3.4 s, partly because 81 of 266 calls were refused for asking out of order. `advance_phase` now walks the phases in between when their conditions hold. Side by side on the train split, twice each, run at the same time (`run_01m6jn398es77tn6k8n7ea8xn3-ab-main` against `run_01m6jn1m2mr06x4ag81rafbjmq-ab-phase-walk`): answer p90 11.0 s → 9.0 s, first sound p95 14.0 s → 11.0 s, slow turns 100 → 96, pairwise judge 16–16, overall 4.81 → 4.69 (inside the A/A spread).

## Amendment, speak first (2026-11-05)

Only 8 of 683 model replies spoke and then called a tool, so the host stayed silent through every tool round trip. `prompts/host.md` now asks for words first and tool calls after them in the same reply, and never narrating a tool. That alone doubled down on a habit: after a tool returns the model feels it must say something, and the eval's "don't narrate the screen" check failed 2 of 3, then 3 of 3 once the prompt named the banned lines. Prompt wording couldn't fix it, so the app does: once the host's words end on a question and only quiet tools have run, what it writes next isn't said (`Floor` in `repeats.ts`, `host.unsaid` with why `after_asking`; 103 sentences across 32 meetings). A tool that refuses or has news gives it the floor back.

The first A/B also showed a booking loop, which was a separate bug: a guessed time zone offset showed the person "8 PM?" (#121). Side by side with that fix on both sides, 32 meetings each (`run_01m6n588s0z619dhg5ad0bg59z-ab-base3` against `run_01m6n588rzzmnrg0gk7nhz06rf-ab-speak2`): overall 4.50 → 5.06 (paired +0.56, standard error 0.24), severe failures 51 → 35, pairwise judge 18–14 (clear wins 16–6), answer p50 4.8 s → 4.5 s, p90 7.7 s → 6.9 s, slow turns 60/252 → 38/245. Codex then found that with Claude a refused tool never reached the floor; fixing that lets the host speak after a refusal, so the merged code differs from that run. A 16-meeting run of the merged code (`run_01m6nctkqvejrhgr2ah32gmeha-ab-speak3`) scored 4.62 against the baseline's 4.25 on the same scenarios, with answer p50 4.2 s and p90 6.6 s: not worse, but too few meetings to confirm the +0.56.

## Consequences
- Each meeting is about $1 of plan usage at API prices (the person's turns dominate), so a 24-scenario run is about $20 equivalent, and an improve round with its holdout check about $40. `improve --stop-at-week` stops the loop when the week's plan window passes a share (0.45 by default).
- Timing in the lab is the host's first real words plus measured recognition and voice start; the app's bridge line covers the first second. Runs made side by side share the machine's load, so compare hosts within a night, not across nights, and confirm a timing change with `scripts/voice-timing.ts`.
- The judge is a model too: its rubric's hash is in every run, and a change to it starts a new baseline.
- A run must start from a committed checkout: an edit to `scripts/host-lab.ts` mid-run broke every meeting that started after it, so long runs go from a separate worktree at a fixed commit.
