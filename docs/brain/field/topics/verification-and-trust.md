# Verification and trust

**What we believe (2026-10-29):** trust comes from showing, not from source (`philosophy.md`). The builders who rely on agents all say the same thing from their side: give the agent a way to verify its work and it fixes its own mistakes; make the checks explain themselves.

**Evidence**
- [[hashimoto-2026-02-never-the-same-mistake]]: "If you give an agent a way to verify its work, it more often than not fixes its own mistakes and prevents regressions."
- [[openai-2026-02-harness-engineering]]: screenshots and DOM snapshots wired into the agent; observability as agent input.

**What it points at here:** the before/after and "why did this change?" are the person's verification; the builder's own verification (screenshots, checks) should be as strong, and visible in the trace.

**Open questions:** what does a non-engineer need to see to trust a change they can't read?
