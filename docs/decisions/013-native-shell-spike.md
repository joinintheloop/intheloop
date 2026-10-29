# 013: A native SwiftUI shell around the same service (spike results)

- **Status:** accepted (2026-10-28): the native shell is the primary Mac app. Electron keeps working until the native app is packaged in M6.
- **Date:** 2026-10-28

## Context
Electron was chosen for familiarity with React, a reason that matters less when an AI writes the code. The goal is the best Mac app for AI builders: Apple Silicon and Intel, native notifications, permissions and the like, with Windows later. Fable recommended keeping Electron through launch and reaching native APIs through a Swift helper. Codex recommended a SwiftUI shell before launch. Both agreed the TypeScript core stays, because the Claude Agent SDK is TypeScript or Python only. ADR-012 extracted the core into a service either shell can drive; this spike tested the native option for real.

## What was built
`mac/` is a Swift package of about 950 lines, assembled into an ad-hoc-signed `.app` by `mac/build.sh`:
- **Window:** a SwiftUI window hosting the *unchanged* React app in a `WKWebView`, served from `out/renderer` over a custom `inloop-app://` scheme. A bridge script provides the same `window.inloop` contract as Electron's preload.
- **Service:** `src/service/stdio.ts` runs as a child Node process over newline-delimited JSON-RPC.
- **Audio:** `AVAudioEngine` with voice processing (echo cancellation) for the microphone, the same voice detector as `mic.ts`, and host speech from `AVSpeechSynthesizer` played through the same engine. That's what lets the canceller hear the speech and allows interrupting the host. The service waits for the shell's "speech finished" ack.
- **Native extras:** a menu bar item with meeting and build status; closing the window keeps the app (and the build) running; notifications with actions (a "Join" reminder 5 minutes before a booked meeting that opens its pre-join screen, and "Ready" when a build finishes); `inloop://` declared in Info.plist.

## Results
| | Electron | SwiftUI shell |
|---|---|---|
| Idle footprint, lobby (shell + logic) | **122 MB** (logic runs in the main process) | **165 MB** (85 MB shell and WebKit, plus 80 MB for the Node service running TypeScript through `tsx`) |
| Mid-meeting | not measured | 175 MB |
| Universal binary | electron-builder | `swift build --arch arm64 --arch x86_64`, about 10s |
| React UI reuse | n/a | 100%: lobby, pre-join, room, before/after, trace viewer, and the live site preview iframe all render in WebKit unchanged |
| `inloop://` from macOS | dev can't (see the ADR-010 correction) | works: macOS delivered a link to the running app and it opened the pre-join screen |
| Voice | half duplex (the mic pauses while the host speaks) | full duplex with echo cancellation, so you can interrupt; **not yet tried with a real mic** |
| Close window, keep building | quits | stays in the menu bar |

Verified automatically, through a dev-only control hook (`INLOOP_DEBUG_DIR`):
- a full meeting turn: the host spoke through the native engine, a WAV through the native detector was transcribed by the service, and the host answered;
- the live preview iframe;
- a link routed by the OS;
- the universal build.

Bugs found and fixed: native speech never reported finishing (the end-of-speech marker doesn't arrive; it now uses the synthesizer's delegate plus a count of buffers played), and speech playback had depended on the microphone starting.

## Not verified (needs a person)
- A real microphone: echo cancellation quality and interrupting the host (needs the permission prompt clicked and ears).
- Notification permission and actions.
- How the menu bar item looks.
- Point-at-something inside WebKit.
- A run on an Intel Mac.

## Trade-offs, as measured
- **Memory is not the reason.** Moving the logic into a separate Node process costs about what dropping Chromium saves. A bundled service (plain JS instead of `tsx`) would trim some.
- **The reasons are capabilities and feel:**
  - full-duplex voice with echo cancellation;
  - a real menu bar presence and an app that outlives its window;
  - native notifications, the URL scheme and permission prompts;
  - macOS 26's look for the window chrome;
  - and later Apple's on-device speech recognition and EventKit booking.
- **The cost is two codebases' worth of shell testing.** Mac (Swift) now, and Windows later (WinUI, or Electron reusing the same React UI and service). The React UI and the service carry over either way.

## Proposed choice
Adopt the SwiftUI shell for the Mac launch if the hands-on voice check confirms echo cancellation and interrupting work well. Keep Electron building until the native app is packaged in M6. If voice disappoints, keep Electron and use the Swift code as a helper for audio only.

## Hands-on result and decision
- **No audio at all on the owner's Mac on the first try.** The mic is a USB webcam (Logitech C920, 16 kHz) and the output is the Mac mini's speakers (48 kHz). Enabling Apple's voice processing failed with CoreAudio -10875, and since speech shared the engine, speech failed too. The shell now falls back to the plain mic and pauses it while the host speaks, as Electron does. It reports the real state to the window and logs to `~/Library/Logs/In the Loop/shell.log`.
- **So Apple's echo cancellation isn't universal.** It needs devices it can pair (a MacBook's built-in mic and speakers, AirPods, a headset). Chromium's software canceller works with any devices, but Electron never used it for talking over the host either (its mic pauses), so neither shell can do that on this hardware today. The planned fix is to bundle WebRTC's echo canceller in the native shell.
- **Decision: native.** The owner chose it for the long term. The UI and the service are shared, and the advantages left (menu bar, the app outliving its window, notifications, real links, macOS look, Apple frameworks later) are all native territory.

## Audio, held to a video call's standard
Every meeting now starts on a pre-join device check (`PreJoin.tsx`), in both shells:
- your camera preview (optional, mirrored, local only) or a "You" tile that pulses with your voice;
- mic and camera buttons on the tile, as in a video call;
- microphone and speaker pickers showing the actual default device;
- **Test speaker**;
- one plain line on what the mic will do ("You can talk over Claude at any time" or "Claude stops listening while it talks").

In the meeting: a mute button (⌘D) with a level meter, a camera button (⌘E) with a small self-view, and the same status line. The native shell owns audio (`window.inloop.media`: CoreAudio devices saved by UID, a level-only preview, mute, the speaker test). Electron serves the same calls with web APIs, minus speaker choice. Camera video goes only to a local `<video>` element: the web view may use the camera for the app page only, never the microphone (the shell captures audio), and nothing for the previewed site.
