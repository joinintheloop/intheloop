# 079: Claude speaks plain sentences, and a cut-off line says so

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner's meetings on 2026-11-01 were taken on the iPhone (`learn-something` at 17:04, `using-bernina-artista-145` at 17:14, local time). He said: "app meeting still a bit stilted -- some text showed from Claude and Claude didn't always speak it; also 1 text was cutoff but said fully; and text came back with **". In the second meeting he asked "Why did you change your voice?", and Claude answered that it had been "writing for reading".

What the traces and logs showed:
- A phone meeting turns the Mac's voice off (the phone speaks, ADR-070), and `AppChannel` told the host with the person's first turn: "Claude's voice is off: they read your replies in a chat and type theirs. Write for reading". The host then wrote a bold, numbered list ("1. **Scrambled eggs.** Practices low heat…"), which the phone split into "1." and "**Scrambled eggs.** …", spoke, and captioned with the asterisks.
- The host narrated the screen after each Next ("The goals card is up", "The stage is on the look card now"). Each claim matched what `stage.show` had put up; it was the narration that read as stilted.
- Captions cut words two ways: the phone's caption row kept Claude's sentence to three lines and truncated the rest; the Mac's two-line caption box pushed the start of a long sentence out of view (checked with ui-shots on the old build).
- Words were shown as said that weren't: a reply the person cut into (talking over it, the orb, Next, Stop) stayed whole in the chat; text after a stop, in the same response, was shown and silently not said; and when a finished message didn't continue exactly from what had streamed, `unspoken` said none of the rest. The phone never told the Mac it had cut Claude off, so the host didn't know either.

## Options and choices
**Where markdown comes off.** (A) In the prompt only. (B) One function, `plainSpeech` (`src/core/meeting/plain-speech.ts`), applied in `AppChannel` to everything shown or said as Claude speaking (the `host` line, each `spoken` sentence, the voice, played lines, prepared beats), and in the phone voice's sentence key. (C) Strip on every screen. **B, with A as well:** the prompt makes it rare, the function makes it never reach a screen or the voice, and the phone gets plain text from the Mac without its own copy of the rules. List markers go at line starts, so a list becomes one sentence per item.

**The phone meeting's voice note.** `AppChannel` takes `voicedOnPhone`: with it, the Mac's voice being off doesn't count as reading, so the host is never told to write for reading. Take over clears it.

**A long caption.** (A) Let the box grow (moves the work, against the lane's fixed height, M7). (B) Smaller type for long lines (still clips past three lines on a narrow window). (C) Subtitles' way: a sentence over 100 characters shows in parts that each fit two lines, broken at a clause where one is near, timed by each part's share of the sentence over its audio length (`captionChunks`, `chunkTimes`). **C on the Mac.** On the phone the caption row has room to grow (the stage gives up height), so Claude's current sentence has no line limit there, with a little shrink allowed.

**Marking a cut.** (A) Drop the unsaid words from the chat. (B) Keep them, dimmed, after a marker: what was said, then "— you cut in", then the rest. **B:** the chat stays a record of what Claude meant, and it's clear what wasn't heard. New event `host-cut { text, said, unsaid }` (the latest `host` line with those words); `AppChannel` counts which of each line's sentences started (`voicing`) and sends one when Stop, Esc, the orb, barge-in, Next/Back/a jump or Put it back cuts it, and for text shown after a stop in the same response (said: nothing). The caption gets the same marker. The host hears where it was cut and what it didn't say (`cutOff.rest`).

**The phone.** `CallVoice` keeps the replies it's saying (`voicing`); a cut by the person (orb, Next, holding the mic, talking over it) emits `.cutOff`, which marks the chat line and calls the new `meeting:cut` with what was said. Turning the speaker off or AirPods coming out isn't a cut (the reply is read, not interrupted). PROTOCOL stays 2: `host-cut` is a new event an older phone decodes as "other", and `meeting:cut` is a new method an older Mac refuses, which the phone ignores.

**The tail that streamed oddly.** When `unspoken` can't continue exactly, the sentences after the ones already handed over are said by count (`afterHanded`): the same splitter on the same words, so nothing is said twice.

## Consequences
- Prompt change: `prompts/host.md` asks for plain sentences of about twenty words for captions, lists said as a sentence, and talking about the work rather than the screen. Eval case `host-speaks-plain-sentences`, and markdown and narration checks on `host-explains-the-loop` and `coach-does-not-do-the-work`.
- The shell's log now writes at the end of the file on every line (`Log.swift`): two copies of the app (a smoke run beside the owner's) had been overwriting each other's lines.
- Not done here: the phone hearing Claude's own words as the person ("The goals card is up" sent as a line) and the phone's stage not updating are another agent's.
