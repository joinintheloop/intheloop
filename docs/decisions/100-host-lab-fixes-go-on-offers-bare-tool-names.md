# 100: "Go on" carries on, an offer waits for its reply, and bare tool names work

- **Status:** accepted
- **Date:** 2026-11-03
- **Works with:** ADR-043 (what was heard of the orb's beats), ADR-094 (when Claude's answer is said), ADR-098 (known gaps), ADR-099 (the host lab)

## Context
The host lab's first runs (Haiku and Sonnet hosts, an Opus person and judge, 60 meetings) blamed four failures on the app, not the host's prompt. Each was reproduced from the code and the lab's traces:

1. **"Go on" restarted a cut answer.** The lab's person cuts in after the first sentence, which is the app's lead-in ("Claude's back on the hours question."). Nothing of the body had been heard, so `deliveryLines` fell through to the opening lead-in and said the whole thing again, exactly as the first time. Two more paths lost the place: an answer with a correction never lined up (what was heard was compared with `spoken`, not with the correction plus `spoken`), and in the Mac app `sayAnswer` counted the sentence that was playing when they cut in as heard, so "go on" skipped it.
2. **An offered answer was said unasked.** With the person's turn the host is told an answer is back and offers it ("Want it now?"). The app then said it at the first 2.5 s pause, before they replied.
3. **Meetings proposed at 11:30 PM.** See below: not a code bug.
4. **"No such tool available".** 25 of 959 host tool calls across 60 meetings used the bare name (`advance_phase`, `capture_feedback`, `save_charter`, 15 tools in all) instead of `mcp__host__…`. The SDK refuses those before any hook runs; the host then retried with the right name, a round trip of dead air each. Nothing was gated by phase: the Claude host always has every tool (ADR-098). The prompts and the app's own messages name tools bare, and the models sometimes copy that.

## Options
**After a cut in the lead-in**
1. **A: a resume lead-in, then the whole body** ("Picking up where I was on the hours question: …").
2. **B: the same lead-in again.** What happened; it sounds like a restart.
3. **C: no lead-in.** The body alone, after a "go on", can sound like the host's own words, which ADR-094 rules out.

**After an offer**
1. **A: a longer quiet (10 s) before saying it unasked.** Their reply comes first; `share_result` says it on a yes. A long silence still gets it said, so it can't hang.
2. **B: never unasked once offered.** Cleaner, but an answer whose offer was talked past waits for the recap.
3. **C: read the host's words for an offer.** Fragile; the host phrases offers many ways.

**Bare tool names**
1. **A: `toolAliases`** (the SDK's own map from a name the model emits to the real tool), bare name to `mcp__host__<name>` for every host tool; the guard allows those names too.
2. **B: a prompt change** to always use the full names. `prompts/` was being tuned by another process, and the app's own messages name tools bare in dozens of places.

## Choice
A in each. The offer mark is the job's existing `delivery.offered` (set when the host is told with the person's turn, or asked for what a running worker has). What was heard of a cut answer is matched by words against both the answer and its plain-speech form, sentence by sentence; if it can't be lined up the answer is said whole, with the resume lead-in. The Mac app's `sayAnswer` reports only sentences that finished playing, as the orb's beats do (ADR-043). A resumed delivery is recorded as `delivery.resumed` and `resumed: true` on `job.delivered`.

**Pushed back: 11:30 PM meetings (3).** The lab runs on a Mac in America/Los_Angeles at about 23:00 to 00:10, with the real clock. The meeting state says `meeting started: Tuesday, November 3 at 11:32 PM (when they say "same time", this is the time)`, which is true, and the host proposed "same time" for "the same slot as today" or when no time was given. The offsets (`-08:00`, after the 1 November DST change), the confirmation's local wording and the invite's UTC times were all right; the app picks no slots itself, and there is no "usual" time or cadence in the code. The fix belongs in the lab (run the host's clock at a daytime hour, for example a fixed `now` or `TZ`), or in the host's prompt (proposed wording in the PR).

## Consequences
- After a cut, the person never hears the opening lead-in twice, and a sentence cut mid-way is said again rather than lost.
- An offered answer waits up to 10 s of quiet for a reply. A "no, later" followed by a long quiet still gets it said; noted, not changed.
- A bare tool call costs no round trip. The two hallucinated names in the lab (`ask_decision_placeholder`, `capture_feedback_placeholder`) are still refused, as they should be.
- A phone meeting's cut still reports nothing heard (the phone only says it played a line or not), so there the body is said whole, with the resume lead-in.
