# 137: The kickoff asks each question once

- **Status:** accepted
- **Date:** 2026-12-07
- **Ticket:** B24 (jackinthesandbox/intheloop#172)

## Context
In the owner's kickoff for a groceries app (Nov 10), the host asked "Any constraints, dates or budget I should know about?" four times. After the look question he kept describing the app (visual like NYT Cooking, then ingredients with a link, then adjustable recipes, then a review screen), talking over the question each time. Each reply saved the addition correctly and then asked the details question again. ADR-049's guard only drops repeats within one response, so a question asked again in the next response got through. The details part has no prepared words (what's still open depends on what was said), so the host writes that question itself every time.

## Options
1. **Prompt only.** Tell the host to ask once and fold additions in. Cheap, but ADR-049 found the fast host repeats even when told not to.
2. **The app drops a question already asked earlier in the kickoff.** Keep a list of questions heard across responses; a later question that says the same thing again isn't said, and is traced as `host.unsaid` with `why: "reasked"`.
3. **Track which charter part each question was about and re-ask only when unanswered.** More precise, but needs the host to label its questions, which it does loosely.

## Choice
2, with the prompt told the same thing (1), in the kickoff only.

- Kickoff only (`script.kind === 'onboarding'`): there every question is about one part of the charter, and asking it again is never what the person needs. In review meetings a short question like "Anything you'd change there?" after each change is fine, so they're left alone.
- A question is "the same" by ADR-049's `restates` rule against the earlier questions only (most of its meaning words, every number). Short questions ("Does that match?") have too few meaning words to ever count.
- It may be asked again when the person asks to hear it ("sorry, what was the question?") or after the app's quiet nudge (ADR-102), which asks the host to put it more simply. A question they talked over still counts as asked: on Nov 10 the trace shows he cut off most of those questions to keep adding, so not counting them would have let every repeat through, and the captions showed each one.
- When the question is dropped, what's said is the short acknowledgement of what they added. The question still stands; the prompt tells the host that "none" or "that's it" answers it and to move on.

## Consequences
- `test/kickoff-asks-once.test.ts` replays the Nov 10 pattern through `runMeeting`; the `onboarding-adds-more` eval runs it with a real host (`host_says` now takes `max`).
- If the person never answers a dropped question, it stays open; the standard and plan are drafted without it, as when they say "no".
