# The brain

What we know that isn't code: the thinking behind In the Loop, what the owner has asked for, and what research turned up. Agents working on this repo read it before product decisions and add to it as they go. `CLAUDE.md` is for how to work in the repo; this is for **why** and **what we learned**.

| File | What goes in it |
|---|---|
| [`philosophy.md`](philosophy.md) | The thesis: why meetings instead of chat, why not an editor and a CLI |
| [`owner-notes.md`](owner-notes.md) | A pointer: the owner's notes moved to the private companion repo on 2026-12-03 |
| [`research/`](research/) | One dated file per finding: the question, what we found, the evidence and sources, what we decided |
| [`field/`](field/) | What the field says: claims from AI leaders, builders and users with provenance, delivered weekly from the private ai-brain hub, plus topic pages and where each claim was applied (ADR-023) |
| `private/` | Gitignored. Notes that shouldn't go public with the repo (people, money, unreleased plans) |

**Adding to it:**
- Something the owner states that should outlive the conversation goes in the private repo's `brain/owner-notes.md`, quoted where possible.
- Research (a measurement, a comparison of options, a policy read) gets its own file: `research/YYYY-MM-DD-topic.md`.
- When it turns into a design choice, the ADR in `docs/decisions/` links back here.
- This folder is public with the repo. If in doubt, use the private repo.

Related:
- `docs/ORIGIN.md`: the raw notes the project started from.
- `SPEC.md`: the original v1 spec.
- `docs/ROADMAP.md`: what comes after v1.
