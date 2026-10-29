# 014: Interrupting the host when echo cancellation isn't available

- **Status:** accepted
- **Date:** 2026-10-28

## Context
Talking over the host needs the mic to keep listening while the host speaks, without treating the host's own voice (coming back through the speakers) as the person interrupting. Apple's voice processing does this, but it won't start on every pair of devices: on the owner's Mac mini, with a Logitech C920 webcam mic (16 kHz) and the built-in speakers (48 kHz), it fails with CoreAudio -10875 (ADR-013). The plan was to bundle a software echo canceller for those setups.

## Options
1. **WebRTC's echo canceller (AEC3).** The one Chrome uses, and the best. It's a large C++ codebase (with Abseil) to build for both architectures and ship.
2. **SpeexDSP's echo canceller,** vendored as about six C files (BSD). Small, and compiles straight into the Swift package for both architectures.
3. **Echo-gated interruption, no cancellation.** Keep listening while the host speaks, learn how loud its echo is at the mic, and count a voice as an interruption only when it's clearly louder than that echo for about a third of a second.

## What was measured
On the owner's hardware, playing a 12-second host sentence with nobody talking, recorded through the app's own pipeline (`INLOOP_AEC_TEST=1`):
- **The echo is quiet:** mic level 0.017 RMS against a played level of 0.145, about 19 dB down. Not one 64 ms chunk was loud enough to sound like speech.
- **SpeexDSP removed only 0.8 to 1.3 dB.** Correlating the mic with the reference showed no clear echo delay: correlation is flat around 0.18 at every lag from −1 s to +5 s. Without a consistent echo path to lock onto, a linear canceller can't converge.
- **Echo-gated interruption:** no false interruptions across the same sentence.

## Choice
Option 3 by default, with option 2 kept behind `INLOOP_AEC=speex` for further experiments. Apple's voice processing is still used whenever the devices allow it.
- **Interruption threshold:** louder than 3.5 times the learned echo level (and at least 0.035 RMS), held for 5 frames (about 320 ms).
- **The pre-join and room** say "To interrupt Claude, just speak up. Headphones make it easier."

## Why
- **It works where the problem actually is.** On setups like this one the echo is quiet and smeared, and a voice near the mic is far louder. Gating on level solves the real problem without adding a DSP dependency.
- **It costs nothing elsewhere.** Where Apple's voice processing runs (MacBooks, AirPods, headsets), real cancellation is used and you can talk over the host at normal volume.
- **Limits:** you have to speak up a little; a speaker much louder than your voice, or sitting closer to the mic than you, will defeat it; and the first ~300 ms of an interruption carries some of the host's voice into the transcription.
- Revisit with WebRTC AEC3 if people interrupt too often by accident, or find they have to raise their voice. The measurement mode and the Speex experiment make that comparison cheap.
