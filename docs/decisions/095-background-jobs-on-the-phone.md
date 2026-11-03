# 095: Background jobs on the phone: a resent event, an acknowledgement, and the state on reconnect

- **Status:** accepted
- **Date:** 2026-11-02
- **Works with:** ADR-040 (one protocol), ADR-070 (the phone says Claude's lines), ADR-082 (a steady phone meeting), ADR-086 (the phone's log), ADR-093, ADR-094

## Context
A phone meeting's host stays on the Mac and on Claude (Codex review, point 7). The chip has to reach the phone, but the phone's link can drop (Wi-Fi to Connect, the app backgrounded), and on a phone meeting it's the phone that says Claude's lines, so only the phone knows whether an answer was heard. Codex: "Phone jobs need reconnectable state and a delivery acknowledgement, not just a chip event."

## Options
1. **A: an additive `job` event with a revision, resent until acknowledged, a read for the whole state, and a `heard` acknowledgement.** PROTOCOL stays 2.
2. **B: put jobs in a snapshot.** Snapshots are per loop and coalesced for Today; a meeting chip that changes every few seconds doesn't fit.
3. **C: send the chip and trust it arrived.** What the review warned against.

## Choice
A:
- **`job` event** (`{ type: 'job', job: PhoneJob }`): id, question, state (working, ready, saying, said, failed, cancelled, filed; anything newer reads as working), `since` (the phone counts elapsed time itself), `topic`, `note`, and while `saying` the exact `line` the phone will say. Each change has a higher `rev`; a phone keeps the highest.
- **Resent until seen:** the hub sends an unacknowledged `job` event again every 4 s, at most 5 times; `meeting:job` with `{ id, action: 'seen', rev }` stops it. An older phone that never acknowledges just gets five copies it ignores.
- **`meeting:jobs`** answers every job of the meeting on now, for a phone that reconnects mid-meeting.
- **Delivery acknowledgement:** on a phone meeting the Mac sends the answer as a `host` line and waits for `meeting:job` `heard` once the phone has played that line to the end (15 s plus about half a second a word). A cut (`meeting:cut` with that line's text) settles it as cut part-way, and the answer stays ready (ADR-094). No acknowledgement in time counts as not heard; an answer started twice and never heard to the end is left in the chat (`how: chat`), so a phone too old to acknowledge never hears it a third time.
- **`meeting:job`** also carries the chip's Tell me and Cancel (a command: once per tap, however often it's retried), and **`meeting:floor`** lets the phone say the person is talking, so an answer waits for them.
- Hello lists `jobs` when the Mac has all this. The phone logs chip shown, Tell me, Cancel and heard under `meeting` (phone.log, ADR-086), without the question unless Detailed meeting logs is on.

## Consequences
- ADDITIVE only: a new event, three new methods, one capability. Old phones see nothing new.
- The phone's own UI test drives the chip from fixture events; the full round trip (Mac delivers, phone says it, acknowledges) needs a real phone meeting.
