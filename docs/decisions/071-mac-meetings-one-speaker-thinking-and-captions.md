# 071: Mac meetings: one speaker at a time, a visible "thinking", and calm captions

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner, after a meeting on his iPhone (2026-11-01): "On mobile - it's a bit clunky. Probably desktop too. There is no clear indication when agent is processing and will be talking soon. Also it shows I'm talking in animation (like mic picks up voice) when agent is talking. And captions are a bit messy." ADR-070 does the phone; this is the Mac.

Measured before the change (`scripts/voice-timing.ts`, the crumb project, a 5.4 s spoken turn, a Mac mini at a load average near 100):
- End of your speech → anything on screen saying Claude has it: about 3.3 s. Nothing changed until the transcript came back from the service and the turn reached the service (presence `thinking` is sent in the same call as the `you` echo). Before that the room said "Listening".
- The service's presence turns `speaking` when the first sentence starts being *made*, not when it sounds; the shell's `play` follows the `spoken` caption by about 40 ms, so `spoken` is the real first sound.
- While Claude spoke, the shell sent the mic's raw level, so your tile and the mic button's ring moved with Claude's own voice coming back from the speakers.
- When a card came up, the service said `listening` as it was sent, while the words before it were still queued: the room showed Claude listening for the whole of "Got it: locals who want the hours. Next is the logo question."
- The caption was one line, cut with an ellipsis, so a long sentence never showed whole; it jumped from your words to Claude's with nothing kept.

## Options and choices

**Where "who has the floor" is worked out**
- A (chosen). In the window, from signals that already exist plus two from the shell: `presence`, `spoken` (first sound), `you`, and the shell's `utterance` (`sent` / `dropped` / `barge-in`) and the mic's `hearing`. One pure reducer, `src/app/shared/meeting-floor.ts`, tested on its own.
- B. Change the service's `presence` to mean what's heard (speaking only at the first sound). Simpler for every client, but `presence` is part of the phone protocol and the phone voices replies itself (ADR-070); its speaking starts at its own first sound, not the Mac's.
- C. Timers in the window (thinking for N seconds after you stop). Guesswork; the owner asked for real signals.

**Thinking, shown**
- A (chosen). From the end of your speech (or a typed send) until Claude's first sound, Claude's tile shows its thinking motion (the dot going round, faster than before, and a slow breath) and the orb its thinking lap; after 600 ms the caption lane says "Claude · Thinking…" in the line Claude's first words will take, so nothing moves when they arrive. Shorter pauses just flow. Reduce Motion holds the forms still; the words carry it.
- B. A spinner or progress bar. Not calm, and not what a person in a call looks like.
- C. Only the tile. In the default orb view there is no tile.

**The echo in your meter**
- A (chosen). Both ends: the shell reports level 0 while it plays Claude's voice unless a real interruption passed its echo threshold (ADR-014's), and the window shows no level while Claude thinks or speaks unless the shell hears you. A barge-in gives you the floor at once: your tile lights, Claude listens, and the shell says `barge-in` as it stops Claude.
- B. Only in the window. The shell would still send echo levels any other client could show.
- C. Duck the meter (show it at a third). Still moves with Claude's voice.

**Captions**
- A (chosen). Two lines in a box of fixed height: the newest at the bottom, the one before it faded and kept to one line; older words fade out of the top instead of being cut. Claude's sentences as they sound; your words live while you talk, settling in place into the line the service took (`captions.ts`: the same line, never a second copy). The speaker is named once per run.
- B. One line, as before, but wrapping. Loses what you just said the moment Claude starts.
- C. A scrolling transcript. That's the chat.

**Your words live**
- A (chosen). Recognize while you talk: the shell starts Apple's recognizer with partial results when it first hears you and feeds it each frame (`LiveRecognition`), so the words show as you say them and the final words are ready moments after you stop instead of the whole utterance being recognized only then. A blip cancels it; a failure falls back to recognizing the whole utterance as before; a recognizer slow to finish (4 s) leaves its last words.
- B. Keep recognizing after the fact. No live words, and the slowest part of the wait stays.
- C. Stream audio to whisper.cpp. No partials from it without a rewrite.

**The card that opened the floor too early**
- A (chosen). `AppChannel.ask` opens the floor only when nothing is queued to say; otherwise the speech queue opens it when it drains (it already chose `listening` when something is pending). A fix to when an existing event is sent, not a new one.
- B. Ignore `listening` in the window while a sentence plays. The window can't know when the last sentence ends.

**The stop button**
- A (chosen). Shown for the whole reply (thinking and speaking), so the pill under the stage keeps one shape from the end of your turn to the end of Claude's, instead of growing a button when the sound starts. Not while the meeting is getting ready.
- B. Always shown, disabled while listening. A dead control.

## Measured
`scripts/voice-timing.ts scratch/home/crumb scratch/fakemic.wav --fresh-plan`, one run before and three after, same machine (load average 40 to 100 from other sessions):

| | before | after (3 runs) |
| --- | --- | --- |
| Join → first sound | 0.62 s | 0.68, 0.49, 2.34 s |
| End of speech → Claude shown thinking | ~3.3 s (with the transcript) | 0.07, 0.04, 0.11 s |
| End of speech → "Thinking…" line | none | 0.66, 0.62, 0.71 s |
| End of speech → first sound | 9.92 s | 7.60, 7.39, 10.24 s |
| You start → orb listening | 81 ms | 110, 71, 188 ms |

End of speech → first sound is mostly the host model and varies by seconds between runs; nothing in this change is on that path except the window's own reducers. The 2.34 s join came with a load spike to 101. These runs transcribe with whisper.cpp (an app launched from a terminal can't ask for speech recognition), so they don't exercise live recognition. With the card fix, the room now says "Speaking" while the words before a card play and "Listening" the moment they end (17:38:20.079 last sound, 20.097 Listening).

## Protocol and data
- **Shell → window only (the service and the phone never see them), additive:** `{ type: 'utterance', state: 'sent' | 'dropped' | 'barge-in' }` and `{ type: 'you-partial', text }`.
- **Service, a timing fix:** `presence: listening` for a card now waits until the speech queued before it has played. No new fields. No stored data changes.

## Not verified
- Live recognition with Apple's recognizer, in a real meeting with a real mic: automated runs launch the app from a terminal and use whisper.cpp. The fallback paths are the old ones.
- Echo gating on speakers with a real room (automated runs feed a WAV).
- In one run a sentence before a card didn't play within 11 s (Kokoro under a load spike, it seems); with this change the room kept saying "Speaking" through that stall, where before it said "Listening" as the card came up. The card can be answered either way.
