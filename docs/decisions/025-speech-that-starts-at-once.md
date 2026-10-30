# 025: Speech that starts at once

- **Status:** accepted
- **Date:** 2026-10-29

## Context
In the owner's meeting on 2026-10-30 (`test-site`, run `run_01m65gek9yzhrcr0qmhfw9ejnk`), Join → first sound was 9 s, and each later reply took about 4 s from the host's text to its first sound. The captions showed the whole reply while the voice was still on its first sentences, so they didn't match what was being said.

Measured with the shell log at millisecond resolution (`scripts/voice-timing.ts`, the `crumb` project, a prepared plan):
- Kokoro makes a sentence in 0.4–0.9 s on an M2 when idle. But it ran on the service's only thread, and a generation blocks that thread for its whole run (a 5 ms timer didn't fire once during an 850 ms generation). `KokoroTTS.speak` started making sentence N+1 and then sent sentence N's audio; the send waited for the generation, so every sentence's audio left one generation late, and there was a ~1 s gap between sentences.
- The opening waited for the host's first turn (session start, thinking, a `show_segment` call, the text: 4–5 s) before any speech was made.
- Before: Join → first audio 8.8 s; end of the person's speech → first audio 6.5 s.

## Options
1. **Keep Kokoro in the service, yield between sends.** Small, but a 170 KB audio line needs several turns of the event loop to flush, and the whole service (SDK messages, mic audio, `tts:done`) still froze for each generation.
2. **Kokoro in a worker thread.** Generation runs beside the service; audio goes out the moment it's made. Needs a second entry in the packaged build. The Electron build has no worker file and keeps the in-process path.
3. **The host says the opening, as now, but its speech is made ahead.** The words the host will say aren't known until it writes them, and the first turn alone is 4–5 s.
4. **The app says the prepared opening itself.** A model-written plan (ADR-016) already has the opening's exact words, so they can be synthesized on the pre-join screen and said on Join, with the host taking over from the person's reply. The host's first turn changes shape: no "open the meeting" message, and a note with the person's reply saying the opening was said.

## Choice
2 and 4, plus streaming: the host session uses `includePartialMessages` when the channel can speak ahead, and each finished sentence is spoken while the model is still writing. Speech is made per sentence as soon as it's queued, one generation at a time, and the window's caption shows the sentence whose sound just started.

## Why
- After (same project and recording): Join → first audio 0.23–0.29 s with the opening prepared on the pre-join screen (1.2 s on one run); 5.1 s without a prepared plan (the host's first turn). End of speech → first audio 4.8 s, of which ~1.1 s is transcription and ~3 s is the host model before its first word; text → sound is now ~0.7 s. The gap between sentences went from ~1 s to 10–30 ms. Captions changed within 15 ms of each sentence's sound.
- The prompts and model are unchanged. The note in the first user message is new text the host sees in live voice meetings only. Evals use the transcript channel, which never takes this path, so they don't cover it; live runs did. In three runs the host never repeated the opening. Twice it went straight to the decision card without saying anything first; the meeting without a prepared plan did the same once, so that's the host's existing habit with a decision segment, not this change, but it's worth watching.
- Revisit if the host starts repeating the opening, if Claude Code stops emitting stream events per text delta, or if the planner's opening words stop reading well when said without the host's adaptation.
