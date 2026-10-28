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

## 2026-10-28: Milestone 3, the app

**Built:**
- **Usage display:** before M3, the app stopped showing dollars on a subscription and now shows the plan's 5-hour and weekly usage. Most usage comes from building between meetings, so a per-meeting dollar meter was doubly misleading (ADR-007).
- **The Electron app,** which runs the *same* meeting core through a new `AppChannel` (ADR-008):
  - a live stage of the site (reloads when files change, click to point at an element);
  - decision and confirmation cards you can click or answer aloud;
  - a presence that listens, thinks and speaks;
  - a phase rail, transcript, and plan usage;
  - a building view after the meeting.
- **Voice:** whisper.cpp locally (0.4s per utterance once warm) and macOS `say`. Listening is always-on by default with a simple voice-activity detector; push-to-talk is a toggle.

**Broke:**
- The first run showed no host text at all. The renderer crashed on "destroy_ is not a function", because this Chromium returns a Promise from `scrollIntoView` and an arrow-expression effect handed it to React as a cleanup.
- Always-listening heard nothing in tests. macOS hadn't decided on microphone permission for the Electron binary, and Chromium waits on that even for its fake capture device. Tests now feed a WAV through the real pipeline in place of the OS mic.
- The mic started recording while the host was still mid-opening.

**Learned:** the `Channel` seam from M1 paid off: the app needed no meeting changes, only a new channel. End-to-end UI tests with Playwright's Electron driver found three real bugs in an hour.

**Numbers:** the smoke test (voice turn, typed turn, two host replies) used about 2% of the 5-hour window. 89 unit tests.

**Next:** trace viewer panel (M4).

**M3 gate (Codex review):** 13 findings, all fixed. The serious ones:
- **Decision and confirmation cards never resolved in the app.** The session's transcript wrapper was built with `Object.create(channel)`, so a stateful channel kept its pending choice on the wrapper, and answers went to the real object. The smoke test hadn't clicked a card. It does now, and a unit test pins the wrapper's behavior.
- **A page in the preview could navigate the whole app window,** handing itself the preload bridge, or forge "pointed" messages. Now the window refuses navigation away from the app, the iframe is sandboxed, IPC accepts only the app's own frame, point messages are accepted only from our iframe while pointing, external links are http(s) only, and only audio capture for the app page is permitted.
- **Lifecycle:** a failed start no longer locks meetings, "Back to projects" waits for the build, Esc and Leave drop queued speech, the mic releases if unmounted mid-start, and voice detection measures voiced time rather than buffer length.

I also truncated `App.tsx` with a careless script line during the fixes and restored it from git. A reminder that `open(p, 'w')` runs before the read in the same expression.
