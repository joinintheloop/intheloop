# 107: Say what the first meeting is before it starts, and one design for starting a loop

- **Status:** accepted
- **Date:** 2026-11-08
- **Works with:** ADR-034 (freeform start), ADR-055 (the kickoff), ADR-060 (design is trust), ADR-102 (the host leads the kickoff), ADR-104 (a simpler first screen)

## Context
The owner, 2026-11-08: "ensure 1st meeting on a loop is really clean … new meeting presentation and selections are really clean. This is a super important major flow of the software."

Walking from New loop to the first meeting as a first-time user:
- **Nothing said what Start leads into.** The sheet's button says "Start first meeting", but not that it's a meeting now, how long, or what for. The pre-join then said "Your first meeting: Claude will ask what you want to build" (a website's words, for a birthday party), with an empty line where the time goes and no agenda. The kickoff that follows is about ten minutes on your role, goals, the look and how you'll meet: a surprise.
- **Things looked decided before they were.** A new loop's hero showed a role chip ("Working alongside you") and its page's charter card a role ("A coworker, a day's work"), then the kickoff asked "What is your role?".
- **"Meet for 25 min"** behind More ways to start read as the first meeting's length.
- **The empty Home**, the very first screen anyone sees, was a plain white card with the question on it, while the same form in the sheet sat on the brand's pine field. The owner (2026-10-31) called plain white with text untrustworthy.
- The box had a resize grip in its corner.

## Options
1. **Copy fixes only.** Cheapest, but the first screen stays white and each place keeps its own words for the first meeting.
2. **One description of the first meeting, used everywhere it's about to start, and the empty Home in the sheet's design** (chosen).
3. **A step between the sheet and the pre-join explaining the kickoff.** Another screen (ui-principles: four screens), and another click before a meeting that is itself the explanation.

## Choice
2.
- `firstMeeting(project)` in `home-logic.ts` is the one description: "First meeting · about ten minutes", a sentence on what it's for (a starting point's says you go through its charter), and an agenda of the kickoff's own segment titles (Your role; Goals, and when it's done; What you like the look of; How we'll work; First plan). A test checks those titles against `onboardingScript`, so the pre-join's agenda is what the meeting shows.
- The new-loop sheet's footer says it in one line beside the buttons (`FIRST_MEETING_NOTE`); the loop's hero puts the length where a booking's time goes; the pre-join shows the length, the sentence and the agenda.
- Before the first meeting, the hero hides the role chip and the charter card shows no role (with "Your role, the goals and what done looks like get written in your first meeting").
- The rhythm reads "Then meet for".
- The empty Home uses the sheet's design: the question, the line under it and the box on the pine field, the picks, Start and the one line on building on a paper panel (the same light island as the sheet in dark mode). The box can't be resized in either.

## Why
The kickoff is the product's first impression, and a meeting you weren't told about is a worse one than a sentence you skip. Saying it in the places you already look (the button's neighbour, the hero, the pre-join) adds no step and no control. Deriving every place from one function keeps them from drifting the way "what you want to build" did.

**Revisit** if the kickoff's typical length moves well away from ten minutes (the host lab measures it), or if its segments are renamed (the test fails).
