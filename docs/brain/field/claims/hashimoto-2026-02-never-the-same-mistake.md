---
id: hashimoto-2026-02-never-the-same-mistake
who: Mitchell Hashimoto, creator of Terraform and Ghostty
where: My AI Adoption Journey", mitchellh.com
date: 2026-02-05
url: https://mitchellh.com/writing/my-ai-adoption-journey
source: ai-brain (private hub)
status: verified
topics: [how-ai-is-used-best, model-vs-harness]
why-here: "every guard and eval case should trace to an observed failure; the builder needs its own check tools"
---
> "you take the time to engineer a solution such that the agent never makes that mistake again."

Also: of his AGENTS.md, "Each line in that file is based on a bad agent behavior", and that this "almost completely resolved them all". The goal is to "give the agent fast, high quality tools to automatically tell it when it is wrong", because "If you give an agent a way to verify its work, it more often than not fixes its own mistakes and prevents regressions." On attention: "Don't let the agent notify you"; he aims to have an agent running at all times and manages it "maybe" 10 to 20% of the day. On chat: "Immediately cease trying to perform meaningful work via a chatbot."

**Claim:** the way to work with agents is a loop of noticing a bad behaviour and installing a permanent fix, as an instruction or a tool, and giving the agent ways to check itself.

**Why it matters:** it's the `crutch:` tag rule and the learnings ladder (test > hook > skill > CLAUDE.md line) stated by someone else. For the product: every guard and eval case should trace to an observed failure, and the builder should have its own screenshot and check tools (it has `site-quality`). "Don't let the agent notify you" is the meeting cadence argued from the other side.

**Caveats:** an expert engineer's workflow; he says himself he is only sometimes effective at keeping agents busy.

**See also:** [[openai-2026-02-harness-engineering]], [[altman-2026-10-29-productivity-delta]]
