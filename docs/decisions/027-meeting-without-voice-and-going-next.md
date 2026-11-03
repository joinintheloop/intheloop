# 027: A meeting without voice, and going next by click

- **Status:** accepted
- **Date:** 2026-10-30

## Context
Meetings assumed you talk. Someone with no mic, in a quiet office, or who wants sound off had a
Transcript panel and a type box as a fallback, and the native shell started the mic at every join
anyway (#25). Nothing let you move the meeting on except speaking or the host deciding: no next, no
back, and Esc as the only way to stop the host, discoverable from one line of tile text (#36). The
owner: "there should be a clear way to go next... So agent can be cut off. And interaction that
isn't just voice."

## Options
**How you choose to join without voice**
1. A three-way "Talk / Listen / Text only" choice on pre-join. It's explicit, but it duplicates
   the mic button on the preview tile and adds a control the meeting doesn't have.
2. **The two buttons the meeting already has**, on the pre-join tile too: mic (off means it isn't
   used, so you type) and Claude's voice (off means it writes). One line under the tile names the
   resulting mode.

**What next does**
1. Send a turn ("go to X") and let the host move the stage when it gets to it. Simple, but the
   stage waits seconds for the model, and a reply in flight can pull the stage back.
2. **The app moves the stage from the plan at once, cuts speech, and tells the host.** The section
   goes up the moment you click. Queued sentences drop (`speechGen`). Text and stage changes from the
   cut-off reply are dropped until your move reaches the host, and the host gets a code-written note
   saying what was skipped and what it was saying.

## Choice
2 and 2.
- `voice.talk` (config, default true) is remembered beside `voice.speak`. `talk: false` joins
  without starting the mic in either shell (`meeting:start`'s third argument in the native app).
  The mic button starts it mid-meeting (`voice:start`).
- `meeting:go` (`GoRequest`: next, back, jump, slide) goes to `AppChannel.go`. The native shell
  stops its own audio before forwarding, so the cut doesn't wait for the service round trip.
- Moves made while the host is busy collapse into one turn. A decision card open at the time
  resolves as skipped, not answered. Decisions moved past stay listed (`open`), and the host is told
  to bring them back before next steps. Phase exit rules are unchanged, so a skip can't end a meeting.
- Stop with the voice on silences the rest of the reply but still shows it (the earlier rule: a
  question cut off mid-speech must still be answerable). With the voice off, Stop also drops the
  rest of the reply. Either way the host hears it was cut off.
- Every move is traced as `meeting.skip`.

## Why
- The person sees the move at once, which is what a click promises. The model can't undo it.
- The notes are written by code (`src/core/meeting/navigate.ts`), so a skip is a signal the host acts
  on rather than something it has to infer from "let's go to X".
- Pre-join mirrors the meeting, so there's one way to set how you take part, not two.
- Revisit if the host often ignores the note and re-presents the skipped section, or if people
  expect the deck's own keys (with the page focused) to count as moves. Today those flip slides
  silently.
