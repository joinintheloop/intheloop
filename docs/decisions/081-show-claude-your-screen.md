# 081: Show Claude your screen: one screenshot when you ask, and the meeting in picture in picture

- **Status:** accepted
- **Date:** 2026-11-01
- **Amends:** ADR-051 (a meeting on the phone is a call); works with ADR-083 (leaving the app pauses the meeting)

## Context
In a meeting taken on his iPhone, the owner wants to show Claude what's on his phone's screen: another app, a site, a message. His words: triggered and specific, never "always watching". He chose "a one-tap screenshot, with picture in picture showing the meeting".

What iOS allows (the installed iOS 26.4 SDK and Apple's docs):
- An app can't capture another app's screen. The only ways are ReplayKit's broadcast extension (continuous, system-wide, a red status bar while it runs) or the person's own screenshot (the buttons, Shortcuts' "Take Screenshot", AssistiveTouch, Back Tap running a Shortcut).
- App Intents run in the app's process, without opening it when `openAppWhenRun` is false. A Shortcut can chain "Take Screenshot" into an app's intent that takes an `IntentFile`; the Action button (iPhone 15 Pro and later) and Back Tap can run any Shortcut. An app can list its intent under its name in Shortcuts (`AppShortcutsProvider`) but can't install a two-step Shortcut for the person.
- A Control Center control (iOS 18 `ControlWidget`) runs an App Intent of the app. It can't take a screenshot, and an intent can't run another Shortcut; Control Center's own "Shortcut" control could run ours, but Control Center is on screen when it does.
- Video-call picture in picture: `AVPictureInPictureController(contentSource: .init(activeVideoCallSourceView:contentViewController:))` with an `AVPictureInPictureVideoCallViewController` (iOS 15+). It needs the `audio` background mode and a running call audio session, both of which a meeting on the phone has (ADR-051), and no entitlement without the camera. `canStartPictureInPictureAutomaticallyFromInline` starts it when the app goes to the background with the source view on screen.
- A Connect command is at most 64 KB once sealed (`firestore.rules`); a phone screenshot as a legible JPEG is 150 to 600 KB.

## Options
**How the screen gets to Claude**
- A. **One screenshot when the person triggers it**: a Shortcut (Take Screenshot, then our intent) on the Action button or Back Tap; the share sheet after a normal screenshot; a screenshot from Photos in the meeting's ⋯.
- B. **A ReplayKit broadcast** while the meeting runs: Claude could look whenever it liked. Exactly the "always watching" the owner ruled out, heavy on battery, a broadcast extension with its own 50 MB memory limit, and a far bigger privacy promise to keep.
- C. **Share sheet only**: no setup, but three taps every time.

**What leaving the app does in a meeting on the phone**
- A. **Picture in picture when it's on and possible, else pause** (`CallLeave.onLeaveApp`): the meeting carries on in a small window over the app he's showing.
- B. **Always pause** (ADR-083 alone): he can't see Claude react while he's in the other app.
- C. **Always keep going** (ADR-051 as it was): Claude talks into an app he can't see.

**Away from home (Connect)**
- A. **The same JPEG in sealed parts**, each its own command, put back together on the Mac.
- B. **One command, shrunk to fit**: about 640 px on the long side, which makes a phone's text unreadable.
- C. **Wi-Fi only**: no screen sharing away from home.

## Choice
A, A, A.

- **Phone** (`InLoopKit/Screen/`): `ScreenShot.prepare` makes any picture a JPEG of at most 1600 px (no metadata, upright); `ScreenSend.parts` sends it whole over the Wi-Fi (≤ 1.2 MB) or in parts of 34 KB through Connect (≤ 8 parts, each sealing under 64 KB). `meeting:screen [{ id, part, of, data, width, height, from, note? }]` is a new live-only command. The phone keeps its own copy and draws it on the stage (`StageItem.screen(id, box)`) with Claude's box over it; a tap points at a spot, sent as words with the next line.
- **Doors**: `ShowClaudeScreenIntent` (an `IntentFile` image and an optional note; `AppShortcutsProvider` lists it as "Show Claude my screen"); the share extension asks "Show Claude in your meeting?" when the app has marked a meeting live in the App Group (`LiveMeetingMark`), drops the picture there (`ScreenDrop`) and rings the app with a Darwin notification, so the app (running for the call) sends it at once; the meeting's new ⋯ in the call bar (Photos screenshots, picture in picture, the setup card). You › Show Claude your screen is the setup card: make the Shortcut, put it on the Action button or Back Tap, or use the share sheet with no setup.
- **Picture in picture** (`CallPiP`): the stage is the source view; the window shows Claude's orb, the current caption and "Claude sees your screen only when you send a screenshot." It starts by itself when the person leaves the app mid-call if You › Picture in picture is on (the default), and from ⋯. `CallLeave.onLeaveApp(pipEnabled:pipPossible:) -> .pip | .pause` is the one place that decides between this and ADR-078's pause.
- **Mac**: the service puts the parts together (in memory, five minutes, JPEG only, ≤ 1.6 MB), saves the picture to the loop's ignored `.inloop/screens/`, and the meeting moves the stage as the person (`{ kind: 'screen', id, caption: 'Your screen' }`, the window gets it as a data URL). The host gets the person's turn with the image as a content block and the moment's context (what's on stage, the id), and can point by showing the same item with a `box` in fractions of the picture. The hub sends the phone the stage item, not the picture.
- **Nothing is captured unless he triggers it.** No ReplayKit, no broadcast, no timer, and the UI says so where it matters (the setup card, the picture in picture switch, the window itself, the share sheet's question, the ⋯ menu).

## Why
- A screenshot is what he asked for and what iOS allows honestly: the person presses something, one picture goes, and it's visible on the stage for both of them. The Action button or Back Tap makes it one press after a two-minute setup; the share sheet needs no setup at all.
- Picture in picture keeps the meeting with him while he's in the app he's showing, which is the moment pausing would be wrong. Without it (off, unsupported, or iOS saying no) the pause applies, so Claude never talks to an empty room.
- Parts through Connect keep the screenshot legible away from home without changing the relay's rules or limits; it's still sealed end to end like every command.

## Costs and what isn't verified
- The two-step Shortcut is made by hand once; an app can't install it. An iCloud link to a ready-made one would make it a tap (made on the owner's phone, linked from the card).
- A Control Center control isn't offered: it would take its screenshot with Control Center on screen. Revisit if iOS lets a control run a Shortcut after Control Center closes.
- Only a real iPhone shows picture in picture starting by itself on leaving the app, the window over other apps, the intent running in the background during a call (Action button, Back Tap) and the share extension's Darwin notification waking the app's send. The simulator proves the intent's handling, the stage on both sides, the setup card and the ⋯ menu.
- App Review: video-call picture in picture is meant for calls; ADR-051 already treats a meeting on the phone as a call. If review objects, the fallback is ADR-078's pause, with the screenshot doors unchanged.
- Wired with ADR-083: `AppModel.sceneBackgrounded` asks `CallLeave.onLeaveApp(pipEnabled: CallLeave.enabled(), pipPossible: pip.possible)` first and pauses only on `.pause` (a lock still follows `CallAway.lockPauses`); `CallPiP.onClosedAway` (the window closed while away) calls the same pause.

## Since: a live share (ADR-089)
The owner asked for a live share for testing an app (2026-11-01), so option B is now offered alongside A: a ReplayKit broadcast that the person starts from ⋯ › Share your screen, with the app choosing which frames Claude sees (when he talks, when the screen changes a lot and settles, when Claude asks). The one-shot screenshot doors are unchanged, and the promise now reads "Claude sees your screen only when you send a screenshot or share it."
