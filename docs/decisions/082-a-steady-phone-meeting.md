# 082: A steady meeting on the phone: one voice, no echo, a caption that holds still, and setup asked once

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner took a kickoff meeting on his iPhone (Nov 1, about 17:15) and reported:
- "When it's transcribing my text, the U is kind of going up and down … I want it to just stay solid, add the next word, be really clean and simple."
- "Claude's voice changed to the robot voice randomly in the middle … just keep a consistent voice." Then he asked Claude "Why did you change your voice?", and the host answered that his voice was off.
- The role card ("How do you want me involved?") came up although he had picked "A coworker" when making the loop on the phone.
- Claude said "The goals card is up"; the phone heard that from its own loudspeaker and sent it as his line, and Claude answered it.
- The agenda moved to "What you like the look of" and "The details", and the phone's stage kept showing the same "Loop charter" note.
- The "This meeting" list showed the sections but a tap did nothing ("I'm not able to adjust"), and sections already covered had empty circles.

What the run trace (`runs/run_…jsonl`) and the code showed:
- **Caption:** each partial result changed the caption's identity (`ForEach(id: \.element)` over a value that includes the words), so every new word removed the row and inserted a new one with a move-from-the-bottom transition, the "You" label included, and the height animated on every word.
- **Voice:** the phone read a whole reply in its own voice whenever the Mac's first sentence took more than 3.5 s, and went back to the Mac's for the next reply: a long first sentence was enough to switch voices mid-meeting. And the Mac told the host, in every meeting on the phone, "Claude's voice is off: they read your replies", because the Mac's own voice is off then; so the host wrote longer paragraphs (slower to make) and told the owner his voice was off (fixed in ADR-079: a meeting the phone voices is never "reading").
- **Setup asked again:** the kickoff script always had the role card (and, for a general loop, the step card), whatever the phone had saved with `charter:set`.
- **Echo:** Claude's sentence played through an `AVAudioPlayer` outside the call's voice-processing engine, so Apple's echo canceller never had it as a reference. The text guard (`isEcho`) had it, but forgot it 1.5 s after Claude went quiet, and Next cuts Claude off: the recognizer's final for the echo arrived after the guard had forgotten.
- **Stage:** the host's claims were true on the Mac (the app put each charter section up); the phone draws the charter as a text board (ADR-055), and that board ignored the card's focus, so every section looked the same.
- **Agenda:** the sheet had no action, and the phone had no way to ask for a jump.

## Options and choices

**Claude's voice when the Mac's is late**
- A (chosen). One voice per meeting. The Mac's voice gets a generous wait (8 s for a reply's first sentence, 12 s for later ones, in which the phone shows "Thinking") and one more try; only if it still doesn't come does the phone switch to its own voice, once, for the rest of the meeting, with a quiet line in the chat ("Claude's voice is this iPhone's for the rest of the meeting"). A meeting that starts without the Mac's voice (away from home, the Voice lab's "always this iPhone's voice") uses the phone's from the first word. The rule is InLoopKit's `MeetingVoice`.
- B. The old rule: per reply, back to the Mac's voice on the next one. Faster to first sound on a slow sentence, but it's what made the voice "change randomly".
- C. Never fall back: show the words and say nothing until the Mac's voice comes. Consistent, but a meeting away from the Wi-Fi would be silent.

**Echo**
- A (chosen). Both: the Mac's voice plays on the call's line (a player node on the same voice-processing `AVAudioEngine` the mic runs on, as the call sounds do since ADR-075), so the echo canceller subtracts it; and the text guard remembers what Claude said until the utterance the mic was hearing while Claude spoke has finished, matching words loosely (one letter off still matches). The iPhone's own voice (`AVSpeechSynthesizer`) still plays outside the engine; the guard is what catches it.
- B. Gate the mic while Claude speaks. Simple, but kills barge-in, which the owner asked for.

**Setup choices**
- A (chosen). A role the person picked (the phone's New loop flow, the charter sheet, past work) skips the role card, and a stored step size skips the step card; the host is told what they chose and not to ask again (`setupChoices` in prepare.ts). A template's or starting point's suggestion is still a suggestion: its card is asked.

**The charter on the phone**
- A (chosen). The text board follows the card's focus: titled by the section ("Loop charter · What you like the look of"), led by that part (or "not yet"), then how Claude works and the rest that's filled in.
- B. Render the Mac's charter card as a picture. Heavier, and the board is already drawn in the phone's type.

**The agenda on the phone**
- A (chosen). A tap on a section sends `meeting:go` `{ how: 'jump', to }` (added to the allowlist; hello capability `jump`), the same move the Mac's agenda makes; sections the meeting has been to have a check (`LiveMeeting.seen`, from `stage` and `segment` events, like the Mac's `seen`). Additive: PROTOCOL stays 2, an older Mac doesn't list `jump` and the rows stay read-only there.

**The caption**
- A (chosen). Each caption has a stable id (`CallCaption.id`): your words as heard and the line they're sent as are one row that grows a word at a time. No transition or animation per word, only when a line comes or goes; a fixed-height strip; the line keeps its newest end; and a partial that briefly drops its last word doesn't shrink the line (`steadyHeard`).
