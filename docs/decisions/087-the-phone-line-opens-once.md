# 087: The phone's audio line opens once, and a relaunch comes back paused

- **Status:** accepted
- **Date:** 2026-11-02
- **Amends:** ADR-051 (the call's line), ADR-082 (Claude's voice on the line), ADR-083 (pause)

## Context
Minutes after the phone log (ADR-086) was installed on the owner's iPhone 17 Pro (iOS 26), it showed phone meetings unusable: "audio line open" / "audio line closed" every 0.4–0.6 s for the whole meeting (31 flaps in 25 s in a fresh meeting, more after a relaunch), with "audio line: no input" between some of them. Claude's sentences played, but the mic never stayed up long enough to hear him. His meetings earlier the same day, on a build without ADR-082's voice player, didn't do it.

The mechanism, from `CallAudio`: every fresh line (a new `AVAudioEngine` with voice processing turned on) got an `AVAudioEngineConfigurationChange` about 150 ms after it started. The handler (`lineChanged`) closed the line, threw the engine away and built a new one at once. The new engine's start changed the configuration again, so it repeated without end. When the rebuild came too soon the input had no format yet ("no input") and the line stayed down until the next event (any `send`, or the recognizer restarting) reopened it with no wait. Nothing bounded it, and "audio line closed" never said why.

Separately, the app was relaunched mid-meeting (an update installed over it): `syncAudio` saw a meeting started from the phone and sent `meetingOnPhone(true)` before the app was in front, so the line tried to start at launch (`'what'`, AVAudioSession's unspecified error), with nobody having joined.

What triggers the change on each start isn't known for sure without the device: the only change to the engine's graph that day was ADR-082's second player node (Claude's voice, 24 kHz, into the main mixer); picture in picture (ADR-081) arrived the same day.

## Options
**The configuration change**
- A. **Leave a running engine alone; restart a stopped one as it is; bound every try** (InLoopKit `LineKeeper`: waits of 0, 0.5, 1, 2, 4 s, a fresh set after 10 s up; then give up and say so). A restart doesn't set up voice processing again, so it doesn't feed the loop; if something else does, the line still stops after five tries instead of flapping all meeting.
- B. Ignore configuration changes. A real route change (AirPods) would leave a dead engine.
- C. Keep rebuilding, with a debounce. Slows the flapping without ending it.

**ADR-082's voice player on the line**
- A. **Off for now** (`CallAudio.voiceOnLine = false`): the Mac's voice plays on the session again (`AVAudioPlayer`), and `CallVoice`'s text echo guard catches Claude's words coming back. It's the suspect, and the owner needs meetings working tonight.
- B. Keep it on and rely on A above. If it's the cause, every meeting would give up the mic after five tries.

**A meeting found after a relaunch**
- A. **Paused, as if you'd left** (`VoiceEvent.rejoinedAfterRelaunch`, `Pause.away`, `meeting:away [true]` to the Mac): "Paused when you left", Resume and End, and the ten-minute limit. Nothing starts the mic or audio without the person there.
- B. Resume the call at once. That's what happened, and it started the mic from the background.

## Choice
A, A, A. When the line gives up, `VoiceEvent.lineFailed` mutes the mic, keeps the line closed (`CallVoice.lineDown`) and puts "Your mic isn't working on this phone right now. Type to Claude, or tap the mic to try again." in the call's problem line; typing carries on; a mic tap, Resume or a new meeting tries again. Each close now logs its reason ("audio line closed: paused (away)", "…: iOS took the audio", "audio line: no input; trying again in 0.5 seconds (try 2 of 5)"), and each configuration change logs whether the engine was still running.

## Consequences
- The owner's next phone meeting log says which it was: "configuration changed (running: true)" then "left as it is" means the line is fine; "restarted after a configuration change" more than once a meeting means the trigger is still there.
- Without the voice player, voice processing doesn't subtract Claude's Mac voice from the mic; the text echo guard (ADR-082) is the only defence until the player is back. Turn `voiceOnLine` on again only after a real-iPhone meeting keeps one line open with it.
- `LineKeeperTests` drives an engine that changes its configuration after every start and fails if it's started more than six times.
