# 075: Call sounds, played where the echo canceller hears them

- **Status:** accepted
- **Date:** 2026-11-01

## Context
Sounds were held back (ADR-029, "sound … risks the voice pipeline: web audio isn't in the echo canceller's reference"): a chime played by the page reaches the mic like a person, and on the Mac's always-open floor (ADR-071) a quarter of a second of loud audio can start a turn, or answer a card, whose short-answer limit is 190 ms. The owner (2026-11-01): "some basic sounds sound good; like what modern videoconferencing would do".

## Options and choices

**Which moments sound**
- A (chosen). Four: you join (and Claude is there), you leave or the meeting ends, a decision or confirmation card lands, and it's decided or confirmed. These are the moments Meet, FaceTime and Zoom mark: someone arrives, someone goes, something needs you, something happened. A skipped card goes quietly; a rating card isn't a decision.
- B. Also a cue when Claude starts thinking. Not built: it would ring on every turn (twenty to forty a meeting), the room already shows thinking (ADR-071), and a sound at the end of every sentence you say is the opposite of calm (ui-principles rule 8).
- C. Join and leave only. The decision is the meeting's point; marking it is what makes the sounds worth having.

**What they sound like**
- A (chosen). Made from sine waves when played (`CallSound.swift`): a soft struck bar (fundamental, a quiet octave that fades sooner, a faint partial near 2.76 × that makes it wood or glass rather than a beep), a 6 ms attack, an exponential fade. Join: D5 then A5 (a fifth up). Leave: the same, falling. Card: one F♯5. Decided: F♯5 then B♭5, quick. 0.4 to 0.7 s, peak about -17 dBFS, well under Claude's voice. No files, nothing licensed, nothing to download: the whole set is about 100 lines.
- B. Recorded or library sounds. Larger, licensing to track, and harder to keep identical on two platforms.
- C. Apple's system sounds. Not in the echo canceller's path on the Mac (they play outside our engine), and they're the sounds of other apps.

**Where they play, and why they can't interrupt**
- A (chosen). Through the meeting's own audio. On the Mac, a second `AVAudioPlayerNode` on the same `AVAudioEngine` as Claude's voice, so Apple's voice processing (or the Speex canceller's reference tap) subtracts it like Claude's voice. And a guard in the speech detector: while a sound is loud (until it has faded 20 dB below its loudest frame, plus two frames for the speakers' latency: 450 to 640 ms), nothing new counts as the person starting to talk; the frames still fill the preroll, so someone who starts talking over a sound loses little once it fades, and speech already under way carries on. The guard was first the whole sound plus 250 ms; Codex pointed out a quick "yes" to a card that just landed could vanish inside it, so it covers only the loud part. On the iPhone, a player node on the call's voice-processing line (the engine the mic runs on); the leaving sound, and any sound while the line is closed (a muted Mac-run meeting; nothing is listening), plays on the call's `AVAudioSession` instead, and the session is handed back to other apps after it. The iPhone's barge-in only acts on recognized words (two or more that aren't Claude's own), and a sent line needs words at all.
- B. Web audio in the window. The reason they were held back.
- C. The guard alone, with the sounds outside the engine. On hardware with voice processing, the canceller is the better tool; the guard is the backstop where there's none (the Mac mini's C920 mic and speakers: ADR-014).

**Off switch, and the iPhone's ringer switch**
- A (chosen). A switch in each app, on by default: Mac Settings › Audio and voice › Call sounds (the shell's own setting, beside the device choices), and You › Meetings on this iPhone › Call sounds (this iPhone's own, so it works with the Mac asleep). The iPhone's silent switch doesn't silence them: they're part of the call, like FaceTime's and Zoom's, and a `playAndRecord` call session plays through it anyway (it silences ringers and alerts, not calls). The switch in the app is the way to turn them off.
- B. One setting, synced from the Mac to the phone through `voice:set`. A Mac change would silence the phone's calls and the other way round, and it needs the Mac awake.
- C. Follow the silent switch. Not what calls do, and iOS gives no public way to read it inside a call session.

**Only the device running the meeting sounds**
On the iPhone, sounds play only when the meeting runs on the phone (`phoneSpeaks`); a meeting followed from the Mac sounds on the Mac. On the Mac, only a meeting the Mac's window is in (`meetingOpen`), so a phone-run meeting doesn't chime on the desk.

## Measured
`INLOOP_CUE_TEST=1` (the Mac app) plays each sound with the floor open, the detector's most sensitive state, and logs what the mic heard during it and whether speech started; `INLOOP_CUE_GUARD=off` turns the guard off to see what it prevents; `INLOOP_FAKE_CUE_ECHO=<gain>` puts each sound into the detector as if the speakers fed the mic directly, with no echo cancellation. Mac mini, C920 webcam mic, Mac mini speakers (voice processing unavailable on this pair, so no echo cancellation at all; the worst real case):
- Speakers at 25 %, three runs each way: the sounds peaked at 0.0014 to 0.013 rms at the mic (room noise included), against a start threshold of 0.012. No speech started during any sound, guard on or off.
- Speakers at 70 %, guard off: the decided sound started speech (1 of 4). Guard on: 0 of 4.
- Fake mic, every sound at full level into the detector (0.05 to 0.06 rms): guard off, all four started speech (0.13 to 0.32 s "voiced": blips normally, but join and leave would pass the 190 ms short-answer limit while a card waits). Guard on: none. A recording of a person started as the card sound played: heard in full (5.0 s voiced with the guard, 4.7 s without). A quick 0.4 s answer said 0.15 s into the card sound, with the card waiting: a turn, 448 ms voiced (the limit is 190 ms).
- Speakers at 70 % with the narrowed guard, two more runs: 0 of 8 sounds started speech.
- Apple's on-device recognizer (the same `SFSpeechRecognizer` with `requiresOnDeviceRecognition` the iPhone uses for barge-in), on each sound at 4 × its level: no words in any. whisper.cpp (the Mac's fallback) hears "(beeping)", "(chime)", "(beep)", "(chiming)", which `NON_SPEECH` already drops.
- A meeting with every sound leaking at full level (`voice-timing.ts`, crumb, `INLOOP_FAKE_CUE_ECHO=1`): the join and card sounds played, nothing started, and the spoken turn went through. Join → first audio 0.81 s and 2.18 s on this branch against 0.51 s and 24.0 s before (two runs each; the model's speed dominates).

## Not verified
The iPhone path on a real device (the simulator's fixture runs don't touch audio): that the line's engine starts with the player node attached (if it doesn't, the line starts again without it, and the sounds fall back to the session), and the levels at the phone's mic.
