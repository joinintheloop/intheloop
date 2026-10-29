# Planning meetings with a model

**Question:** can a stronger model write each meeting's plan between meetings (story, words, decisions with planned branches), so a fast host just follows it?

**Measured:**
- **Cost:** about 13–29k tokens per plan with Sonnet (est. $0.04 on an API key), across 4 sample projects and the `prepare-plans-branches` eval (5/5 passing).
- **Quality:** plans group changes into a story, keep factual questions open ("what's your street number?"), and turn real either/or questions into choices with a branch per answer.
- **Native meeting:** the host opened from the plan and put its planned "where should we start" choice on stage.

**What went wrong first:** a Codex review found six ways a plan could mislead a meeting, all now checked in code:
- duplicate option ids;
- a change hidden behind its id;
- overview cards pointing at made-up commits;
- renamed segments;
- reversed before/afters;
- a plan kept after a question changed.

**Decided:** ADR-016.
