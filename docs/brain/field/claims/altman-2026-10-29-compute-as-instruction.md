---
id: altman-2026-10-29-compute-as-instruction
who: Sam Altman, OpenAI CEO
where: Cheeky Pint, with John Collison
date: 2026-10-29
at: "00:14:34"
url: https://www.youtube.com/watch?v=iMsUcCYNKqY&t=874
source: ai-brain (private hub)
status: verified
topics: [where-models-are-going, model-vs-harness]
why-here: "tell the builder its budget up front instead of a hard stop; eval it"
---
Collison: "You can't quite prompt an agent to where it's like: go do a really good job of this and don't spend more than $10,000." Altman: "You can." Collison: "Will it do a good job of it?" Altman: "Yeah, if you say do the best job you can with $10,000 of compute. Yes, it will understand that."

**Claim:** a budget can be given to the model as an instruction, and current models respect it. Capital allocation at OpenAI "is sort of compute allocation", and it is hard to know a priori what a task will cost.

**Why it matters:** the builder runs between meetings with a budget (ADR-003 `max_budget_usd`, plan usage on a subscription). Today the cap is a hard stop. The claim suggests telling the model its budget up front, so it plans the work to fit rather than running out mid-way. Worth an eval before believing it.

**Caveats:** anecdotal, about OpenAI's models; "understand" is not "obey".

**See also:** [[altman-2026-10-29-productivity-delta]]
