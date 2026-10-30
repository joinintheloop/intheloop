---
id: openai-2026-02-harness-engineering
who: Ryan Lopopolo, OpenAI (per secondary coverage; the original page returned 403 to our fetch)
where: Harness engineering: leveraging Codex in an agent-first world", openai.com
date: 2026-02-11
url: https://openai.com/index/harness-engineering/
source: ai-brain (private hub)
status: unverified
topics: [model-vs-harness]
why-here: "linters that explain themselves to the builder and a scheduled drift sweep over projects are both missing"
---
Reported claims (read through a mirror, so quotes are as mirrored): a team built about a million lines of code in five months with "0 lines of manually-written code". When something fails the question is "What capability is missing, and how do we make it legible and enforceable for the agent?" rather than a better prompt. `AGENTS.md` is a short table of contents (about 100 lines) into a structured `docs/` tree of design docs, plans and LLM-formatted references. "What Codex can't see doesn't exist": decisions from Slack have to be written into the repo. Architecture is enforced by custom linters whose errors carry "remediation instructions" written for the agent. Background agents scan for drift on a schedule and open refactoring PRs.

**Claim:** at scale the harness is docs, linters and loops that make the right behaviour legible and enforceable, and the humans move to designing those.

**Why it matters:** the dev side already does the table-of-contents CLAUDE.md and the self-checking scripts. The product side has `prompts/` and guards (ADR-003) but no linter that explains itself to the builder, and no scheduled drift sweep over projects. Both are candidates.

**Caveats:** read via a mirror; verify against the original before quoting publicly. Enterprise scale, one product, no failure cases given.

**See also:** [[hashimoto-2026-02-never-the-same-mistake]], [[karpathy-2026-04-llm-wiki]]
