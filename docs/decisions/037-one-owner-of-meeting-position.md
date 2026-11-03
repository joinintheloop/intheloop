# 037: One owner of where the meeting is

- **Status:** accepted
- **Date:** 2026-10-30

## Context
Three places kept their own idea of what was on stage: the window's `current` (from `stage` events), the app channel's `currentSegment` and stage generation, and the session's `state.stage`, which the host is told about. A slide move changed none of them: the window told the host a slide number in a turn note, and nothing else. A deck could also move itself (its own arrow keys, a link to `#5`) without the stop-and-notify path Next uses, and a link followed inside the work left the browser bar, history and the context sent with the next turn on the old page (Codex 04, 22). The orb presenter (#44) found the same split from the other side: a navigation could land while prepared audio and host tools were still changing the stage.

## Options
1. **Keep three copies and sync them with more events.** Least code moved, but every new presenter adds a fourth copy and another way to drift.
2. **Make the window the owner** and have the service ask it. The window is where clicks happen, but the host's tools and the session run in the service, and a window reload would lose the meeting's place.
3. **One position object in the meeting core**, created by the session, followed by the channel, mirrored to the window with a generation on every `stage` event.

## Choice
3: `src/core/meeting/position.ts`. Every move (a host tool, the app's opening, Next/Back/jump, a slide, a page followed inside the work) calls `move` first and gets the next `gen`; presenting checks `current(gen)` so a newer move always wins and a late screenshot never lands. Host moves are refused while the channel's guard says the person has the floor (they moved the meeting or stopped the reply, until their move reaches the host). A slide move goes out as a `stage` event with `slide`; a page followed inside the work reaches it through `meeting:page` (not `meeting:go`, which the native shell treats as "stop talking"). The window drops `stage` events older than the last gen it saw.

In the window, one key table (`src/app/shared/keys.ts`) decides keys whether pressed over the app or forwarded by the work (`inloop:key`), and every slide change, wherever it came from, goes through the same stop-and-notify step.

## Why
- One object answers "what's on stage" for the host's context, the trace and the window, so they can't disagree.
- The generation makes ordering explicit instead of each presenter inventing its own counter.
- The person-outranks-host rule lives next to the position it protects, not scattered across `show` callers.
- Revisit if meetings gain more than one stage (a second screen), or if the window must resume a meeting after a reload: then the window would need to ask for the position, not only follow events.
