# 004: Traces are JSONL per run, as normalized events plus the raw SDK messages

- **Status:** accepted
- **Date:** 2026-10-28

## Context
The spec's developer-loop goal is: *for anything the agent did, answer "why" in under a minute, and turn a bad result into a test*. That means traces have to serve three readers:
- a person (`inloop trace`, the M4 viewer)
- the eval runner (M2), which asserts on what happened
- replay (M2), which re-runs a past meeting against new prompts

They also have to outlive the SDK version they were written with (ADR-001).

## Options
1. **Store raw SDK messages only.** Complete, but every reader has to understand SDK shapes, which change between releases (0.3.x moves fast), and none of the harness's own facts get recorded: phase transitions, guard decisions, commits, which feedback item caused a run.
2. **Store normalized events only.** Stable and readable, but replay loses detail we didn't think to normalize.
3. **Both in one file:** normalized events for every reader, plus each raw SDK message as an `sdk.message` event.
4. **A database (SQLite).** Good for querying across runs, but harder to diff, attach to a bug report or commit as an eval fixture.

## Choice
Option 3. Each run gets one append-only `runs/<run_id>.jsonl`. Every line has the envelope `{v, seq, ts, run_id, role, parent_run_id?, meeting_id?, session_id?, type, data}`, and `data` is validated against a zod schema per type (`src/core/trace/events.ts`).

## Why
- **Readable with no tools.** `jq`, `grep` and `git` all work. A trace can be attached to an issue or copied into `evals/cases/` as a fixture.
- **Stable.** Readers depend on our schema, not the SDK's. Raw messages are kept so replay is lossless, but nothing reads them except replay.
- **Harness facts are first-class:** phase transitions, permission decisions (with the mechanism that decided), app-captured decisions and confirmations, commits with trailers, contract violations.
- **Every action has a reason.** Custom tools require a `reason` argument. For built-in tools, the reason is the assistant text just before the call, and calls with no reason are recorded as `reason_source: 'missing'` so `inloop trace --lint` flags them.
- **IDs join everything.** `run_` and `mtg_` ids are ULIDs, so runs sort by time. Feedback/task/question/decision ids are short, readable ids that appear in the markdown files and in commit trailers (`InLoop-Run`, `InLoop-Task`, `InLoop-Feedback`). That makes "why does this commit exist?" a join: commit → task → feedback → transcript line → meeting trace.
- **Prompt versions** are recorded as a content hash per file. The git sha and a dirty flag are added in development, since a packaged app has no checkout.

Things learned while building this that the schema handles:
- `total_cost_usd` on results is cumulative across a streaming session, so `turn.end` stores the running total and readers take the last value.
- `permission_denials` doesn't say *why* a call was denied, so guard hooks log their own `permission` events and the SDK's list only fills gaps.
- With subscription login, `apiKeySource` is reported as `none`.

Revisit (with SQLite as an index over the JSONL) if cross-run queries in the M4 viewer get slow.
