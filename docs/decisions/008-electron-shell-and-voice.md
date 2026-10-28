# 008: The Electron app is a new Channel over the same core; always-listening by default

- **Status:** accepted
- **Date:** 2026-10-28

## Context
M3 adds the app: a stage with the live site, voice, and a visible meeting. The spec planned push-to-talk only, and listed always-listening mode as out of scope for v1. Jack changed that: "make it an option to always listen like a normal meeting too. Have that default with ability to change."

## Options
1. **Rebuild meeting logic for the UI.** It would drift from the CLI and evals immediately.
2. **The app as another `Channel`:** the Electron main process runs `runMeeting` and `runBuilder` from `src/core` unchanged, and the window is just I/O.
3. **A server and web UI.** It could run in a browser, but adds a network surface and still needs a native shell for the mic and `say`.

## Choice
Option 2. `AppChannel` implements the `Channel` port over IPC:
- turns come from typing or voice;
- `choose`/`confirm` render as cards you can click or answer aloud (matched by the same agreement guard the transcripts use);
- `say` shows the text and speaks it sentence by sentence;
- `show` drives the stage.

The main process also owns the `LivePreview`: the contained site server, plus live reload and a click-to-point client.

**Voice:**
- **Speech-to-text:** whisper.cpp (`whisper-cli`, base.en). It's warmed up at launch (~10s once), then about 0.4s per utterance.
- **Text-to-speech:** macOS `say`. Both sit behind small interfaces, so Kokoro can drop in later.
- **Listening defaults to always-on,** with a simple energy-based voice-activity detector; push-to-talk (hold space) is a setting. The mic pauses while the host is thinking or speaking (half duplex), and Esc interrupts speech.

## Why
- One meeting implementation means everything evals prove about meetings holds for the app.
- Local speech-to-text keeps audio on the Mac and costs nothing per use.
- Always-on matches how meetings actually work. Half duplex is the simplest reliable way to stop the host from hearing itself; barge-in by voice is a later improvement.

**Testing limit:** macOS microphone permission can't be granted in an automated run, so `scripts/app-smoke.ts` feeds a WAV through the same capture pipeline (voice detection, encoding, IPC, whisper.cpp, turn) in place of the OS microphone (`INLOOP_FAKE_MIC`). The real-microphone path still needs a hands-on check.
