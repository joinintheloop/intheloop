# Devlog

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
