# 094: When and how a background answer is said

- **Status:** accepted
- **Date:** 2026-11-02
- **Works with:** ADR-049 (nothing said twice), ADR-071 (one speaker at a time, the floor), ADR-078 (the bridge: fixed, content-free words), ADR-093 (the worker)

## Context
A worker's answer comes back while the meeting is doing something else. The design said "at the next natural pause". Codex's review: "never invents" isn't structural if the host says the answer; delivery is about conversational permission, not just silence; recheck when the audio starts; choose by relevance over age; keep answers cut off part-way; drop the promise "we'll have it before we wrap"; a decision that depends on a pending answer must wait, and a late answer that contradicts a decision should reopen it.

## Options
**Who says the answer**
1. **A: the app, word for word** (`spoken`), after an app-owned lead-in that only says whose it is ("Claude's back on the logo question.").
2. **B: the host, in its own words.** More natural, and where rounding and embellishing happen.

**Who says the hand-off**
1. **A: the app, at once, from a fixed set** ("Good question. I'll have Claude look into that. Let's keep going."), held by a test to name Claude and promise nothing about what or when.
2. **B: the host.** The bridge experiment showed a fast host's own lead-ins invent (ADR-078).

**When it's said unasked**
1. **A: only when the floor is clear and has been for a moment**: nobody talking (the window's and the phone's own floor, `meeting:floor`), nothing queued or playing, no decision or confirmation card up, the host not mid-reply, the person not just moved (2 s), quiet for 2.5 s. Checked again right before the first sentence sounds; if the person started talking, it's held (`job.held`) and stays ready.
2. **B: at the end of the host's next reply.** Simple, and it talks over a person who answers a card.

## Choice
A in each, plus:
- **Otherwise the host offers it.** With the person's next turn the host is told once that an answer is back, answers them first, then offers it in one line ("Claude's back on the logo question. Want it now?"). `share_result` has the app say it. "Tell me now" (said, or tapped on the chip) says a ready answer as soon as Claude's voice is free, or asks a running worker for what it has.
- **One at a time, the most relevant first:** a parked decision's answer, then the one most about what's on stage and what was said last, then the oldest.
- **The host can't add to it.** After the hand-off line and after an answer, the host's reply may add one question that hands it back and nothing else (ADR-049's rule after words the app said for it); a repeat or an answer of its own is dropped and recorded in `host.unsaid`.
- **When the host answered before handing over**, what it said goes to the worker, which corrects it (`corrects_host`), and the app says the correction first: "A correction from Claude on the … question: …".
- **Cut off part-way:** the job goes back to ready with what was heard; next time it's "The rest of Claude's answer on …:" and only the unheard sentences. Started twice and never heard to the end, it's left in the chat rather than said a third time.
- **Parked decisions:** `look_into` with `need: decision` parks it: `ask_decision` refuses it while the job runs ("offer another topic"), unless the person wants to decide now (`decide_anyway`). When the answer is said, the host is told to ask it now. An answer that comes after they decided anyway is still said ("…, which you've already decided:"), and that decision may be asked once more.
- **A slow job** gets one app line at a clear moment after 45 s ("Claude's still looking into …"), promising nothing about when. A failure gets "Claude couldn't find that. I've noted it for after the meeting." and is filed as an open question.
- **The meeting ends first:** an answer back but not said is filed at once (this meeting's commit takes it); one still running is filed when it finishes (ADR-093), with one notification for the meeting: "Claude finished looking into 2 questions from your meeting. They're in your notes for next time." It has its own id (`jobs:<loop>`), so it never replaces a build notice, and isn't held to the build's once-a-day limit because the person asked for it in the meeting.

## Consequences
- The worker's words reach the person unchanged; the host's words can't carry an answer it handed over.
- An answer can wait a while in a busy meeting; the chip shows it's ready, and one tap says it.
- The host is told less in its own words and more by the app; the judge's weave items (design doc, section 5) are the check on whether that sounds stilted.
