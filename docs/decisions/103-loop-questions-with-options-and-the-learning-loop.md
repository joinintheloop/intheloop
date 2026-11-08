# 103: Loop questions with options, and "Learn something" as lessons

- **Status:** accepted
- **Date:** 2026-11-07
- **Builds on:** ADR-024 (loop folders), ADR-055 (the kickoff's role and step cards)

## Context
The owner, on the "Learn something" loop: "if I want to learn something: how often check-ins, my current level of knowledge, how I like to learn — read, YouTube videos, etc.; do I want homework. And then create syllabus and lessons in presentations (builder)."

A loop's first-meeting questions were free text (`id`, `title`, `ask`), put on stage as a text card and asked "only if still open". These four are pick-one questions with a small, known set of answers, which is what the kickoff's decision card is for (the role and step cards, ADR-055). Two more gaps: the answers had nowhere the builder reads (decisions go to `decisions.md`, which the builder doesn't see), and the check-in answer should set how often the loop meets, which today is the `meeting.frequency` preference (the start sheet and `save_loop` write it; the host reads it when it books the next meeting).

## Options
1. **Hard-code the four questions** in the kickoff for the hobby loop. Quick, but nobody else's loop could ask a pick-one question.
2. **Options on any loop question** (`options: [{ id, label, detail?, frequency? }]`), turned into a decision card by the kickoff, with the pick saved by code. Opens the card to every loop, bounded like every other loop field.
3. **A new kind of saved answers** (an `answers.md` beside the charter). A new managed file that every prompt would need to learn to read, for what a note already does.

## Choice
2, and the answers go where the builder, the meeting planner and the host already look: the project's notes.

- **Schema:** a question may have 2 to 5 `options`, each with a loop-style `id`, a `label` (40), an optional `detail` (90) and an optional `frequency` (40, plain words). Ids must differ. Strict, so nothing else rides along. A question without options works as before.
- **The kickoff** (`onboardingScript`): a question with options becomes a decision segment (`question` = its `ask`, the options without `frequency`), with words that say to ask it on the card. Planned decisions are already listed to the host until asked (ADR-049), so the cards get asked, one at a time.
- **The pick** (`ask_decision` in an onboarding meeting, `src/core/project/loop-answers.ts`): recorded as a decision as before, plus a note "Title: Label (detail)" (`addNote`), which reaches every agent through the brain digest. An option with `frequency` also saves the learned preference `meeting.frequency`, the same one the start sheet and `save_loop` write, so the host proposes the next meeting at that cadence and `remember` can still change it. The host is told not to ask how often again in "How we'll work" and to pass it to `save_loop`.
- **Not asked twice:** a frequency chosen on the start sheet (a project memory with that key, `setupChoices`) skips any card whose options set a frequency, and the opening says what they chose, as ADR-055 does for the role.
- **One pick, not several.** The decision card takes one answer. "How do you like to learn?" has "A mix", and the host is told to keep anything more they said with `save_note`. Multi-pick cards would be a renderer and phone change.
- **The hobby loop:** asks how often (weekly / twice a week / every 2 weeks), level (new / some basics / experienced), how they learn (reading / videos / hands-on / a mix) and homework (small / a stretch / none); what they want to learn and the goal are the kickoff's own opening and goals. The builder keeps `syllabus.md` and one deck per lesson (`lesson-NN.slides.md`), always one unseen lesson ahead, matched to level and style, with homework only if asked. The host checks homework first, goes through the lesson deck, then agrees the pace. Step size moves from `small` to `day`, so the first build makes both the syllabus and lesson 1. Picking the role a loop suggests now keeps the loop's step size and involvement (`resolveRole`); before, accepting the manager card dropped the step to the manager's own `small` (Codex review). Picking another role still brings that role's own. Meetings default to 20 minutes.
- **Links:** the builder has no web search (`BUILDER_TOOLS`), so it gives a URL only if it opened it or the person supplied it, and otherwise writes what to search for and where. Giving the builder WebSearch would let lessons carry real, checked links, but it is a change to what the builder may do (ADR-024's contract is about loops, but the tool list is the app's), and it adds cost to every build; left for its own decision.

## Why
Every loop gets pick-one questions for the price of one optional field, the answers land where the agents already read, and the cadence uses the one mechanism that already exists instead of a second. Old loops and projects are unchanged (ADDITIVE): the field is optional, and the plan fingerprint already covers `firstMeeting`, so prepared plans for hobby loops go stale and are rewritten.

Limits: a re-asked card (a decision reopened by a worker's answer) adds a second note; the later one is the one that holds, and both are visible. Nothing measures yet whether the builder's lessons fit the picks; that needs an eval case with fixtures for each style.
