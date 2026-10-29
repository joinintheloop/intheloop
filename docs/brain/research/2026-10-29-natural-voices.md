# Natural-sounding voices

**Question:** the owner found the macOS system voices robotic. Is there an open source voice that runs on the Mac?

**Found:**
- **Kokoro** (82M parameters, Apache-2.0) runs locally, including through `kokoro-js` (ONNX) in Node. Its voices (Heart, Michael, Emma and others) are widely rated close to commercial text-to-speech.
- **Apple's Premium voices** (Ava, Zoe, Evan) are free but need a manual download in System Settings, and still sound flatter than Kokoro.

**Status (later on 2026-10-29):**
- The owner listened and picked Kokoro's **Heart**.
- Speed: a whole 8-second reply took ~4.7 s on the compressed (q8) model, too slow to wait for. Sentence by sentence on fp16, a first sentence takes ~0.9 s, which is good enough.
- Licence catch: `phonemizer` bundles eSpeak NG (GPL-3.0 upstream).
- Built in: ADR-018.

**If it's adopted:** synthesize in the service, play through the native audio engine (keeping echo gating), and offer Heart, Michael and Emma in onboarding (the "Voice" artboard in the design canvas).
