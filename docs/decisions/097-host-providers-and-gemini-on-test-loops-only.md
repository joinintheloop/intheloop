# 097: The host behind a provider seam, and Gemini only on test loops

- **Status:** accepted; the test-loop rule is lifted by ADR-101 for a person who sets up their own key and agrees to what leaves the Mac
- **Date:** 2026-11-02
- **Builds:** phase 2 of `docs/design/host-and-worker.md` (§3 providers, §5 evals); works with ADR-003 (guards), ADR-049 (nothing said twice), ADR-093 to ADR-096

## Context
The owner: "I'll want to test multiple - so also build out with Gemini api so I can test." `session.ts` read Agent SDK messages directly, so no other host could run a meeting. Codex's review asked that a seam carry response and block ids, interruption generations, who executes a tool (and never twice), a "no useful output" timeout, and a fallback to Claude that restores the meeting, not just its transcript. The only Gemini key is on the free tier, where Google may use what it's sent; the spike saw 503s, 429s and a 30 s tail (research 2026-11-02-gemini-host-spikes).

## Options
1. **A provider interface under the session.** The meeting keeps the channel, stage, position, decisions, jobs and transcript; a provider only turns inputs into `HostEvent`s. Pro: every provider gets the same speech rules and tools; a fallback loses nothing. Con: a voice model (Live) fits less well (its words are spoken before the app can drop them).
2. **A separate meeting loop per provider.** Pro: each can be tuned freely. Con: two copies of ADR-049's rules and the job delivery, and a fallback would have to rebuild state.
3. **Gemini behind an OpenAI-style adapter library.** Pro: less code. Con: another dependency, and our guard and trace would sit outside it.

## Choice
1. `HostProvider.run()` reads the inbox and emits `HostEvent`s stamped with a response id and generation (`HostEvents`; a newer generation drops stale words, never a response's end). `claude` is the old session unchanged (a golden test recorded before the cut-over passes as is). `gemini-text` runs the slimmed tools (by phase and kind) through `ToolDispatcher`: the guard's own `decide`, zod checks, the same `tool.call`/`tool.result`/`permission` events, and a `ToolLedger` so a call runs at most once per input. Twelve seconds with no words or tool call, an HTTP error or a broken turn is a failure; the second in a meeting hands it to Claude, which gets the meeting state and context, the transcript, the actions already taken and the line still waiting, and whose repeat of a taken action returns the first result. `gemini-live` is bench-only.

**Gemini sees only synthetic meetings, enforced in code:** it runs only on a loop marked a test loop (`project.json` `dev.testLoop`, `inloop test-loop`), never on a shared loop, and Live never in the app; the session and the provider both check. It gets no pictures, and none of the person's brain, About me or other loops: only this loop's files. The bench marks its copies of eval cases as test loops and refuses any other set. The key comes from `INLOOP_GEMINI_API_KEY` or the Keychain and is scrubbed from every error. Nothing enables billing.

## Why
One owner of meeting state makes the fallback cheap and the comparison fair. Revisit if Live earns a place in the app (its spoken words need their own rules, design §3), or if the owner approves a paid, no-training key, which would lift the test-loop rule only by a new ADR.
