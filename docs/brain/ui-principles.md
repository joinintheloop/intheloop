# UI principles

The owner, 2026-10-30, after approving 26 new ideas: "this is adding a lot - so make sure the UI stays as simple and intuitive as possible. Inspiration from modern videoconferencing and related tools."

People already know how a video call works. In the Loop should feel like one: Google Meet, Zoom, FaceTime, and the calmer tools around them (Around, Loom, Linear). Each new feature has to fit that picture rather than add to it.

## The rules

1. **Four screens, no more.** Home, pre-join, the meeting, and the end screen. New features slot into one of these; none gets its own top-level screen.
2. **One control bar.** In the meeting, a single bar at the bottom centre: mic, camera, chat, point, share, a ⋯ menu, leave. If a feature needs a persistent button, it either replaces one or goes in ⋯. Like Meet, the bar fades when you're not moving the mouse.
3. **The stage is the hero.** The work takes most of the window. People tiles are small and can float, like FaceTime and Around. Views (#25) change the balance; they don't add chrome.
4. **One side panel, one tab at a time.** Chat, agenda and notes (parking lot, minutes) share one panel that's closed by default in a voice meeting and open in chat mode.
5. **Say it before you click it.** Most features are something you say or the host does: "park that", "I've got ten minutes", "put it back", "go on", "keep this". The UI answers with one quiet confirmation (a toast, a chip, a ring), never a dialog.
6. **Show up when it's relevant.** A first meeting shows the stage, mic, chat and leave. Audition appears only when a decision has two built options, receipts only on claims, homework only when there is some. Nothing sits there empty.
7. **Good defaults, settings in one place.** Nothing has to be set up before a first meeting. Choices live in one sheet per loop (autonomy dial, sounds, voice), plus the pre-join screen for how you look and sound, which is remembered (#23).
8. **Calm by default.** Sounds are soft, notifications rare (at most one nudge a day per loop), motion only to show something changed, and no badges asking for attention.

## How it's enforced

- Every UI pull request says where the change lives and what it replaced or hid (the PR template asks), with `ui-shots` before and after.
- A change that adds a persistent control without removing one needs a reason in the PR.
