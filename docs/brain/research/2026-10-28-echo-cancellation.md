# Talking over Claude without echo cancellation

**Question:** Apple's voice processing fails on some device pairs, for example a Logitech C920 mic (16 kHz) with Mac mini speakers (48 kHz), CoreAudio -10875. How do people interrupt Claude then?

**Measured** with the owner's hardware: a 12-second sentence, nobody talking, through the app's pipeline (`INLOOP_AEC_TEST=1`):
- **The echo is quiet:** mic 0.017 RMS against 0.145 played, about 19 dB down.
- **SpeexDSP's canceller removed only 0.8–1.3 dB.** Correlation was flat (~0.18) at every lag from −1 to +5 s, so a linear canceller has no echo path to lock onto.
- **Gating on loudness** (3.5× the learned echo level, held about 320 ms) gave no false interruptions.

**Decided:** echo-gated interruption by default, with Speex behind `INLOOP_AEC=speex`, and Apple's voice processing wherever it runs (ADR-014). Revisit with WebRTC AEC3 if people interrupt by accident or have to raise their voice.
