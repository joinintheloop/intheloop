# Harness design

**What we believe (2026-10-29):** the model improves every few months; the harness is what makes it dependable in between (`philosophy.md`). The people shipping with agents describe the same parts: a short instruction file that points at a docs tree, tools for the agent to verify its own work, checks whose failures tell the agent what to do next, a curated context at each step, scheduled sweeps against drift, and a rule that every guard traces to an observed failure.

**Evidence**
- [[hashimoto-2026-02-never-the-same-mistake]]: "engineer a solution such that the agent never makes that mistake again"; each instruction line traces to a bad behaviour.
- [[openai-2026-02-harness-engineering]]: "What capability is missing, and how do we make it legible and enforceable for the agent?"; linters with remediation instructions; scheduled drift PRs. Unverified (read via a mirror).
- [[anthropic-2025-09-context-engineering]]: the smallest set of high-signal tokens; just-in-time retrieval.
- [[altman-2026-10-29-compute-as-instruction]]: budgets can be instructions, not just hard stops.

**What it points at here:** guards (ADR-003) and eval cases should each name the failure they prevent; the builder could get a self-explaining check (site-quality already does part of it); a scheduled sweep over projects for drift does not exist yet; tell the builder its budget up front and eval whether it plans to fit.

**Open questions:** which parts shrink as models improve (planning scaffolds, guards) and which grow (verification, provenance, records only the person can confirm)?
