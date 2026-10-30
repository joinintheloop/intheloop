# Context and memory

**What we believe (2026-10-29):** context is a budget, so send identifiers and let the model load detail when it needs it; let the model maintain the knowledge files and keep an index it reads first. The app's per-project brain (ADR-017) sends a capped 6,000-character digest whole; this is the direction it grows in.

**Evidence**
- [[anthropic-2025-09-context-engineering]]: attention budget, lightweight identifiers, structured notes, sub-agents returning distilled summaries.
- [[karpathy-2026-04-llm-wiki]]: raw sources, an LLM-maintained wiki, `index.md` and `log.md`; the person supplies sources and questions.
- [[openai-2026-02-harness-engineering]]: a 100-line table of contents over a docs tree; "what Codex can't see doesn't exist".

**What it points at here:** an index the host reads first and pages the builder updates after each run, instead of one notes file; a lint pass over project brains.

**Open questions:** at what project size does the whole digest stop working? Measure before building search.
