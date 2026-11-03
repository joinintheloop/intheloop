# 083: Leaving the app pauses a meeting on the phone; ten minutes away ends it

- **Status:** accepted
- **Date:** 2026-11-01
- **Amends:** ADR-051 (a meeting on the phone is a call)

## Context
ADR-051 kept a meeting taken on the iPhone running in the background: the call's audio line stays open, so the stream, the recognizer and Claude's voice carry on when the app leaves the foreground. The owner tried it on his iPhone (2026-11-01): "in app, still talking and going when I close up. Should probably end the meeting. If within 10 minutes, opening app should have option to resume. But hearing it talk is weird."

A meeting with Claude isn't a call between people: nobody is waiting on the other end, and Claude talking into an empty room (or a pocket) is worse than stopping. What it shares with a call is that coming back should be easy.

## Options
**Leaving the app (home screen, another app)**
- A. **Pause.** Claude stops mid-sentence, the mic stops, the Mac is told the person stepped away and holds the agenda. Coming back offers Resume; after ten minutes away the meeting ends as Leave does.
- B. **Keep going** (ADR-051 as it was). What FaceTime does, and wrong here for the reasons above.
- C. **End at once.** Simple, but an accidental swipe or a quick look at a message would lose the meeting.

**Locking the phone while in the app**
- A. **Pause too**, the same as leaving.
- B. **Keep going like FaceTime**: a lock means "I'm listening with the screen off", and the call carries on through ADR-051's line.

## Choice
A for leaving, and A for a lock **for now** (`CallAway.lockPauses = true` in InLoopKit). Flipping it to `false` is option B: a lock is recognised by iOS's `protectedDataWillBecomeUnavailable` (a phone with a passcode) just before the app goes to the background, and the call carries on as ADR-051 describes; leaving for another app still pauses.

- InLoopKit: `CallVoice.Pause.away` and `awaySince`, set by `appLeft(at:)` only for a meeting on this phone. It stops both voices like an interruption, closes the line (`lineOpen` is false while paused, so iOS suspends the app: no keep-alive is needed while the meeting waits), and keeps the mic's mute as it was. A phone call while away doesn't change it, and iOS giving the audio back doesn't resume it: only Resume does. Replies that arrive while away show as captions and in the chat, and aren't read out. `CallAway.onReturn(awaySince:now:)` says `offerResume` within `CallAway.limit` (ten minutes) and `end` after; `CallPill` says "Paused · Tap to resume" (status `away`), with the Live Activity's stale date at the ten-minute mark.
- The app: the scene going to `.background` (not `.inactive`: Control Center, a notification, the app switcher) calls `AppModel.sceneBackgrounded`, which pauses the call, hands the audio session back, and sends `meeting:away [true]` inside a background task so it leaves before iOS suspends the app. Back in the app, the meeting opens with "Paused when you left" and Resume and End (`LeftAppLine`); Resume sends `meeting:away [false]`; after ten minutes away the phone leaves the meeting as Leave does.
- The Mac: `meeting:away` is a new phone method (additive; the protocol stays 2; a command in the ledger, allowed only in a meeting). `AppChannel.away(true)` stops Claude as Stop does (the rest of the reply in flight isn't said or shown), holds the stage (the position's guard refuses host moves, so the host's tools hear "Not shown"), and notes "Paused: they left the app". It ends the meeting itself after `AWAY_LIMIT_MS` (ten minutes), so a phone that never comes back doesn't hold the meeting open; the phone then finds the meeting over and shows the After screen. `away(false)` notes "Back", and the person's next turn tells the host how long they were away and not to recap (`awayText` in navigate.ts). An older Mac answers that it doesn't know the method; the phone sends it quietly and pauses anyway.

## Why
- It's what the owner asked for, and it's the honest behaviour for a meeting with an AI: nothing is said to nobody, and nothing moves while the person isn't looking.
- Ten minutes is long enough for a message or a short call, short enough that a forgotten meeting doesn't sit open for hours. The Mac enforces it as well as the phone, because a suspended app can't.
- Keeping the rule in InLoopKit and in `AppChannel` keeps it testable without hardware (`CallAwayTests`, `test/meeting-away.test.ts`); the UI test backgrounds the app, brings it back and taps Resume.

## Costs and what isn't verified
- A lock pauses too, so "listen with the screen off" no longer works until `lockPauses` is flipped. That's the decision to revisit first if the owner wants it back.
- Only a real iPhone shows the background task getting `meeting:away` out before suspension over Wi-Fi and over Connect, and the lock detection that option B would rely on. If the call doesn't get out, the Mac still hears the person's next turn after Resume (without the "away" note), and a phone that never returns leaves the meeting running on the Mac until it's ended there.

## Since: picture in picture (ADR-081)
Leaving the app now asks `CallLeave.onLeaveApp` first: with picture in picture on and possible, the meeting carries on in the small window and nothing pauses; otherwise it pauses as above. A lock still follows `CallAway.lockPauses` (picture in picture never shows over the Lock Screen), and closing the window from another app counts as leaving (`CallPiP.onClosedAway` → `AppModel.pauseForAway`).
