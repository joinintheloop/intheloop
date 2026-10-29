# Philosophy

Working notes on why In the Loop is shaped the way it is. They come from the owner's own notes (`docs/ORIGIN.md`) and from building it.

## Chat isn't the right interface for real work
- **A chat ends in output nobody reviews or acts on.** Work that matters builds on itself: someone looks at it, reacts, and the next round starts from there.
- **People already have a format for that: the meeting.** Someone shows the work, you react, you agree what's next, you book the next one. In the Loop puts Claude on that side of the table.
- **Voice first, because that's how meetings work.** You talk, point at things and decide. You don't type prompts.

## We don't read the code any more, so why work in a code editor?
- **The editor and the terminal are built for reading and changing code by hand.** With AI writing the code, they become a viewport onto work nobody needs to look at line by line.
- **What people actually need** is to see the result, react to it, decide, and trust what happened. That's a better interface for everyone, and especially for people who aren't engineers.
- **Trust comes from showing, not from source.** Every change shows up as a before and after, with "why did this change?" leading back to what you said. The trace keeps everything, for when someone does want to look.

## Give the AI time
- **The best work is not instant.** Long-running work (planning, building, checking its own screenshots) gets better results than an answer produced while someone waits.
- **Meetings make the waiting natural.** You meet, Claude works for hours or days, and you meet again. Nobody sits watching a spinner.
- **The model doing the thinking needn't be the model doing the talking.** A fast model runs the meeting so it can reply in conversation; a stronger model plans the meeting beforehand and does the building afterwards (ADR-016).
- **Start early when it's ready.** If the work finishes before the booked time, you can meet now.

## A harness, not a chatbot
- **The model gets better every few months; the harness is what makes it dependable.** Guardrails, traces, evals, a state machine for meetings, and records that only the person can confirm.
- **Rules that make up for today's model weaknesses are labelled as crutches,** so they can be removed when a new model doesn't need them.

## Beyond websites
- **Websites are the first project type because results are easy to see.** The same loop fits planning an event, starting a business, learning a hobby, or coaching towards a goal: meet, work in between, show the work, decide.
