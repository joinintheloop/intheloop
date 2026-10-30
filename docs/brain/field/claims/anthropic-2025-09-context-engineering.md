---
id: anthropic-2025-09-context-engineering
who: Anthropic, Applied AI team
where: Effective context engineering for AI agents", anthropic.com/engineering
date: 2025-09-29
url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
source: ai-brain (private hub)
status: verified
topics: [model-vs-harness]
why-here: "the 6,000-character whole digest wants to become an index plus just-in-time reads"
---
> "find the smallest set of high-signal tokens that maximize the likelihood of your desired outcome."

Context is "a finite resource with diminishing marginal returns": every token "depletes this budget by some amount", and recall degrades as context grows. Agents should "maintain lightweight identifiers (file paths, stored queries, web links, etc.)" and load detail just in time. For long work: compaction near the limit, "structured note-taking" to memory outside the window, and sub-agents that each return "only a condensed, distilled summary". System prompts sit at an "altitude" between brittle hardcoded logic and vague guidance. Closing advice: "do the simplest thing that works".

**Claim:** the job is curating what is in the window at each step, not writing a better prompt once.

**Why it matters:** the brain digest is capped at 6,000 characters and sent whole (ADR-017). This argues for an index plus just-in-time reads once projects have more notes than that. It also justifies small claim files and an `index.md` here rather than one long document.

**Caveats:** a vendor's guidance about its own models, from 2025; the numbers behind "context rot" aren't in the post.

**See also:** [[karpathy-2026-04-llm-wiki]], [[openai-2026-02-harness-engineering]]
