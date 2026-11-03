# 093: The host hands real work to a Claude worker in the background

- **Status:** accepted
- **Date:** 2026-11-02
- **Builds:** phase 1 of `docs/design/host-and-worker.md`; works with ADR-003 (guards), ADR-007 (plan usage), ADR-049 (nothing said twice), ADR-078 (the bridge), ADR-094 (when an answer is said), ADR-095 (the phone), ADR-096 (telemetry)

## Context
The owner, 2026-11-02: "I want the 'host' to do things like - 'I'm not sure, I'll have Claude look that up for us' and then continue meeting. When response comes in from background agent this it's shared. Effectively host agent is 'dumb' and more for keeping meeting moving. And most stuff goes to a background agent. But a background agent might be slow."

Real meetings showed the fast host (Haiku) answering from its own knowledge when it shouldn't: a capability claim nobody checked, a bold list of meals, a promised mood board with nothing looked up (design doc, section 1). Codex's review of the design asked for six things this ADR answers: never-invents made structural, routing that knows dependencies, late jobs with an owner, a usage gate on both plan windows, a controllable worker handle proven first, and telemetry with deterministic race tests.

## Options
**Who does the work the host can't answer from what it has**
1. **A: a Claude worker in the background, one Agent SDK session per question**, read-only, while the meeting goes on.
2. **B: the host thinks harder** (Sonnet host, more effort). Slower first words for every turn, and it still answers from memory.
3. **C: queue everything for the builder.** Safe, but the person waits a week for "what does a customer cost on Instagram?".

**How a job is started and stopped**
1. **A: a worker handle in `src/core/runtime/worker.ts`** with `done` (settles once), `cancel()` (bounded: the owner stops waiting after 2 s), `expedite()` (best effort "answer now": interrupt, then ask for the result), and a validated structured result (`outputFormat: json_schema`, checked again with zod).
2. **B: `ClaudeAgentRuntime.run` with a prompt string.** No cancel, no "answer now", a result to parse out of prose.

**Who owns a job**
1. **A: a process-wide supervisor (`JobSupervisor`), outside `runMeeting`**, with each job's record written to the project's private `.inloop/jobs/` before its worker starts. A job running when the meeting ends keeps going and is filed (questions.md, the meeting's `claude-answers.md`) under the builder's own lock (`enqueue`), so it never lands between a build's writes. On the next meeting's start, or after a restart, unfinished records are reconciled: a dead owner's job is `lost` and filed as an open question; a finished one never filed is filed.
2. **B: the meeting owns its jobs.** Simple, but a job outliving the meeting has nobody to finish it.

**How much at once**
1. **A: one worker at a time, at most four per meeting, and only while both plan windows have room**: no new job once the 5-hour window is 70% used or the week 85% (config `meeting.workers`). The rest of the plan is the builder's. A refused job is said ("Claude's plan is nearly used up right now, so I've noted that one for after the meeting.") and filed as a question.
2. **B: the design's two at once and eight per meeting.** The owner's week was at 84% the day before; Codex asked to start small.

## Choice
A in each. The worker is Claude Sonnet 5.5 (`models.worker`) at medium effort, with `Read`, `Glob`, `Grep`, `WebSearch` and `WebFetch` only (the guard's `worker` role refuses anything else and any path outside the project; claude.ai connectors stay off as for every session), `maxTurns` 12, `maxBudgetUsd` 0.50 as a runaway guard, and 180 s. It gets the question, why it was handed over, whether a decision waits on it, what the host had already said (to correct it if wrong), what's on stage and its text, the plan, charter, standard, role, the meeting so far, and the turn's screen frames. It returns `topic`, `found`, `spoken` (at most two sentences and about forty words, trimmed by code), `detail`, `sources`, `confidence`, an optional `corrects_host`, and optional `plan_ops` the person must agree to. Its answer is stored as Claude's, with the model and run that made it, never as the person's answer: a filed answer stays an open question until they settle it.

The host gets four tools: `look_into(question, need, decision_id?)`, `check_pending(now?)`, `share_result(job?)`, `cancel_job(job?)`. `need` separates an answer a decision waits on (`decision`: parked, ADR-094), research while the meeting goes on (`parallel`), and work for later (`later`: noted for the builder, nothing runs). The same question asked again returns the job already out (`sameQuestion`, the one different word that matters keeps two questions apart).

Evals and the bench run on a fake worker (`fake:<ms>`, `fake:fail`, `fake:hang`) so they cost nothing for the worker side.

## Consequences
- A meeting can now spend plan usage on Sonnet in the background. About $0.05 to $0.15 of API-equivalent usage per job, gated by both windows; on an API key the per-meeting cap of four and the per-job budget bound it.
- Questions the host can't answer get a real answer in the meeting, or in the notes after it, instead of a guess.
- Phase 2 (a host provider seam, Gemini) and the design's "tools by phase" are not built here.
