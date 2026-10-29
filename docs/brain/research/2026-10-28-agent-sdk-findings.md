# Claude Agent SDK: what the spec assumed vs. what's true

The installed `sdk.d.ts` is the source of truth. These surprised us; the details are in ADR-003 and CLAUDE.md.

- **`canUseTool` can't guard.** It's the last permission step and is skipped for pre-approved tools. Guards live in a `PreToolUse` hook.
- **`allowedTools` pre-approves; it doesn't restrict.** `tools` decides which built-ins exist.
- **`settingSources: ['project']` loads the project's hooks and permissions,** so the builder must not be able to edit `.claude/`.
- **SDK MCP tools are deferred by tool search** unless `alwaysLoad: true`.
- **Cost and model usage on result messages are cumulative** in streaming sessions.
- **`options.env` replaces `process.env`.**
- **A single-shot `query()` throws after yielding an error result.**
- **On a person's own Claude login, Claude Code attaches their claude.ai connectors, skills and plugins:** 65–100k extra tokens per session (ADR-005).
- **An aborted query can return while an in-process tool callback is still running** (found in review, 2026-10-29). Wait for in-flight tools before touching git.
