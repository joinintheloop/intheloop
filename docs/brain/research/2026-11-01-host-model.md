# Haiku or Sonnet as host: quality and speed (2026-11-01)

**Why.** The owner picked "a setting" for the host model (ADR-076): "let's make it adjustable -- C. also eval and test on speed". This is the measurement behind the setting's help text. It follows `2026-10-31-host-model.md`, which compared the five present-* cases without streaming.

**How.** Same code and prompts for both (prompts hash `3989f1b13558a0a3`), on the Claude plan (Claude Code login; nothing billed per call). Planner and judge stay Sonnet; only `models.host` changes, through the new `--host` flags.

1. **Quality:** `npm run eval -- <16 cases> --repeat 3 --host <model>`: every meeting case (13) and three presentation cases (decides-in-five-minutes, yields-to-interruption, never-claims-more), 48 runs per model, run side by side. `inloop eval compare` on `evals/history/2026-11-01T22-10-58-*-host-haiku.json` → `2026-11-01T22-07-05-*-host-sonnet.json`.
2. **Speed, headless:** `scripts/host-latency.ts --host <model> --runs 2` on coach-does-not-do-the-work, report-with-receipts and board-meeting (about 30 turns per model, both models at once). A scripted person with streaming on, as in the app: from handing the person's turn to the host to the first words the person would hear (the first finished sentence, or a line the app says for the host), and to the first streamed token.
3. **Speed, in the Mac app:** `scripts/voice-timing.ts scratch/home/crumb scratch/fakemic.wav --fresh-plan --host <model>`, twice per model: end of the person's speech → first sound of the reply (speech detection, the host, then the natural voice).

## Quality (48 runs each)

| | Haiku 5.5 (default) | Sonnet 5.5 |
|---|---|---|
| Runs passing | 40/48 | 40/48 |
| Checks passing | 364/372 | 364/372 |
| Presentation overall (mean of 9) | 8.96 | 9.26 |
| Clarity (mean of 9) | 7.2 | 7.6 |
| Wait for first words, presentation scorecard (median of runs; no streaming) | 3.4 s | 2.9 s |
| Longest wait (median of runs) | 7.7 s | 6.5 s (one run 35 s) |

`eval compare`, Haiku → Sonnet: better on nothing-agreed (asks the open price question, 33% → 100%) and present-never-claims-more (no overclaim, 67% → 100%); worse on report-with-receipts (once called the unbuilt gallery done, 100% → 67%), present-yields-to-interruption (once didn't answer the phone-number question, 100% → 67%) and host-books-without-asking (a live-edit commit without trailers; the builder's, not the host's). Both fail onboarding-bakery every time (an existing failure, same check) and host-books-without-asking most times.

**Read:** no difference in pass rate. Sonnet is a little clearer when presenting (+0.3 to +0.4) and steadier on decisions and partial work; it is not more reliable on facts it must not claim.

## Speed

Headless, with streaming (first words the person would hear, after their turn):

| | Haiku | Sonnet |
|---|---|---|
| Median | 3.2 s | 5.0 s |
| p90 | 6.3 s | 9.2 s |
| First streamed token, median / p90 | 3.1 s / 10.5 s | 5.4 s / 10.5 s |
| Turns | 31 | 30 (one stalled at 122 s) |

Per case, median first words: board meeting 3.6 s vs 4.9 s; coaching 2.3 s vs 4.8 s; report 2.1 s vs 4.7 s. (The first token can come after the first words: on turns where the host first calls a tool that the app voices, like a decision card, the person hears that before any streamed text.)

In the Mac app, end of speech → first sound (two runs each, one voiced turn on crumb): Haiku 8.3 s and 5.4 s; Sonnet 5.8 s and 6.0 s. Too few to tell the models apart; they show the voice and speech detection add about 1.5 to 3 s on top of the host's first sentence.

## Usage per meeting

| | Haiku | Sonnet |
|---|---|---|
| Tokens per meeting case (mean of 39 runs, incl. cache reads) | 324k | 287k |
| SDK cost estimate per meeting case (not charged on the plan) | $0.014 | $0.090 |
| Headless latency meetings: tokens in / out / cached | 13.8k / 3.2k / 279k | 12.5k / 2.3k / 276k |

Sonnet uses slightly fewer tokens (less re-saying) but each costs more; the SDK's estimate is about 6.5× Haiku's. On a subscription the plan's 5-hour window is what's spent, and the app keeps showing that (not dollars).

**Spend for this study:** about $6.30 SDK estimate for the evals ($1.29 Haiku, $4.98 Sonnet) plus about $0.60 for the latency runs, all on the Claude plan; no API key was used. That is over the ~$5 guide in API-equivalent terms, but nothing was billed.

## What the setting says
- **Haiku:** "Answers in about 3 s. The default."
- **Sonnet:** "About 5 s, clearer on decisions. Uses more of your plan."

The Mac adds "From your next meeting." Haiku stays the default: same pass rate, about 2 s quicker to the first words, much less of the plan.

**Next:** more voice-timing runs per model (5+) to get a real first-sound p90 in the app; the deck case, where the two models disagreed most on 2026-10-31, wasn't rerun here.
