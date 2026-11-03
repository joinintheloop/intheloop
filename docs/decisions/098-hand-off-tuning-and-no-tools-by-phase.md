# 098: Tuning the hand-off from a judged real-worker bench, and no tools by phase (yet)

- **Status:** accepted
- **Date:** 2026-11-02
- **Works with:** ADR-093 (the worker), ADR-094 (when an answer is said), ADR-096 (the bench), ADR-097 (host providers); research `docs/brain/research/2026-11-02-host-handoff-evals.md`

## Context
Phase 1 was built and measured on a fake worker. The design (section 5) asked for a Claude judge of the hand-off (delegate, weave, parked, no invention, flow), real-worker numbers, and "tools by phase" (section 3) if it measurably helps. The first real-worker run found every job failing (the worker's guard denied the SDK's `StructuredOutput` tool) and, once fixed, a third of real answers thrown away as "not found".

## Options
**Where the fixes go**
1. **A: prompts first, code where the measured failure is about timing or structure** (an answer landing while the host writes its recap; a correction with nothing to correct; a sentence that only announces a list).
2. **B: prompts only.** Fewer moving parts, but the timing misses can't be fixed by the host: it wrote "still with Claude" truthfully at the start of a turn in which the answer arrived.

**Tools by phase**
1. **A: build it** (swap the host's MCP server on each phase change).
2. **B: don't, until a measurement says it helps.** Leaving out the kickoff-only tools for a whole meeting (about 2k of 7.5k schema tokens) moved first words and every judged item within run-to-run noise, the prompt is 95% cached, and swapping tools mid-meeting would break that cache at each phase change.

## Choice
A, then B:
- The worker guard allows `StructuredOutput`. `corrects_host` is dropped when the host said nothing first. `request_confirmation` stops once for a ready answer the host hasn't been told about, so it's offered before the read-back. A sentence that only announces a list is dropped from `spoken`. The hand-off line lost "Good question."; a lead-in topic over four words is said as it is.
- `prompts/worker.md` and `prompts/host.md` as listed in the research note; three rounds, eval cases ×3 before and after (13/15 → 14/15; nothing went down).
- No tools by phase. `hostToolsLeftOut` stays as a bench-only hook (`host-bench.ts set --leave-out`) for providers where schema tokens cost real time.

## Consequences
- Real worker, final row: hand-off recall 26/26, precision 26/26, decisions parked 8/8; answers judged right, grounded and useful 90%; 13 s per job at p50, about $0.025 of plan usage (API-equivalent).
- The judge's weave and parked items move 10 to 15 points between runs of the same prompts with twelve meetings, so future changes need `--repeat 2` or more before believing a weave change.
- Known gaps, not fixed here: "go on" after a cut answer, replies to quiet screen updates, offers that collide with scripted booking lines.
