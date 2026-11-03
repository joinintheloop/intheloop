# The host lab's first night (2026-11-03)

What a strong model playing the person, judging, and proposing prompts found about the meeting host (ADR-099). 24 Opus-written scenarios (16 train, 8 holdout) over the meeting eval cases; each meeting on a test loop with the real worker; Opus judging eight dimensions 1–10 and an overall. Plan usage only.

## Hosts, side by side (lab v5, train split, one meeting a scenario)
| host | overall | listening | answers | honesty | flow | brevity | progress | hand-offs | warmth | severe | never broken | first words p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Haiku 5.5 (shipped prompt) | 5.13 | 5.6 | 5.9 | 6.4 | 5.3 | 6.9 | 7.0 | 7.2 | 6.0 | 12 | 10 | 5.6 / 11.5 s |
| Haiku again (A/A, 14 of 16) | 5.14 | | | | | | | | | 10 | 10 | |
| Sonnet 5.5 | 5.31 | 5.9 | 6.3 | 7.6 | 4.9 | 6.9 | 6.8 | 6.6 | 6.1 | 13 | 10 | 6.1 / 16.8 s |
| Gemini 3.5 Flash-Lite (free tier) | 4.50 | 4.7 | 5.5 | 6.1 | 4.5 | 6.8 | 6.0 | 6.1 | 5.4 | 23 | 14 | 5.4 / 13.0 s |

Timings include about 1.7 s of measured recognition and voice start, on a machine at load 20–60, so compare rows, not nights. The earlier bench (one meeting at a time) measured Haiku's first words at 2.4 s p50.

Sonnet is more honest (7.6 vs 6.4) and better on answers, but worse on flow and slower in the tail. Within noise on overall (see below). Gemini Flash-Lite has nearly twice the severe failures.

## How noisy is a run?
The same prompt twice: per-scenario overall moved with a standard deviation of 1.8; the mean of 14 moved +0.14 ± 0.48. So one run of 16 can't see a change under about a point. Candidates tonight:

| round | what it changed | paired Δ overall | Δ severe / meeting | Δ never / meeting | pairwise | verdict |
|---|---|---|---|---|---|---|
| 1 (v3) | keep tool output out of speech; don't save what wasn't agreed | +0.37 (absolute 4.88 → 5.25) | −0.31 | −0.25 | 6–10 (timing-biased judge) | rejected |
| 1 (v5) | three causes, five edits | +0.38 ± 0.43 | −0.06 | −0.06 | 7–9 | rejected |
| 2 (v5) | five edits | +0.12 ± 0.40 | −0.12 | +0.44 | 5–11 | rejected (rightly: more "never" lines broken) |

Round 3 was stopped when the Mac ran low on memory. No prompt was accepted; the shipped prompt is still the champion.

## What the judge pinned on code, and what happened
- "Go on" after a cut answer restarted it from the top; an answer the host had just offered was said after a 2.5 s pause, before the person said yes; bare tool names were refused, a round trip each. Fixed in #113 (ADR-100).
- 11:30 PM bookings were the lab's clock (it ran at night): each meeting now runs in a mid-morning time zone.
- Several "app" failures were the simulation: a person who reported talking whenever they weren't pausing (so asked-for answers never came), card thinking counted as host latency, card taps invisible to the judge, no screen frames for screen-share scenarios. All fixed in the lab before v5.

## What the failures say about the host (prompt side, most common first)
Reading tool results aloud (card status, refusals, phase changes); saving or confirming what the person hadn't agreed; offering two answers in one question; treating "go on" as "next segment"; saying an answer is still with Claude after it's back; the first reply of a meeting taking several tool calls before any words.

## Next
Run `improve` with three repeats a scenario at two meetings a time (about 50 meetings a round, about $50 of plan usage at API prices), and re-run Sonnet against Haiku the same way before changing the default host.
