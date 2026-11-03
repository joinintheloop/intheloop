# 072: Straight into the first meeting from the iPhone, and a new loop that shows at once

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner, on his own iPhone (Nov 1): "I just tried to start a loop on mobile - then said 'not on this Mac'. After a bit it appeared in loops list." And: "When starting from onboarding loop flow on mobile - can I go straight into an interview? Let start while Claude is running in background and working on next steps."

- **Why the loop was missing.** New loop asked `projects:create`, got the loop back, refreshed Today and pushed the loop's page, which said "Not on this Mac" whenever the loop wasn't in the phone's state. Through Connect a refresh reads Today's sealed document, which the Mac writes at most once a minute (ADR-041), and a loop's own document only after Today lists it. So for up to a minute the phone had nothing to show, though the Mac had answered with the loop.
- **What the Mac does after New project.** The window goes straight to the first meeting's pre-join. The kickoff's plan is built in code (`prepareMeeting` → `onboardingScript`), so there's nothing to wait for. Building can't start before it: the plan, the standard and the step size come out of the kickoff, and when it ends `buildInBackground` builds and plans the next meeting.

## Options and choices
**Showing a loop just made.** (A) Keep the Mac's answer (`AppState.made`) and show the loop from it until Today lists it, asking `phone:loop` for its detail meanwhile (a live read answers what the Mac has now); "Not on this Mac" only once the Mac has answered since the page opened without it, and for a loop just made only after two minutes of that. (B) Have the Mac write Today's document at once after a phone's create, past the minute (fixes Today everywhere, but more Firestore writes and a change on both sides). (C) Wait on the Making it screen until Today lists it (up to a minute of a spinner). **A**; B is still worth doing if other phone writes show the same lag.

**After Create.** (A) A page on New loop's field: the loop is made, **Start the first meeting** (primary) or **Later**, saying what the meeting does and that Claude starts on the first piece when you hang up. When the phone can't take the meeting now (the Mac isn't answering or is too old for phone meetings, another meeting is on, or a phone call), it says why and offers the loop's page. (B) Start the meeting without asking, as the Mac does (a call on a phone starts the mic; a surprise in a café). (C) The loop's page only, with its Start button (what the owner found too slow).

**Claude working in the background.** (A) No new pipeline: the kickoff is ready at once, and the first build starts on the Mac the moment the call ends (existing). The page says both. (B) Turn on the meeting's live edits (`meeting.liveEdits`, opt-in) for kickoffs, so the builder drafts once goals and done-when are saved (something to see by the end, but builds while the plan is still being agreed, and plan usage mid-call). (C) On Later, have the Mac draft a provisional plan from the description without a meeting (a second way to set a loop up, against ADR-034 and ADR-055's "the first meeting sets it up"). **A.** Revisit B if kickoffs end with people asking "and now what?".

The phone has no onboarding of its own: with no loops, Today's hero opens the same New loop, so the first loop gets the same offer.

## Also
The loop page's top once the header scrolls away is one paper surface with the loop's name and the segments pinned straight under it, drawn by the page: iOS 26's bars don't fill with a colour, and their soft edge left a blurred strip of content between the back button and the segments.

**Protocol:** no change. **Data model:** none on the Mac; `AppState.made` is the phone's memory only.
