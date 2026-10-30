# Roadmap

## v1 milestones (from `SPEC.md`)
1. **Core loop as a CLI with tracing.** A transcript or a live text meeting goes in; a plan update, a builder run, commits and questions come out. `runs/*.jsonl` from the start.
2. **Evals and replay on the CLI,** with 3 seed cases.
3. **Electron shell:** stage, live preview, push-to-talk voice, host/builder split, state machine.
4. **Trace viewer panel.**
5. **Calendar invites, deep links, "what changed" opening.**
6. **Polish:** README with GIF, ARCHITECTURE.md, demo script, harness write-up. The repo goes public. Packaging must declare the `inloop` URL scheme (`CFBundleURLTypes`) so calendar links open the app (ADR-010).

## After v1
These are deliberately not built yet, but v1 builds the seams they need (listed under each).

### Onboarding in the app
A first-run flow for the Electron app, in steps:
- **Permissions:** the microphone first, explained before macOS asks.
- **A device check** that looks like the pre-join screen of a modern video call: pick a mic and speaker, see a level meter, test the voice. You can optionally turn on your camera so the meeting feels like a call. If you do, it says plainly that **video stays on your Mac and is never sent, stored or used; only audio is**. You choose how you appear: camera, initials, or an avatar.
- **How Claude should communicate:** pace, length, how much it explains, voice and speaking speed. These become explicit settings, which outrank learned memory.
- **Context:** point to design assets, brand guides, example sites or docs to start from (this uses the read-only reference sources below).
- **Connected tools:** these come from the person's own Claude connectors (ADR-022), never an integration of the app's own. Next: booking straight into Google Calendar through the Calendar connector (M5 adds invites without calendar access, ADR-010), then Slack or email.

*Seam:* `Preferences` (explicit settings > learned memory > defaults), the read-only roots in the path guard, and `VoiceSettings` in the app's IPC contract. The video preview needs only a local `getUserMedia` stream that's never recorded, but the permission handler currently allows audio only, and that stays the case until onboarding ships.

### "This could've been an email" mode
Async check-ins instead of a live meeting. The loop is the same (what changed → feedback → next steps → next check-in), but it arrives as a message and you answer by replying. Email first, then Slack or other chat. The host can suggest downgrading ("nothing here needs a call, I'll send a recap") or upgrading (a reply raises something worth meeting about).
*Seam:* the `Channel` port, plus `mode: 'live' | 'async'` on every session. Sending and reading goes through the person's Gmail or Slack connector (ADR-022).

### Customizable AI presence
The visual for the AI side of the meeting: an orb, waveform, avatar or character. It ships with 1–3 simple defaults, and you can use In the Loop itself to design and build your own, in a meeting whose project is the app's own skin.
*Seam:* the stage renders `StageItem` data behind a component boundary, so the presenter visual is swappable.

### Companion phone app
Take meetings, change the schedule, and steer work between meetings from your phone. The Mac still does the work.
*Seam:* a headless `core` that emits typed events and accepts input through `Channel`. It needs a relay or tunnel to the Mac.

### Reference sources
Start a project from a Google Drive folder, docs, or local files. Drive comes through the person's Drive connector (ADR-022).
*Seam:* the path guard supports read-only roots (Read allowed, Write denied), and `src/core/connectors/` reads Drive files with no model turn.

### Beyond websites
Coaching, learning, business planning, party planning, games. The harness is the same, with different defaults, skills and stage item types.
*Seam:* `Preferences` (shipped defaults → user settings → learned memory) and `StageItem` as data.

### Other model providers
A second builder runtime, for example the OpenAI Codex SDK with ChatGPT sign-in.
*Seam:* the `AgentRuntime` interface and a provider-neutral trace schema (ADR-001).

## Constraints that shape all of this
- **It runs on your Mac, while your Mac is on.** The builder only works while In the Loop is running. If the planned work didn't happen before a meeting, the host offers to reschedule or switch to an async check-in, rather than presenting nothing.
- **Meetings are joined from the computer** until the phone app exists.
