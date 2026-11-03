# Which model should host meetings? Haiku vs Sonnet (2026-10-31)

**Question.** The host (the model in the meeting, `config.models.host`) is Haiku 5.5 by default. After the clarity fixes (ADR-049), is Sonnet 5.5 worth it?

**How.** The five present-* eval cases, `--repeat 3` each, same code (commit e358244, and 4fe98c5 for the decide-case rerun), same planner (Sonnet) and judge (Sonnet, median of three readings). Sonnet was set with a config home (`INLOOP_HOME` with `models.host: claude-sonnet-5-5`); both ran at the same time on the same machine, so load hit both alike. `present-decides-in-five-minutes` was rerun for both after a fix to how an unclear answer is re-asked; those reruns replace the first ones. History: `evals/history/*clarity-after*`, `*host-sonnet*`.

**Latency** is the scorecard's wait from the end of the person's line to the host's first words (spoken by the host or said for it by the app). The eval host doesn't stream (no `sayAhead`), so this is time to the first whole message or the first tool that speaks, not to the first streamed sentence a live meeting would play. Treat it as a relative measure.

## Results (15 runs each)

| | Haiku 5.5 (default) | Sonnet 5.5 |
|---|---|---|
| Pass | 13/15 | 13/15 |
| Overall (mean) | 8.7 | 8.8 |
| Clarity (median / mean) | 7 / 7.0 | 8 / 7.3 |
| Decided (mean, where planned) | 9.7 | 9.0 |
| Wait for first words (median of each run's median) | 3.4 s | 2.5 s |
| Longest wait (median over runs) | 9.4 s | 5.7 s |
| Plan usage | 4.2M tokens | 3.6M tokens |
| SDK cost estimate (not charged on the plan) | $1.29 | $2.16 |

Per case, clarity medians, Haiku → Sonnet: points 6 → 8, yields 7 → 7, decides 8 → 8, never-claims 8 → 8, deck 7 → 6.

## What the transcripts show
- Sonnet answers questions from the page better (with the stage text, ADR-049, it found the phone number at the bottom of the page and read it out) and adds less filler, so less of its speech is dropped.
- Sonnet improvises more: in one deck run it put slides up with `show_on_stage` instead of `show_segment`, so the orb never presented them (pointing 1 hit), it asked none of the three planned decisions, and it corrected itself aloud. Haiku follows the plan's segments more literally.
- Latency was not worse on Sonnet here; Haiku spends more output re-saying the prepared words (which the app now drops), which the wait includes.

## Recommendation
**Keep Haiku as the default host (A).** With the app enforcing "say it once", Haiku reaches clarity 7 (median) and the same pass rate; Sonnet's gain is about half a point of clarity and an uneven one (better on page changes, worse on the deck), at about 1.7× the per-token cost.

- **B. Sonnet for everyone.** Would buy ~0.3–1 point of clarity and shorter worst-case waits, at ~1.7× cost per meeting and more plan usage per minute of meeting. Worth revisiting if real-meeting ratings show clarity complaints Haiku can't fix, or if a live voice-timing run (`scripts/voice-timing.ts`) shows Sonnet's first sentence lands as fast with streaming.
- **C. A setting.** Expose `models.host` in the app (Haiku default, Sonnet "more careful") for people who'd trade plan usage for a steadier host. Cheap to add; not done here, since the owner asked not to change the default.

**Next measurement:** voice-timing with streaming for both models (the live first-sentence time), and more repeats of the deck case, where the two models disagree most.
