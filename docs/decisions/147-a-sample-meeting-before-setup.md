# 147: A sample meeting before setup, played by the real room

- **Status:** accepted
- **Date:** 2026-12-22
- **Ticket:** #180
- **Works with:** ADR-008 (`Channel`), ADR-011 (what changed), ADR-029 (the orb), ADR-139 (setup)

## Context
The first thing a new person met was a request to connect Claude. Nothing had shown them what the app is. Someone with no plan, no microphone permission and no network should be able to see a whole meeting first.

## Options
1. **A video.** Easy to polish. It can't be pointed at or answered, it ages with every change to the room, and it adds megabytes.
2. **A guided tour drawn for the purpose.** Small, but it's a lookalike: a second meeting room to keep true to the first.
3. **A sample loop in the person's folder, hosted by a scripted Claude.** The real thing, but it writes files they didn't ask for, shows on Home and the phone, and every keeper that watches loops (builds, pictures, notices) would need to know to leave it alone.
4. **The real room, driven by a script, beside the service's meetings** (chosen).

## Choice
- **The script** (`src/core/meeting/sample-script.ts`) is meeting sections of the same shape a planner writes. `SampleRun` (`sample.ts`) plays them through the `Channel` port: it waits for Next, takes the pick, answers a point by naming the part, and books.
- **The service** (`src/service/sample-meeting.ts`) gives it an `AppChannel` and a preview server over the bundled pages, and nothing else. There is no project, trace, build, usage or file. A real meeting ends it; it won't start during one.
- **Its events are wrapped** (`{type: 'sample', event}`), so nothing that listens for meetings reacts to it: the Mac shell, the phone hub, Home. `sample-bridge.ts` unwraps them for the room and stands in for the parts of `window.inloop` the room uses.
- **The room is the same component.** `Meeting` takes its bridge as an optional prop. What the sample can't do (the microphone, the camera, "Why this changed") says so in the room's toast.
- **The work** is `examples/sample-meeting/`: a made-up swim school's booking page with a before and after, and both answers to its one decision already built. `scripts/sample-meeting.ts` makes the pages and pictures from one template. It ships with `examples/`.
- **The voice** is the Mac's own, or Claude's natural voice when that is already loaded. It never downloads one. A voice that fails leaves each line up long enough to read.

## Always a sample
Claude's first line says so, a label at the top of the room says it's scripted and nothing is saved, the work's own footer says the business is made up, and the end card is headed "End of the sample".

## Where it is
A quiet button on the first setup screen, a link on an empty Home, and Settings › About. There is no fifth screen: it's the meeting, then the end screen with one next step.

## What it costs
- The two built options are fixed. Someone who types a question gets a plain "this one is scripted" and is pointed to the next step.
- A new call the room makes on its bridge has to be added to `RoomApi`; the type check fails until it is.
- About 760 KB in the app.
