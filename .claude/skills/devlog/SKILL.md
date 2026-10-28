---
name: devlog
description: Append an end-of-session entry to docs/DEVLOG.md for In the Loop. Use at the end of every work session, or when asked to log progress.
---

Append one entry to `docs/DEVLOG.md` (newest at the bottom). Parts of it get published, so write plainly for a smart outsider: no internal jargon, no hype.

```
## YYYY-MM-DD: <short title of the session>

**Built:** what exists now that didn't before, in 2–5 bullets. Link PRs.
**Broke:** what failed or surprised us, with the actual error or trace evidence.
**Learned:** the lesson, and where it now lives (test, guard, prompt, ADR, CLAUDE.md).
**Numbers:** cost and tokens of live runs this session, eval scores if any.
**Next:** the next 1–3 things.
```

Rules:
- Facts from this session only. If something wasn't verified, say so.
- Name the run ids (`run_…`) for anything interesting, so readers can find the trace.
- Keep each entry under about 300 words.
