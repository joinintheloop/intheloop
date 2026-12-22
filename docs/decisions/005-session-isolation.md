# 005: Isolate every agent session from the user's Claude account

- **Status:** accepted
- **Date:** 2026-10-28

## Context
On the developer's own Claude Code login (ADR-002), the first live meeting cost $0.157 on Haiku. The live edit that followed hit its $0.50 cap after 6 turns without committing anything. The traces showed why. In every session, the *second* API request wrote 65–100k new tokens to the prompt cache, even though only about 1k tokens of real content had been added. The pattern was intermittent and didn't depend on the system prompt or setting sources.

The cause: when Claude Code runs on a claude.ai login, it fetches the account's **claude.ai connectors** (Gmail, Slack, Drive, Calendar…), plus synced skills and plugins, asynchronously after startup, so they join the context from the second request on. A cheap two-request experiment confirmed it:

| Config | 2nd request cache write | Cost |
|---|---|---|
| default | 65,885–96,401 tokens | $0.014–0.098 (Haiku) |
| `disableClaudeAiConnectors: true` | 0–820 tokens | $0.0004–0.0007 |

Besides the cost, it's a privacy issue: a project's builder had the person's mail and chat tool names in context. The guard would have denied any call to them, but they shouldn't be visible at all.

## Options
1. **Document it** and tell users to remove their connectors. Fragile, and it punishes people for using claude.ai.
2. **Per-role settings:** set the flags in each role's options. That works, until a new role forgets them.
3. **In the runtime:** `ClaudeAgentRuntime` merges `ISOLATION_SETTINGS` (`disableClaudeAiConnectors`, `syncClaudeAiSkills: false`, `syncClaudeAiPlugins: false`) into every session's `settings`.

## Choice
Option 3, plus an explicit `skills` allowlist on the builder (bundled and plugin skills also leaked in; found in PR 5).

## Why
- Isolation is an invariant, not a per-role preference, so it lives at the single `query()` call site.
- **Measured effect on the same fixture transcript:** host $0.158 → $0.005. Live edits fit in their budget again ($0.13 for a full edit, screenshot and commit).
- It also makes runs reproducible: what an agent sees no longer depends on which connectors the person happens to have on their account. That matters for evals and replay (M2).

Lesson for the devlog: **read the cache-write column, not just the total.** One number (cache writes on request 2) pointed straight at a context leak that cost and prompt reading couldn't explain.

## Update, 2026-12-22: Claude Code's own memory (#303)
`ISOLATION_SETTINGS` also carries `autoMemoryEnabled: false`. Claude Code keeps notes per folder in `~/.claude/projects/<folder>/memory/`, on by default. A build on Opus 5.5 tried to save two there: the guard stopped both, but the turns were spent. A session could also have read notes left by the person's own Claude Code sessions in that folder. The runtime sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` as well, because `0` in the person's shell turns the memory back on over the setting (Claude Code's docs on environment variables). In the Loop's own brain and memory files are unaffected.
