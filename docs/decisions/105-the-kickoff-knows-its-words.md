# 105: The kickoff knows its words: the app says the welcome and each question, the host acknowledges

- **Status:** accepted
- **Date:** 2026-11-08
- **Works with:** ADR-049 (nothing twice), ADR-055 (the kickoff), ADR-078 (the bridge), ADR-094 (the hand-off line), ADR-099 (speak first, `Floor`), ADR-102 (the kickoff walks itself)

## Context
The owner, 2026-11-08: "ensure that 1st meeting on a loop is really clean; the host should be fast and know what they are saying beforehand for most things; if host needs some time to ask claude -- say something like 'let me check' -- goal is fast answers, like a human coworker … this is a super important major flow of the software."

The kickoff's parts had only hints for the host (`say`: "Ask what they want to have at the end…"), so the host wrote every line, including questions that were fixed before the meeting existed. In the owner's own kickoff (`run_01m6ww495rf8b7d4gd7cpzacb2`) the welcome took 6 s to its first words and each turn 3 to 9 s, and the host narrated its tools ("Saved: …", "Here's the why card"). Measured on the Mac app with `voice-timing.ts` and a fresh website loop on main: **Join → first sound 8.6 s**, end of the person's answer → Claude's first words 5.8 s, with "Let me have a look." as the bridge after "It's a website for my bakery".

## Options
1. **Prompt the host to be quicker.** Haiku is already fast to its first token (about 1 s); the wait is the round trip, the tools and the speech. ADR-099's lesson: rules in the app hold, prompt rules don't.
2. **A model writes the kickoff's words before the meeting**, like the later meetings' plans (ADR-016). Nothing about the kickoff's questions depends on a model, and a planner run per new loop costs plan usage for words that are the same every time.
3. **The kickoff's questions are written in code and said by the app** (chosen): the host keeps what only it can say (the read-back of their answer, the standard, how you'll work, the first plan).

## Choice
3:
- **Every kickoff part whose question is always the same has its words** (`onboardingScript`, as `script` and one beat): the welcome ("Hi! This first meeting sets up how we'll work together." plus the loop's own `firstMeeting.welcome`, a new optional loop field, and its `firstQuestion`), the role and step cards, goals, the look where a loop gives a `lookQuestion` (website, brand, event), and the loop's own questions. Each ends on its question. The details, and the look for other loops, stay the host's: it asks only what's still open and what fits.
- **The app says the welcome the moment the person joins**, from speech made on the pre-join screen (`prepareOpening` now makes the kickoff's first two parts). For a loop they described, the app says hello and how it works, and the host goes on with what it leaves out while that plays.
- **When a part is answered, the app asks the next one** (`walkOn`): the host's reply is a short read-back in their words (up to 30 words may come first, `KICKOFF_LEAD_IN`), then its tools, and the app says the next part's words; what the host writes after them isn't said. The part after that is made into speech while the person answers (`Channel.prepareSpeech`).
- **A card pick is said back at once** in fixed words before the next question ("The client, then. I do the work, and you make the big calls." — `ROLE_HEARD`; "A day's work, then."), so a pick never waits on the host.
- **The bridge after an answer is a short "Okay."** (first "Mm-hm.", changed Nov 10: the voice read "mm" and "hmm" oddly, so every bridge phrase is now real words) (`BRIDGE_HEARD`, `Bridge.turn(…, { answering })` in a kickoff), not "Let me have a look."
- **The hand-off line is a coworker's "let me check"**: "Let me check with Claude. Let's keep going meanwhile." and its variants (`HANDOFF_LINES`, `HANDOFF_PARKED`).

## Why
Measured the same way on the branch: **Join → first sound 0.3 s** (from 8.6 s), a role pick → the app's line 1.3 s, and end of an answer → first words 3.8 s (from 5.8 s), with the read-back now coming before a question it no longer has to write. The kickoff's questions were never the host's to invent, and saying them from code keeps them the same in every kickoff, short, and free of tool narration.

Not changed: the parts that need what was said (the standard, how you'll work, the first plan) stay the host's, and the person can still go anywhere with Next.

## Amendment (2026-11-08, same day)
The first version gave the look and the details fixed words in every loop. The onboarding evals caught it: `onboarding-modes` (a public-speaking loop) went from 3/3 to 1/3, because the app asked "what do you like the look of" and a details question that the host used to skip, and the meeting ran out before the standard and the booking. Now only loops whose look always matters carry a `lookQuestion`, and the details are the host's. The eval cases' role checks also gained the role card's own words ("your role", "the board", "the client" …), which the app says now, and `onboarding-youre-the-board` lost a date that had passed ("Thursday the 5th"). The same runs showed a question said twice without the orb: words the app says as the host's line now count as heard at once, so showing that part again doesn't repeat them (the orb's beats were already marked when they finish).
