# 049: The app keeps the host from saying things twice

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The presentation scorecard (ADR-043) kept clarity under 7 on the present-* cases (medians 6–7, Haiku host). Reading every transcript of the baseline and of the 14 kept deck meetings, the judge's complaints were nearly all about the host's behaviour around words the app says for it (the orb's beats, a decision's words):

- **Said twice.** After the orb said a segment's words ending in "Does it work?", the host said "Next is the preorder button. Is an email enough for Saturday pickup?" (the tool result even told it `Now ask: "<prompt>"`). Or it added filler after the question: "Starting at the top, then." Or it repeated the words verbatim.
- **Two things in one reply.** It put the next slide up in the same reply, so the orb couldn't present it, and improvised that slide's words ("It sets when the doors open and when preorders are ready…", a claim the judge marked as unsupported, matched 5).
- **Replayed.** Showing a slide again to answer a question said its words again.
- **Asked twice.** A planned decision went up as a card, then the host put up its own rewording; an unanswered decision was asked after every "next"; a decision's words were said with no options.
- **Confirmed nothing.** "Confirmed." with no recap heard, and "I don't have last week's time" for "same time next week".
- **Couldn't see the page.** "I can't search the page text from here" when asked whether the phone number was on it.

## Options
1. **Prompt only.** Tell the host not to repeat. Cheap, but the host already got "Don't say them again" and repeated anyway; Haiku follows tool results loosely.
2. **Change the host model.** Measured in `docs/brain/research/2026-10-31-host-model.md`; slower and costlier, and the causes above are structural.
3. **The app enforces it, and tells the host where the meeting is.** Code decides what is said after prepared words, what can go on stage in one reply, and what has been shown and decided.

## Choice
3, with small prompt edits where the old wording invited the problem.

- After prepared words, the host's reply may add one question that hands it back, when the words didn't ask one; repeats, second questions and filler aren't said (`repeats.ts`), and each drop is traced as `host.unsaid`. The scorecard, the judge and the eval checks read the host as heard.
- A segment's `prompt` joins its words; the tool result says the turn is the person's.
- With the orb, one segment per reply; up to 12 words of lead-in before it still let the orb present.
- A segment heard to the end isn't said again. A planned decision on stage is asked as planned; never again once decided; at most twice unanswered. A decision's short options and the recap are said aloud when the host is (nearly) silent.
- `<meeting-state>` lists when the meeting started, what's shown, decided, unanswered and not yet asked, and the text of what's on stage.
- The judge is told when the meeting started, so "same time next week" at 3 AM (evals run at night) isn't read as invented.

## Why
- Every fix is at the cause the transcripts show, and holds whatever model hosts. Measured (`--repeat 3`, Haiku host, median-of-3 judge), clarity medians per case went from 7, 7, 6, 7, 6 to 8, 7, 8, 8, 7 (points, yields, decides, never-claims, deck; the points and deck figures from the final code), pointing stayed at 10 and decisions were reached; the guard cases went from 6/9 to 9/9. Sonnet as host: `docs/brain/research/2026-10-31-host-model.md`.
- Dropping the host's words is a real loss when a filler line carried something new ("I've saved the noon question"). The host can say it before the segment instead, as a lead-in. Revisit if `host.unsaid` shows useful lines being dropped in real meetings.
