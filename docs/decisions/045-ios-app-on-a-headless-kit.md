# 045: The iOS app on a headless kit, with a pure reducer and a fixture Mac

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The proof of concept kept everything in one SwiftUI `AppModel`: `[String: Any]` JSON, the Mac link, a `UserDefaults` cache, and the meeting state, all mutated by hand as events arrived. Protocol v2 (ADR-040) adds envelopes, snapshots, a command ledger and event batches with `seq`/`boot`; Connect (ADR-041) will add a second transport carrying the same envelopes. The plan asks for Swift tests over `ios/Fixtures`, an outbox that never loses or doubles a note, and screenshots of every state without a Mac.

## Options
1. **Grow the SwiftUI model.** Least code today. Untestable without a simulator, and Connect would have to be threaded through view code.
2. **A Swift package with the logic, the app as views over it.** `InLoopKit` (no SwiftUI): Codable protocol, `MacTransport` (LAN, fixtures; cloud later), a pure `reduce(state, action) -> [Effect]`, cache, outbox, pairing. The app's `AppModel` only runs effects. More files, one more target.
3. **A full architecture framework (TCA or similar).** Proven patterns, but a dependency and a learning curve for a small app, and the repo has no other Swift dependencies.

## Choice
Option 2.

## Why
- The reducer is pure, so a live meeting is a unit test: decode `events.json`, reduce, assert the caption, transcript and open decision. `swift test` runs the whole kit on the Mac in about a second.
- Unknown event types and body kinds decode to `.other`, so the Mac can add events within protocol 2 without breaking the phone (the TypeScript side's rule, mirrored).
- The outbox lives beside the transports, so the rules are in one place and tested: only `work:note` and `questions:answer` queue; each retry sends the same envelope id; delivery is strictly in order; live meeting calls (start, say, answer, next, leave) get one quick retry on the same connection and are otherwise reported as not delivered, never replayed after a gap.
- `FixtureTransport` behaves like the Mac where the phone cares (an id applied once, feedback appearing in Today's inbox, a meeting that pauses at a decision), so `scripts/ios-shots.sh` and the demo video need no Mac and no network, and the app runs at the fixtures' moment so "tomorrow" in a shot is always tomorrow.
- Connect's `CloudTransport` and `Crypto` slot into `Sources/InLoopKit/Cloud` and `Crypto` without touching the views.

Revisit if the app grows past a handful of screens with shared navigation state, where a framework's structure would pay for itself.

## Addendum (2026-10-31): Today, design-forward

The owner used the app on his iPhone: "the today screen is a bit lame", Save didn't say it was for a moodboard, and the demo's banner covered Today's header. Today is now the Mac's Home (V4) on a phone, built only from what Today's snapshot and this iPhone's saves already hold.

- **A hero on the field.** What's live, else the soonest loop with a meeting, else the loop with the most going on, on Claude's deep sage with the Open O big and cropped in the top right. Its dot is amber when it's your moment (a meeting on, Claude ready) and pale while Claude works, when the loop turns (once every 40 s). Chips for the state, when, and the role, wrapping onto a second line as needed. The dot is the only amber on the field (the Ready chip is soft with an amber dot), after an independent design critique. Options: B, a paper card with a sage edge (the old Next meeting card, restyled); C, a full-bleed sage header behind the date and title. Not B: the owner's bar is design-forward, and the Mac's hero is the field. Not C: a field that tall pushes For you below the fold on an SE, and the header would compete with the hero.
- **Loops as cards**, not rows: a letter tile with the status dot, the title in Fraunces, the status, what Claude is doing now, a progress bar while building, and a footer with the next meeting, open questions and the role chip. The role is the loop's `modeChip`, which the Mac has sent all along (its summary passes through); the phone now decodes `role` and `modeChip` (optional, so older Macs still decode). B: a carousel of cards (Fitness). Not B: loops are read in order, and a carousel hides all but one and a half.
- **Save says "Save to moodboard"**, with a pin, beside "Today" (under it on an SE or with big text), and the sheet is titled the same; the share sheet keeps "In the Loop". The Moodboard section says once what a moodboard is for ("Pictures, links and notes Claude looks at before it makes anything") and shows this iPhone's last saves pinned up, tilted a little, with the board each went to. The outbox drops a picture once the Mac has it, so `SavePreviews` keeps a 360 px copy in Caches (in memory in the demo), pruned with the outbox's week. B: "Pin" as the verb. C: the Save button only in the Moodboard section. Not B: "pin" is less plain than "save". Not C: below the fold, and saving is the phone's most frequent action.
- **The demo's banner is in the layout**, a bar above the app, not a `safeAreaInset` round it, so the screens start below it on every device and text size.
- **Room for the next phase.** Sections are `TodaySection`s with a header accessory: "New loop" goes in Your loops' (and in the hero when there are no loops), "Moodboards" in the Moodboard section's, where the tiles then open the board. Nothing is put there until it works.
