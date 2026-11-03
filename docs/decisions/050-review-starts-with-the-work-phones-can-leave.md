# 050: The app starts the review when the work goes up; a phone can unpair itself from the Mac

- **Status:** accepted
- **Date:** 2026-10-31

Two loose ends from the round-2 preview (#74), decided together.

## 1. Opening to review

### Context
After #73 (ADR-049), `present-deck-walkthrough` failed `ended_not_in opening` in 3 of 3 runs on `preview-v2`. The host walked every slide and never called `advance_phase`. The transcripts show two causes:

- **The move was a bookkeeping call the turn no longer had room for.** Before #73, after the orb said a segment's words, the tool result ended `Go on from there.`, and the host often followed with `advance_phase("review")`. Now it says the turn is the person's (`If it needs handing back, one short question that isn't in them, then stop: show nothing else until they answer.`). Haiku stops, as it should, and the phase stays where it was. Runs that passed on `meeting-clarity` only got out of the opening because the host chained `review → feedback → close` on "That's everything for today".
- **The last turn went somewhere else.** `<meeting-state>` now lists `planned decisions not asked yet (ask each before the recap)`. On "That's everything for today", the host answered that line with one spoken meta-question ("the three website calls are still open… make them now, or next week?") instead of the cards. Nothing was decided (decided 0 of 3), the judge marked the ask muddled, and the meeting ended where it was: in the opening.

### Options
1. **Prompt the host to call `advance_phase` after showing work.** The same kind of instruction the host was already dropping; it fights #73's "say nothing more".
2. **Let the tool result invite it again** ("advance_phase is fine"). It already says that when the words end in a question, and the runs above still didn't move.
3. **The app moves it.** The app owns the phases (`phase.ts`); putting a change, a page or a slide on stage after the opening *is* the review, and the app sees it happen.

### Choice
3. `startReview` (in `host-tools.ts`) moves `opening → review` when a `site` or `before_after` item goes up after the opening, from `show_segment`, `show_on_stage` or the person's Next, and only when the move would be allowed anyway (the opening was shown). It's traced as an accepted `phase.transition` with `forced: true`. Decisions, agendas, text and the explainer don't move it, and nothing else moves on its own. `host.md` says so in one clause. The planned-decisions line now names the tool and the shape: ask each with `ask_decision` and its `segment_id`, one card at a time, not "now or next week?".

`--repeat 3` on `present-deck-walkthrough`: 1/3 → 2/3 pass; `ended_not_in opening` 67% → 100%, overall ≥ 6 33% → 100%, clarity ≥ 7 33% → 67%; decided 3.3 → 10, overall 6.6 → 9.0, clarity 6.3 → 7.0 (means). The remaining failure is a judge clarity of 6 on ask wording.

## 2. Unpairing on the phone

### Context
The phone's Unpair wiped the phone and deleted its Connect identity, but the Mac never heard of it: Settings › Your phone still listed the phone, and its Connect membership stayed active.

### Options
1. **The Mac notices on its own** (a secret never used again, an identity that's gone). There's nothing reliable to see: Firebase account deletion isn't visible to the Mac's client, and a quiet phone is just a quiet phone.
2. **The phone says it's leaving, first.** A new allowlisted call, handled like the Mac's own Unpair.

### Choice
2. `phone:leave` (additive in protocol 2). The hub needs to know which phone sent it, so transports pass the caller they let in: the LAN bridge its pairing id, Connect the identity whose mailbox carried it (`hub.handle(env, caller)`). The hub answers first and forgets the phone just after (`PhoneHost.leave`, the same steps as Unpair: revoke in Connect, remove the secret, end its streams, emit `phone-status`). Answering first matters on the Wi-Fi: removing the last phone stops the bridge, which waits for open requests. A Connect receipt isn't written for a phone revoked meanwhile. It isn't in the command ledger: leaving twice is the same as once. The Mac removes the Wi-Fi pairing before it revokes in Connect, and the revoke is bounded: a Mac on its Wi-Fi without internet can leave a Firestore write pending, and that mustn't keep the phone listed.

On the phone, `InLoopKit.Unpairing` sends `phone:leave` before the wipe (the wipe deletes the secret and identity the call needs), gives the route in use 3 s, then looks for the Mac again (the Wi-Fi, then Connect) and sends once more, 12 s in all, then wipes whatever happened. Connect saying the phone is out isn't taken as the Mac forgetting it (Connect may only have been turned off, which keeps the Wi-Fi pairing), so the other route is tried. `phone:leave` is `durable` on Connect: with the Mac asleep it waits in the mailbox (30 days), and the Mac forgets the phone when it next opens and drains it. The Pair screen then says one of: the Mac forgot it; "Removed from this phone. Your Mac will drop it next time it's open."; or, when nothing could be sent (no Wi-Fi to the Mac and no Connect), to unpair it on the Mac too. A Wi-Fi-only phone unpaired away from the Mac's network can't reach it later, so that last case stays a manual step on the Mac.
