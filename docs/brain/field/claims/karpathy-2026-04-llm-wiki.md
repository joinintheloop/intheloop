---
id: karpathy-2026-04-llm-wiki
who: Andrej Karpathy
where: GitHub gist "LLM Wiki", after a post on X
date: 2026-04-04
url: https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f
source: ai-brain (private hub)
status: verified
topics: [how-ai-is-used-best, model-vs-harness]
why-here: "what the per-project brain (ADR-017) grows into: an index the host reads first, pages the builder updates"
---
Three layers: an immutable collection of raw source documents, a wiki of "LLM-generated markdown files", and a schema file (CLAUDE.md or AGENTS.md) that says "what the conventions are, and what workflows to follow". Three operations: **ingest** (the LLM reads a source, writes a summary page, updates the index and 10 to 15 related concept pages, appends a log entry), **query** (it "searches for relevant pages, reads them, and synthesizes an answer with citations", and good answers are filed back as pages), **lint** (a periodic check for contradictions, stale claims, orphan pages, missing cross-references). Navigation is an `index.md` the LLM reads first and an append-only `log.md` with grep-parseable headings such as `## [2026-04-02] ingest | Title`. No vector database; the index works "at roughly 100 sources and hundreds of pages".

**Claim:** for a personal knowledge base the LLM should write and maintain the wiki; the person supplies sources and questions. Compounding comes from filing answers back in.

**Why it matters:** this folder is built on it (ADR-023). It also sketches what the app's per-project brain (ADR-017, plain files, capped digest, no search) grows into: an index the host reads first, and pages the builder updates after each run.

**Caveats:** one person's workflow; he prefers ingesting one source at a time, which doesn't suit automated sweeps without a review step.

**See also:** [[anthropic-2025-09-context-engineering]], [[openai-2026-02-harness-engineering]]
