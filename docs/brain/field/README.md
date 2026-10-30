# What the field says

Claims from AI leaders, builders and users that bear on In the Loop, each with who said it, where, when, a link and a timestamp. They arrive from a private hub (`ai-brain`) as a pull request per week on a `brain/<week>` branch; the hub finds and verifies, this folder keeps what In the Loop needs and what it did with it. Quotes are kept to about 50 words with attribution. The transcripts stay in the hub.

| Path | What |
|---|---|
| `claims/` | One finding per file. Front matter: who, where, date, `at`, url, status (`verified`, `unverified`, `disputed`, `stale`), topics, and `why-here`: why the hub sent it to this project. |
| `topics/` | What we believe, per question, with claims as evidence: `adoption-gap`, `harness-design`, `context-and-memory`, `verification-and-trust`, `time-and-compute`, `interfaces-beyond-chat`. |
| `applied.md` | Where a claim changed something here: an ADR, a prompt, an eval, a guard, a line in `philosophy.md`. The loop is closed when a claim appears on this list. |

Working with it: `/brain add <url> ["quote"] [at mm:ss]` from any terminal sends a source to the hub; `/brain query …` answers from everything the hub knows; `/brain apply <claim> <what changed>` records it here. ADR-023 explains the split between hub and project.
