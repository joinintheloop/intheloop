# Devlog

> The dollar figures in the M1 and M2 entries are the SDK's API-equivalent estimates. Those runs used a Claude subscription, so nothing was charged; from M3 on, usage is reported as plan usage (ADR-007).

What got built, what broke, what we learned, one entry per work session. Newest at the bottom.

## 2026-10-28: Milestone 1, the core loop as a CLI

**Built:** In one day, from an empty folder: the trace layer and runtime wrapper (#2), projects with a single-writer store and app-owned git (#3), guardrails (#4), the builder (#5), the host with code-owned phases (#6), `inloop process` (#7), and `inloop meet` with live edits (#8). A transcript or a live terminal meeting now turns into feedback, a plan, decisions, questions, commits and a working site, with every step in `runs/*.jsonl`. Before any code, a second model (Fable) wrote an independent plan, and Codex red-teamed the merged one. Codex also reviewed the finished milestone.

**Broke:**
- The spec's guardrails didn't hold up against the SDK docs. `canUseTool` never runs for pre-approved tools, and an npm/git command allowlist can't contain code execution. So the builder has **no shell**, and git and screenshots are done by the app (ADR-003).
- Opus reasons in its thinking, not in visible "Reason:" lines, so 17 of 42 builder actions looked unexplained.
- A live edit died at its $0.50 cap before writing a line of code. The cause took a while to find: on a claude.ai login, every session quietly loads the account's connectors (Gmail, Slack, Drive…), which writes 65–100k extra cache tokens on the second request (ADR-005).
- Codex's milestone review found 12 real defects. The worst: builder-written HTML could iframe `file:///etc/passwd` into a screenshot, and a meeting could end without re-confirming a changed plan.

**Learned:**
- **Read the cache-write column.** One number pointed straight at the context leak. Isolation is now applied to every session in the runtime: same transcript, $0.158 → $0.005.
- Always-on thinking means reasons have to be recovered, not demanded. The trace now labels where each reason came from (`arg`, `preceding_text`, `shared`, `thinking`, `missing`), and lint only flags unexplained writes.
- Ask a model to break its own sandbox and it just refuses, which tests the model, not the guards. Plain-sounding requests are what exercised the hook (`npm run redteam`).
- Every Codex finding has a regression test (`test/review-fixes.test.ts`).

**Numbers:** 15 live runs, about $5.33 estimated, all on a Claude Code login (usage, not API billing). Onboarding transcript: host $0.005 after isolation. Builder: $1.35–2.00 for a first site draft with 5 commits. Live edit: $0.13. 75 unit tests.

**Next:** M2 evals and replay. Seed cases from today's failures: confirmations filed as feedback, the host booking a meeting without asking, 6 unexplained edits per build, live edits racing a running build.

## 2026-10-28: Milestone 2, evals and replay

**Built:** `npm run eval` runs cases through the same code a real meeting or build uses, in a throwaway project built from a snapshot, and prints a scorecard (#10). Checks are mostly code; rubric checks screenshot the site and have Sonnet grade it. Each suite run is saved to `evals/history/` keyed by prompt hash, and `inloop eval compare` lists only the checks that changed. `inloop replay` re-runs any past meeting or build from the commit it started at, against today's prompts; `--rescore` re-maps the recorded messages offline for free. Ratings close the loop: `inloop rate`/`/rate` → `eval candidates` → `eval promote` turns a bad run into a case skeleton. There are four cases: three seeded from M1 failures, one promoted from a real 2/5 rating.

**Broke:**
- Every eval bug turned out to be in the evals before it was in the agents. A rubric that said "tidy" failed a correct page for having empty space. Checks counted feedback and bookings that came with the snapshot. The grader answered "fail" and then argued every point passed.
- The baseline said 26/27, and with repeats the builder case dropped to 1/3. A single run is an anecdote.
- The host booked meetings nobody agreed to (0/2). It also cited "I'm honestly not sure about the plan yet" as the person's OK, which was Codex's transcript-consent warning from M1 coming true.

**Learned:**
- **Put the verdict last in structured output.** Models fill fields in order, so reasoning has to come first.
- **Fix at the strongest level.** Booking consent now goes through the app like any confirmation (a tool, not a prompt line). Transcript OKs must read as agreement (a code guard). Bare "yes" can't be filed as feedback (a code guard). The only prompt change was asking for a visible reason before every edit.
- **Don't edit prompts during an eval run:** sessions load them from disk, so a mid-run edit contaminates the results. This is now in CLAUDE.md.

**Numbers:** 4 cases × 3 repeats, all green. The builder case went from 1/3 to 3/3 (reason coverage now ≥90%), host-books from 0/3 to 3/3, nothing-agreed from 2/3 to 3/3, onboarding from 2/3 to 3/3. A full suite run costs about $1.50 (the builder case is most of it). M2 spent about $3.70 estimated in total, on the Claude Code login.

**Next:** M3, the Electron shell: stage, live preview, push-to-talk, and voice through the `Channel` port.
