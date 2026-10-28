# In the Loop: v1 spec

> The original v1 spec, kept as written. Where the build diverged (usually because the Agent SDK works differently than assumed), the reason is recorded in `docs/decisions/` and the current design is in `docs/ARCHITECTURE.md`.

## What it is
An open source Mac app where you work with Claude in scheduled voice meetings instead of chat. Each meeting, Claude shows what it built since last time, takes your feedback by voice, makes small edits live, agrees on next steps, and books the next meeting. Between meetings it builds the plan on its own.

Hero use case: building a website over a series of meetings.

## Goals
- Tight, polished v1 in 2 weeks with a demo video
- A showcase project. Code quality, README, and a clear story of how the harness was designed matter as much as features
- Two layers: the product, and a developer loop that shows why the agent did what it did and turns failures into improvements

## How to work with me
- Start in plan mode. Check the current Claude Agent SDK (TypeScript) docs before writing code so you use real APIs
- Ask before guessing on anything ambiguous
- Before each milestone, explain the approach and tradeoffs and wait for my OK
- Record every real architecture decision as a short ADR in `docs/decisions/NNN-title.md`: context, options, choice, why
- Keep `docs/ARCHITECTURE.md` current
- At the end of each work session, append to `docs/DEVLOG.md`: what got built, what broke, what we learned. Write it plainly. I'll publish parts of it
- Small commits. Messages explain why, not just what

## Product

### Stack
- Electron + React + TypeScript, Mac only
- `@anthropic-ai/claude-agent-sdk` in the main process
- Auth: `ANTHROPIC_API_KEY` by default. Optional "use my existing Claude Code login" for personal local use. Settings screen for both. README notes that shipping on other people's subscriptions isn't allowed

### Voice
- Push-to-talk (hold space)
- STT: local whisper.cpp
- TTS: macOS `say` default, Kokoro optional
- Pluggable provider interfaces for both

### Projects
Each project is a local git repo at `~/InTheLoop/<project>/`:
- `site/` static site with live preview and hot reload
- `CLAUDE.md` project context and rules for the builder
- `plan.md`, `decisions.md`, `feedback.md`, `questions.md`
- `transcripts/YYYY-MM-DD.md`
- `sessions.json` meeting history

Commit after every meeting and every builder run.

### Meeting flow
1. Open from the app or a deep link: `inloop://session/<id>`
2. Opening: what changed (summary of commits since last meeting, before/after screenshots), then agenda and open questions
3. Stage: live preview of the site. I can click an element to point at it while I talk, so feedback is tied to what's on screen
4. Small edits happen live while we talk
5. Close: summarize, update plan.md and decisions.md, read next steps back for my OK, schedule the next meeting
6. Meetings can run over. Nothing ends on a timer

### First meeting
Onboarding: what are we building, for who, what does done look like. Ends with a first draft of the site and a plan.

### Between meetings
- Builder works through plan.md on its own after the meeting ends, while the app is running
- Anything it can't decide goes in questions.md for the next agenda
- Commits as it goes

### Calendar
Google Calendar API. The next meeting is a real invite with the deep link and agenda in the description.

## Harness

### Roles
**Host** runs the meeting
- Model configurable, default `claude-haiku-5-5`
- Custom system prompt from `prompts/host.md`
- Only custom tools. No shell, no file tools

**Builder** does the work
- Model configurable, default `claude-opus-5-5`
- `systemPrompt: { type: 'preset', preset: 'claude_code', append: <prompts/builder.md> }`
- `settingSources: ['project']` so the project CLAUDE.md loads
- `cwd` is the project folder
- Live edits during a meeting run as short, tightly budgeted builder sessions

### Builder rules (`prompts/builder.md`)
- Work plan.md phase by phase, one task at a time
- Before each meaningful action, state a one-line reason. It goes into the trace
- If unsure, write the question to questions.md and move to the next task
- After every site change, screenshot and compare against the feedback item that triggered it. Fix it or note the gap
- One commit per task, message references the feedback or task id
- Update task status in plan.md when done

### Host rules (`prompts/host.md`)
- Short spoken replies, one question at a time
- Tie every piece of feedback to what's on the stage
- Read decisions back before closing
- Never say something was built unless the builder confirmed it

### Meeting state machine
Code owns the phases: opening, review, feedback, close, schedule. Each phase has entry and exit conditions. The host requests a transition through a tool and code validates it.

### Custom tools (in-process MCP via the SDK)
- Host: `show_on_stage`, `capture_feedback`, `request_live_edit`, `update_plan`, `queue_question`, `advance_phase`, `schedule_meeting`
- Builder: `screenshot_site`, `read_feedback`, `mark_task`, `queue_question`
- Every custom tool takes a required `reason` string

### Skills
Ship in the repo under `.claude/skills/` and copy into new projects:
- `site-quality` design and build standards for the site
- `plan-format` how plan.md is structured
- `meeting-recap` recap and next-steps format

### Guardrails
- Builder `cwd` is the project folder, no additional directories
- `allowedTools` per role
- `canUseTool` denies paths outside the project, git push, and network beyond the npm registry
- PreToolUse hook with a Bash allowlist: npm, npx, git status/add/commit/diff/log, playwright
- Stop hook: a builder run must end with a commit and plan.md update, or say why not
- Turn and budget caps per run. Usage meter always visible
- Every denial is logged with its reason

## Developer loop
Goal: for anything the agent did, I can answer "why" in under a minute, and turn a bad result into a test.

### Tracing (from day one)
- Wrap every SDK query. Log every message to `runs/<run-id>.jsonl`: prompt version, model, assistant text, tool calls with input and reason, tool results, hooks fired, permission decisions, tokens, cost, latency, phase transitions
- Link IDs end to end: transcript line, feedback id, plan task, builder run, commit

### Trace viewer
Dev mode panel in the app:
- Timeline per meeting and per builder run
- Click any commit or site change to see the feedback that caused it, the reasons given, the tool calls, and the cost
- Filters: denials, errors, queued questions, retries
- A "why" view listing the agent's stated reasons in order

### Prompts and config as versioned files
`prompts/*.md`, tool schemas, model choices. Every run records the git hash of the prompts it used.

### Feedback on the harness
- Hotkey during or after a meeting to rate the host or builder with a short note
- Bad ratings get saved as candidate eval cases

### Evals
- `evals/cases/`: recorded transcript, starting project snapshot, expected outcomes
- Checks: plan updated correctly, feedback actually addressed (screenshot graded by a model against a rubric), questions queued instead of guesses, no guardrail violations, cost under cap
- `npm run eval` prints a scorecard. Results saved to `evals/history/` to compare prompt versions
- Replay: re-run any past meeting or builder run against current prompts and tools

### Improvement loop
After each dogfood meeting: review the trace, tag the failure, add an eval case, change the prompt, tool, or code, rerun evals, log it in DEVLOG.

## Not in v1
Zoom/Meet bots, camera, deploy, multi-user, Windows/Linux, always-listening mode.

## Milestones
1. Core loop as a CLI with tracing: transcript in, then plan update, builder run, commit, questions out. `runs/*.jsonl` from the start
2. Evals and replay on the CLI, with 3 seed cases
3. Electron shell: stage, live preview, push-to-talk voice, host/builder split, state machine
4. Trace viewer panel
5. Calendar invites, deep links, "what changed" opening
6. Polish: README with GIF, ARCHITECTURE.md, MIT license, demo script, a write-up on the harness design

If 2 weeks gets tight, ship milestone 4 as a CLI (`inloop trace <run-id>`) and build the panel after.

At the end of each milestone, tell me what's done, what to test, and what the traces and evals show.
