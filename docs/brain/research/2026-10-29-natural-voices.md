# Natural-sounding voices

**Question:** the owner found the macOS system voices robotic. Is there an open source voice that runs on the Mac?

**Found:**
- **Kokoro** (82M parameters, Apache-2.0) runs locally, including through `kokoro-js` (ONNX) in Node. Its voices (Heart, Michael, Emma and others) are widely rated close to commercial text-to-speech.
- **Apple's Premium voices** (Ava, Zoe, Evan) are free but need a manual download in System Settings, and still sound flatter than Kokoro.

**Status:**
- A sample script exists, and the run is waiting for the owner to listen.
- Not yet measured: speed on the owner's Mac, first-word delay, and bundle size.

**If it's adopted:** synthesize in the service, play through the native audio engine (keeping echo gating), and offer Heart, Michael and Emma in onboarding (the "Voice" artboard in the design canvas).
