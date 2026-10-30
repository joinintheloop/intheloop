# 023: What the field says comes from a hub, not from this repo

- **Status:** accepted
- **Date:** 2026-10-29

## Context
The owner wanted a record of what AI leaders, builders and users say about working with AI, with provenance (who, where, timestamp), to inform the harness and a later public guide. The same sources also feed brains for his other private projects. `docs/brain/` already holds philosophy, owner notes and our own research, and goes public with the repo.

## Options
1. **Collect it here**, in `docs/brain/`. Simple, but every other project would re-find the same podcast, and raw transcripts and Reddit threads would sit in a public repo.
2. **One private hub that finds and sorts, with a thin brain per project.** The hub (`ai-brain`) owns the watchlist, the fetcher, the transcripts and the claims; it routes each claim to the projects that want it as a weekly PR. This repo keeps only the claims routed to it, its own topic pages, and where each claim was applied.
3. **A shared database or a notes app.** Queryable, but not reviewable in a PR, not in the repo the ADRs and prompts live in, and not plain files.

## Choice
Option 2. The hub follows Karpathy's LLM-wiki pattern (raw sources, agent-maintained pages, an index read first, ingest/query/lint) and the shape of an earlier private fetcher (stdlib fetcher, `seen.json`, a headless curator with a written bar, run on a schedule). Here:
- `docs/brain/field/claims/`: one finding per file with a `why-here` line; quotes of about 50 words; no transcripts, no Reddit usernames.
- `docs/brain/field/topics/`: what we believe per question, citing claims.
- `docs/brain/field/applied.md`: the loop is closed when a claim changes an ADR, a prompt, an eval or a guard.
- Arrival is a PR on `brain/<week>`; nothing lands without review.

## Why
- Every resource is found and transcribed once, and this repo stays public-safe.
- The review point is where the decisions are made: a PR here, next to the ADRs and prompts the claims should change.
- Revisit if the hub's PRs go unreviewed for a month (then the sweep is noise and the bar in the hub's `sorter.md` is wrong), or if the per-project brain in the app (ADR-017) grows an index and search, at which point the same mechanism could serve both.
