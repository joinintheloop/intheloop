---
id: sansbury-2026-10-29-hourly-ship-loop
who: Jacob Sansbury, Spawn (as quoted by Simon Willison)
where: Simon Willison's Weblog, link post on "How I Built the Most AI-Pilled Company in the World
date: 2026-10-29
url: https://simonwillison.net/2026/Oct/29/how-i-built-the-most-ai-pilled-company-in-the-world/
source: ai-brain (private hub)
status: verified
topics: [how-ai-is-used-best]
why-here: "long-running autonomous work with a tight feedback loop: production errors and user bug reports go straight to an agent, and the fix reaches the user in the same chat within an hour"
---
> "A loop this tight only works if it never stops, so we treat an hour without a ship as a SEV-0, our most severe kind of incident."

**Claim:** Spawn, a multiplayer game, is said to be developed by a swarm of agents that change live code and ship to production hourly. About 60% of work starts from a production error, a bug report from the in-game AI or a log anomaly. Rollback takes 30 seconds, alerts start an agent that owns the incident, and they break things on purpose to test recovery. They say they spend about 30x payroll on tokens (over $3M a month).

**Why it matters:** it is the most extreme working example of agents running the deploy loop, with the guards they rely on (fast rollback, incident ownership, drills). Any decision about how much to automate shipping can be measured against it.

**Caveats:** self-reported, read through Simon Willison's excerpt rather than the original post. Simon himself doubts it would work where failure costs more than a game. Per the post it needed Fable 5 or 5.1; Opus 5.5 "doesn't quite hack it", and GPT-6 Astra fixed a security review by turning every insecure feature off. The token spend is far above any budget Jack has.

**See also:** [[anthropic-2026-10-27-humans-still-operate-at-scale]], [[altman-2026-10-29-productivity-delta]], [[hashimoto-2026-02-never-the-same-mistake]]
