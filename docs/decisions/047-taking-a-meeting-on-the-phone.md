# 047: Taking a meeting on the phone: the stage as a picture, speech made on the phone

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner wants the phone "capable of taking meetings" and "inspired by video conference apps". Phase 1 showed a drawn summary of the stage ("Full size on your Mac") and took typed lines only. Three things had to be decided: how the phone sees what's on stage (the Mac's live preview is a loopback server the phone can't reach), how you talk, and how Claude's voice reaches you when the meeting runs on the phone (the Mac's voice is off then, so no `spoken` events come).

## Options
**The stage**
- A. **A picture from the Mac** at phone width: rendered by the same screenshot machinery as before/after, sent as a JPEG by key (`GET /v2/stage`), with Claude's target box and an element map for taps. One small endpoint; works over Connect later as one more blob.
- B. **The live page in a WKWebView** from the Mac's preview, exposed on the LAN with the click-to-point client injected (fable-plan Phase 2). Live, scrollable, real fonts; but opens a builder-written site to the LAN, needs a second auth path, and can't work over the end-to-end encrypted relay.
- C. **Keep the drawn summary.** Free; not a meeting.

**Your voice**
- A. **On-device `SFSpeechRecognizer`**, sending finished text as `meeting:say`. Works on iOS 18; private (the audio never leaves the phone).
- B. `SpeechAnalyzer` (iOS 26 only). Better long-form, but the app targets iOS 18.
- C. Stream audio to the Mac's whisper.cpp (`meeting:audio`). One recognizer for both, but audio over the LAN, latency, and nothing over the relay.

**Claude's voice**
- A. **`AVSpeechSynthesizer` on the phone**, splitting each reply into sentences the way the Mac does, barge-in by talking.
- B. The Mac's Kokoro audio as PCM over the LAN (fable-plan Phase 6). Claude's real voice; but a new streaming endpoint, LAN only, and the Mac doing speech work for a meeting it isn't voicing.

## Choice
A, A, A.

## Why
- The picture is the honest minimum that looks like a screen share: the real page, crisp at 2x, Claude's mark drawn where the Mac would highlight, pinch to zoom, and a tap that the Mac turns into the same anchor a click on its stage makes. It caches by key, is made only while a phone is listening, and carries over to Connect unchanged. B stays possible later for the LAN.
- All the call's audio rules live in InLoopKit's `CallVoice`, a pure state machine (mute/unmute, push to talk, open mic utterances, permission explained first, sentence queue, barge-in, echo filtering, wrap-up), tested without hardware; the app only runs its effects.
- On-device recognition keeps the promise the explainer makes ("only the words go to your Mac").

## Costs and what isn't verified
- The synthesized voice isn't Claude's Kokoro voice. Revisit with B for Claude's voice once people take meetings from the phone often.
- Speech recognition, the audio route (AirPods, the loudspeaker) and echo cancellation need a real iPhone; the simulator runs the same logic with simulated input.
- The picture is a moment, not a live page: it's re-made when the stage changes or the page file does, not as the builder types.
