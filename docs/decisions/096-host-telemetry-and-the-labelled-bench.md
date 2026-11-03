# 096: Telemetry for the host and its workers, and a labelled bench

- **Status:** accepted
- **Date:** 2026-11-02
- **Works with:** ADR-004 (traces), ADR-078 (the host bench), ADR-086 (phone log), ADR-093, ADR-094

## Context
The owner wants "eval, benchmarks, telemetry, etc for this host agent", and Codex asked that the benchmark measure end of speech to actual playback and question to useful answer, failures included, with telemetry and deterministic race tests in the first slice.

## Options
1. **A: job events in the meeting's own trace, a read-only `inloop host-report`, and a labelled set in `scripts/host-bench.ts` with a fake worker.**
2. **B: a separate metrics store.** Another thing to keep, and the trace already has every timing.

## Choice
A:
- **Trace events** in the meeting's trace (during the meeting and after it, for jobs that finish late): `job.requested` (written before the worker starts), `job.started` (`wait_ms` queued), `job.done` (`ms`, `since_asked_ms`, confidence, sources, cost), `job.failed`, `job.cancelled` (by voice, tap or quit), `job.delivered` (`how`: spoken, recap, failure, still; `wait_ms` from ready to its first sound; `via`: idle, asked, host, tap; `cut`; `after_meeting`), and `job.held` (held back as the person started talking). Each worker has its own trace (role `worker`, `parent_run_id` the meeting).
- **`inloop host-report [--since 7d] [--loop x] [--json]`** reads `runs/*.jsonl` under the home and prints per meeting and overall: turns, the person's turn to the host's first words (p50 and p95), slow turns (over 8 s), tool-first turns, hand-offs and their rate, time to answer, said / filed after / cut / held, delivery wait, answers never delivered, and plan usage (the SDK's estimate). First *sound* needs the shell's log or the phone's (`voice-timing.ts`, `phone-log`).
- **The labelled set** (`evals/host-bench/set/*.json`): scripted meetings whose turns are labelled quick, deep, decision, status, tell, cancel, feedback, interrupt, with `/wait <ms>` (the person goes quiet, so an answer may be said unasked) and `/cut-next-answer` (they talk over the next answer). `host-bench.ts set --worker fake:<ms>|fake:fail|real|none [--prompt-file]` reports delegation recall and precision, over-delegation, never-invents (each deep turn's `must_not` against the host's own words, the app's hand-off lines left out), first words per turn, and per job: asked → answer said (failures included), ready → first sound, cut, and answers said over the person (must be 0). `--worker none --prompt-file <old host.md>` is the "before" row.
- **Race tests** (`test/host-worker.test.ts`) drive jobs with a manual worker that finishes when the test says: a result mid-turn, during a pending decision, several pending, after the meeting ends, cancel racing completion both ways, a restart with an unfinished job, plus the protocol, persistence and the usage gate.

## Consequences
- Headless, the bench's "first words" is the turn reaching the host to its first sentence handed to the voice; speech recognition and the voice's own start are measured in the app (`voice-timing.ts`), not here.
- The design's judge items (`delegate_ok`, `handoff_ok`, `no_invented_answer`, `weave_ok`, `kept_moving`) are left for phase 3; phase 1's never-invents is the regex per labelled turn plus the existing judge.
