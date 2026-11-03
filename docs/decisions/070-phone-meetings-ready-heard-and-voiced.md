# 070: Phone meetings: ready before they start, the Mac's voice, and one speaker at a time

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner took his first meeting on his iPhone 17 Pro (iOS 26), paired to his Mac (2026-11-01): "voice sounded robotic · needed permissions - should prompt earlier than meeting start · after permissions added then it crashed · UI polish needed … too close to top · more clear if muted & way to fix", then "also handle case where someone rejects. Then guide on how to add back", and after another meeting: "no clear indication when agent is processing … it shows I'm talking in animation when agent is talking … captions are a bit messy."

**The crash.** His crash log: `EXC_BREAKPOINT` in `_dispatch_assert_queue_fail` ← `swift_task_isCurrentExecutor` ← "closure #1 in closure #1 in CallAudio.askPermission()" ← the `SFSpeechRecognizerAuthorizationStatus` thunk, on `com.apple.root.default-qos`. `CallAudio` is `@MainActor`; under Swift 6 a plain closure written there is main-actor isolated, and Swift checks that when it runs. `SFSpeechRecognizer.requestAuthorization`'s block isn't marked Sendable in the iOS 26.4 SDK, so the compiler let the closure through and iOS called it on a background queue. A standalone repro (an ObjC function with the same block shape, compiled with `-swift-version 6`) traps with the same stack; the fixed shape doesn't. The mic's `installTap` block has the same shape and traps the same way on the audio thread (repro'd with an output-only `AVAudioEngine`), so once speech was allowed every meeting with the mic on would have crashed as the line opened. The simulator never ran either path: fixture runs use simulated audio.

## Options and choices

**The crash: how to keep it from coming back**
- A (chosen). Every callback iOS makes into the call is a `@Sendable` closure made outside any actor (`SystemCallback.value`, `CallPermissions`, `{ @Sendable … }` on the tap, recognition results and orientation), hopping to the main actor itself; plus `test/ios-callbacks.test.ts`, which fails on a plain closure passed to the APIs known to call back off the main thread, and an InLoopKit test that awaits a background-queue callback from the main actor.
- B. Swift 5 language mode for the app target. Hides the class of bug instead of fixing it.
- C. Fix the two call sites only. The next new callback would crash the same way.

**When to ask for the microphone and speech recognition**
- A (chosen). A pre-meeting check: `startMeeting` shows `PreJoinCheck` when something isn't allowed, so iOS's prompts come before the call, with "Join and type" beside them; You › Ready for meetings lists each permission with its state and fix; Today's tip slot offers it once, before the share-sheet card, and never again after a tap or ×.
- B. Ask at first launch or right after pairing. Asks before the person knows why.
- C. Keep asking on the first unmute in a call (as before). Prompts over a live meeting.

**After a "Don't Allow"** (InLoopKit's `CallReadiness`: never asked → our explainer and iOS's prompt; refused → the guide; restricted → "blocked by a restriction", no steps that wouldn't work)
- A (chosen). Trying to talk (Unmute, hold, the banner's Turn on) opens a guide: what's off and why Claude can't hear you, Open Settings (the app's own page), then a numbered step per switch that's off, drawn as the switch looks, and Type instead. Back from Settings with it on, the guide closes, you're unmuted and the call says "You're back on. Claude can hear you." The call also shows a standing banner while it's off. Before a meeting, a refusal shows the guide until "Join and type" is picked once; later meetings go straight in.
- B. A Settings link only. People don't know which switch.
- C. Show the guide automatically right after the refusal. Pushy, a second after they said no.

**Claude's voice on the phone**
- A (chosen). The Mac makes it. The hub starts making each sentence of a reply with Kokoro (ADR-018) the moment the host says it (`src/phone/voice.ts`), and `GET /v2/speech?text=` serves it as a 16-bit WAV; the Mac makes the first three sentences ahead (dropping what an interrupted reply made ahead and nobody asked for), and the phone fetches each sentence, and the next two ahead, and plays them. Same voice as the Mac, local, free. It falls back to the phone's own `AVSpeechSynthesizer` (the best English voice installed) for a whole reply when its first sentence isn't there in 3.5 s, for the rest of the meeting after three misses, away from home (Connect's relay carries 64 KB receipts on a poll, too small and too slow), with an older Mac (no `phone-voice` in its hello), or while the Mac's model isn't loaded or Claude's voice there is the system one. Voices never switch halfway through a reply. You › Ready for meetings suggests downloading an Enhanced voice when none is installed (Settings › Accessibility › Spoken Content › Voices › English).
- B. Push the audio down the event stream as it's made. One connection, but base64 in SSE, every phone gets every sentence, and the phone can't skip what it won't say.
- C. Only a better on-device voice (Enhanced or Premium). Still not Claude's voice, and most phones only have the compact one.

**Whose turn it is, and the captions**
- A (chosen). InLoopKit's `CallTurn` (listening, you, thinking, Claude, paused) from the meeting and the call: exactly one of you looks active. Your ring moves only on your turn; what the mic hears while Claude talks isn't shown as you unless it's real words, which cut Claude off. "Thinking" (a slow turning arc on Claude's tile and a "Claude · Thinking" caption line) runs from your line being sent (or typed) until Claude's first sound, including the time its voice takes to come from the Mac; the Mac's existing `presence` events cover a meeting it voices. Captions (`callCaptions`) are at most two lines, the older faded: Claude's a sentence at a time as each one sounds (`sentenceStarted`), yours as heard and then as the line that was sent, never twice. Captions, the status line and the bar keep fixed room, so nothing jumps.
- B. One caption line, as the Mac shows. Loses what you just said the moment Claude starts.
- C. A scrolling transcript under the stage. That's the chat.

**Muted, clearly**
- A (chosen). FaceTime's convention: muted is the bright button with the slash, a "You're muted · Tap to talk, or hold the mic" line sits above the bar (a tap unmutes), and off in Settings is amber ("Mic off") with its banner.
- B. Meet's red mic button. Two red buttons beside each other (Leave is red).
- C. Keep the badge on your chip only. What the owner missed.

## Measured
The Mac's voice over the bridge (`/v2/speech` on this Mac, an M-series Mac mini under a load average of 25–30 from other sessions): a first sentence the phone asks for 250 ms after the reply (one event batch) waited 1.2–1.9 s; asked for cold, 1.3–2.5 s. Each sentence is made faster than it plays (3.4 s of audio in about 2 s), so with the next two fetched ahead later sentences don't wait. ADR-025 measured 0.4–0.9 s a sentence on an idle M2, so an idle Mac should start in about a second. The phone logs each turn's wait from your line to Claude's first sound ("turn: … ms", subsystem `com.intheloop.ios`, category `audio`); the end of your line itself waits 1.1 s of silence (`endOfUtterance`) and the host model about 3 s (ADR-025).

## Protocol and data
**Additive.** `PROTOCOL` stays 2: a new capability `phone-voice` and a new GET `/v2/speech` on the Wi-Fi bridge; `MacTransport.speech` with a default that throws, so other transports are unchanged. No stored data changes on either side; the phone keeps two UserDefaults flags (the Today tip put away, "Join and type" chosen with the mic off).

## Costs and what isn't verified
- The Mac's voice reads the reply only once the host has written all of it (the phone gets whole replies); the Mac's own meetings start speaking while the host is still writing (ADR-025). Streaming the sentences to the phone as they're written is a follow-up.
- The Mac's voice plays through `AVAudioPlayer`, outside the line's voice-processing engine, as the synthesizer did, so echo cancellation sees it the same way; `CallVoice`'s echo filter still catches what leaks.
- Only a real iPhone can confirm the permission prompts and the trip to Settings and back, the Mac's voice over a real Wi-Fi, echo while Claude talks on the loudspeaker, and the turn timings.
