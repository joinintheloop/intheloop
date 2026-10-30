---
id: anthropic-2026-10-27-brain-and-hands
who: Katelyn Lesse (head of engineering) and Angela Jiang (head of product), Anthropic; speaker not assigned in the transcript
where: Latent Space podcast, "How Anthropic ships Claude with Claude
date: 2026-10-27
at: "00:06:45"
url: https://latent.space/p/opus55/
source: ai-brain (private hub)
status: verified
topics: [model-vs-harness]
why-here: "an agent runtime design question for the builder: which parts must survive, which run untrusted work, which secrets need to be where code runs"
---
> "Like the harness is over here, the hands are over there. And it's just like not even a problem that you would have to contemplate."

**Claim:** in Claude Managed Agents, Anthropic keeps the session log and harness apart from the sandbox that runs code. Per the host's write-up, a failed sandbox does not kill the session, and credentials are held outside the sandbox and attached through a proxy, so code running there has no credential to read.

**Why it matters:** it gives three questions for any agent runtime: what has to persist, what executes untrusted work, and which secrets must be present where code runs. It also suggests the harness can outlive its sandbox.

**Caveats:** the quote is verified at the marker for 6:45, but the speaker is not named in the auto-transcript. The credential and persistence details come from swyx's written summary of the episode, not from a quote I checked. Anthropic is selling Managed Agents. No `&t=` link: the page has no video id.

**See also:** [[altman-2026-10-29-sandbox-needs-trusted-alignment]], [[openai-2026-02-harness-engineering]], [[anthropic-2026-10-27-humans-still-operate-at-scale]]
