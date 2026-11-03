# 051: A meeting on the phone is a call: background audio and a Live Activity, not CallKit

- **Status:** accepted
- **Date:** 2026-10-31

## Context
A meeting taken on the iPhone (ADR-047) stopped when the screen locked. iOS suspends an app a few seconds after it leaves the foreground, which ended the Wi-Fi event stream (or Connect's polling), the recognizer and Claude's voice. The owner wants it to behave like a real call app: keep going locked or in the background, survive a phone call or Siri, follow AirPods in and out, choose the speaker or the earpiece, keep mute through all of it, and show the call outside the app the way FaceTime and Zoom do.

What iOS actually allows (Apple's docs on background audio, audio interruptions and Live Activities):
- With `UIBackgroundModes` `audio`, an app keeps running in the background **while its audio session is playing or recording**. When it stops doing either, iOS suspends it as usual. There's no "stay alive" mode for a network stream on its own, and App Review (guideline 2.5.4) rejects background modes used for anything but their purpose, such as silent audio played only to stay awake.
- The system interrupts the session for a phone call, Siri or an alarm, and says when the interruption ends and whether to resume (`shouldResume`). The end isn't always delivered.
- A Live Activity is started from the foreground, can be updated or ended by the app while it runs in the background, can last up to 8 hours, and its data is limited to 4 KB. Tapping it opens the app (`widgetURL`).
- Whether on-device `SFSpeechRecognizer` keeps transcribing in the background isn't documented. Developers report it works with an active recording session, and also report errors (1700) when a recording is *started* in the background.

## Options
**Keeping the app alive**
- A. **The call's line runs for the whole meeting.** Once the mic is allowed, the mic's `AVAudioEngine` (voice processing) runs from joining until leaving, muted or not. Muted, its buffers are dropped in the app and voice processing's own input mute is on. A running recording is exactly what the `audio` mode keeps alive, and it's what call apps do. Cost: the orange mic dot shows for the whole meeting, muted too, as in FaceTime.
- B. **Run the mic only while unmuted** (as before), and accept that a muted, locked phone is suspended between Claude's replies. The meeting would freeze exactly when you'd lock the phone to listen.
- C. **Play silence** to stay awake while muted. Rejected by App Review, and dishonest.

**The call itself**
- A. **CallKit** (`CXProvider` reporting an outgoing call). It gives the system call UI, the green status pill, higher audio priority, and a call that a phone call doesn't simply cut off. But CallKit is for calls between people. A meeting with Claude would show up in the Phone app's Recents (unless turned off), a phone call would show "hold and accept" for a meeting with an AI, CallKit is unavailable in China's App Store, and an app that uses CallKit for something that isn't a VoIP call between people invites an App Review rejection. It also needs a real device for almost every path.
- B. **Our own call on a voice-chat audio session**, with interruptions and route changes handled in a tested state machine, plus a Live Activity and Dynamic Island for the pill.
- C. **Nothing outside the app**: the in-app pill only. Simple, but a locked phone wouldn't show the call at all.

## Choice
A for keeping alive, B for the call.

- `UIBackgroundModes: [audio]`. The session is `playAndRecord` / `voiceChat` (echo cancellation), Bluetooth HFP and A2DP allowed, the loudspeaker by default (`defaultToSpeaker`), and no longer mixable (`duckOthers` dropped): a meeting stops the music, as a call does.
- InLoopKit's `CallVoice` gained the call's rules, pure and tested (`CallLineTests`): `lineOpen` (a meeting on the phone with the mic allowed, or you talking); `interruptionBegan` stops both voices and keeps the mic's mute; `interruptionEnded(shouldResume:)` brings them back, or leaves the call `waiting` for a Resume button when iOS doesn't say to; Claude's replies during a pause stay in the chat and aren't read out afterwards; `routeChanged(headset:)` follows AirPods in (the call moves to them) and out (back to the phone's own output, and what Claude was saying stops rather than carrying on out loud); `outputChosen` picks speaker, earpiece or headset, remembered between meetings; the recognizer starts afresh when the mic moves. Nothing in it ever unmutes you.
- `CallAudio` runs it: one engine for the call with a tap that feeds the current recognizer or drops the audio, the session's interruption, route-change and media-reset notifications, and the engine's configuration change (a new route rebuilds the line). A resume that iOS refuses (the other call is still on) becomes `waiting`.
- `AppModel` keeps the event stream and its retries going in the background during a call (`inCallOnPhone`), and logs how much the Mac sent while the app was away. When the meeting ends and Claude's goodbye is said, the line closes and the audio goes back to other apps.
- A widget extension (`InLoopWidgets`) draws a Live Activity for a meeting taken on the phone: the loop, who's talking (Claude, you, or nobody), elapsed time (a self-updating timer, so no updates are needed for it), mute, and a line (thinking, a question for you, paused, reconnecting, wrapping up). Its state is InLoopKit's `CallPill`, worked out from the meeting and `CallVoice` and tested. It starts on joining, is updated only when the pill changes, ends at once on Leave or when the meeting ends, and a launch ends any left from an earlier run. A tap opens `inloop://meeting`. A meeting followed from the Mac gets no Live Activity: the phone isn't the call then, and a suspended app couldn't keep it true.

## Why
- A is the only way that is both allowed and honest. The app stays alive because it is recording a call, which is what the mode is for.
- CallKit's benefits (priority, the system UI) matter most for calls between people. Its costs (Recents, hold-and-accept, China, review risk) land on a meeting with Claude. The Live Activity gives the visible call; the state machine gives the behaviour.
- Rules in InLoopKit can be tested without hardware. The app only wires notifications to events.

## Costs and what isn't verified
- The orange mic indicator stays on through a meeting on the phone, muted too. The explainer's promise still holds: muted audio is dropped on the phone and never reaches the recognizer.
- Without mic permission there's no line. A locked phone then stays alive only while Claude is speaking, and iOS may suspend it between replies. The stream reconnects when the app comes back.
- A phone call takes the audio: the meeting pauses rather than holding the call, and the Mac's meeting carries on (Claude may keep talking there into the transcript). With CallKit the system would arbitrate; here the person resumes.
- Only a real iPhone can show on-device recognition carrying on while locked, AirPods and the earpiece, a real incoming call and Siri, and the battery cost of an hour-long meeting with the line open. The simulator proves the background stream, the Live Activity and the rules.
- Revisit CallKit if people take long meetings on the phone often and interruptions turn out to be the main complaint, or when SpeechAnalyzer (iOS 26) replaces `SFSpeechRecognizer`.
