# 092: Tips are Claude telling you

- **Status:** accepted
- **Date:** 2026-11-02
- **Amends:** ADR-066 (tips about the iPhone app); works with ADR-029 (the orb), ADR-060 (the Open O), ADR-071 (the floor), ADR-086 (the phone's log)

## Context
The owner, on 2026-11-02: "Whole thing here is smart software. So hints and tips should be the agent telling you. Almost in a clippy way. But fitting loop design. A little playful, always helpful, always intuitive."

Tips until now (ADR-066) were app chrome: a paper card with a title, "Show me how" and "Don't show tips like this", or a one-line chip with a phone glyph, all about the iPhone. A week of features (the work library and ⌘F, Present, loop pictures, the loop page's moodboard, showing Claude your screen and sharing it live, picture in picture, the muted-at-start notice, shared loops) had no tips at all, and the meeting's own hints spoke about Claude in the third person ("Claude presents on the stage").

The constraints: `docs/brain/ui-principles.md` (calm, show up when relevant, no badges), the brand (the Open O with its amber dot in the break, Figtree, the orb's spring and breathing), and that the meeting's host already speaks, so bubbles there would talk over it. Plan usage is high, so tips must cost no model calls.

## Options
**Who says it**
1. **A: Claude's presence.** The Open O, on a paper disc, perched on a speech bubble whose tail points at the thing; the line in Claude's first person.
2. **B: the orb itself flies to the thing**, as it does on the stage (ADR-029). Strongest "agent" feeling, but the orb is the meeting's presenter; outside a meeting it would be a second, competing Claude, and it needs the stage's overlay on every screen.
3. **C: keep app cards, rewrite the words.** Cheapest, and misses the owner's point.

**When it comes up**
1. **A: on context**: the first time you reach something, a feature that just shipped, a pause, the long way round, stuck on a meeting's controls. Never on a timer.
2. **B: a daily tip** wherever you are. Rejected: a timer is exactly the Clippy failure.

**Where the words come from**
1. **A: written by us, in one data file per platform** (`src/app/shared/tips-data.ts`, `ios/Sources/InLoopiOS/TipsData.swift`).
2. **B: generated per view by a small model.** More personal, but a model call per tip, words nobody reviewed, and plan usage the owner can't spare.

**Where it's counted**
1. **A: locally**: per-tip counts in the tip store, plus a line in the logs that already exist (the Mac's `shell.log`, the phone's `phone.log` which reaches only the person's own Mac).
2. **B: an analytics service.** Against "your work stays on your Mac", and a bill.

## Choice
A, A, A, A.

**What it looks like.** On the Mac, `ClaudeTip` (`renderer/src/Tips.tsx`, `tips.css`) is portalled over the screen beside an element marked `data-tip-anchor`. `placeTip` (pure, in `shared/tips.ts`, tested) puts the bubble on the first side in the tip's preference where it fits, never over the anchor, slid to stay inside the window, with the tail at the anchor's middle; with no anchor, Claude waits in the window's corner without a tail. Claude's mark sits on the bubble's corner away from the tail. It arrives on the orb's spring (`--spring`), the amber dot flares once (the spark), and it breathes (scale 1 to 1.06, 3.6 s) while it waits; leaving, the bubble fades and the mark shrinks. Reduced motion keeps a fade only. The line is Figtree 500 at body size; actions are Show me (pine, only where the screen has something to show), Got it, and a quiet "No more tips" at the end. "No more tips" turns the bubble into Claude's goodbye ("Okay, I'll keep quiet. Settings › About brings my tips back.") for 2.4 s, then turns tips off. In the meeting it's drawn in the call's dark colours. Dark mode gets a clearer edge. On the iPhone, `.claudeTip(id)` (`ClaudeTip.swift`) is an iOS popover (compact adaptation off), so the arrow points at the view and it never covers it, with `ClaudeMark` (the Open O on a disc: spring in, spark, breathing; Reduce Motion: a fade) and the same three answers. Tapping outside is Got it. Where there's something to show, tapping Claude's mark does it ("tap me").

**The rules** (`shared/tips.ts` on the Mac, InLoopKit's `TipRules.swift` on the iPhone, the same rules, each tested):
- One at a time: one per screen, and one slot per window (the first tip to claim it).
- Triggers: `first`, `new`, `hesitate` (7 s with no click, key or scroll; moving the mouse doesn't count), `longway` (Work opened by clicking instead of ⌘F; a file added with the button instead of dragged) and `stuck` (talking while muted). The last three need their moment, fired by the screen.
- Once, unless useful again: a tip counts one show per day, up to its `max` days; Got it or Show me ends it, except Show me on an `again` tip (the muted one, three days).
- One new unprompted tip a day; `longway` and `stuck` answer what you just did, so they don't wait and don't use the day up. Home's standing row (ADR-066) is still exempt.
- Meetings: only `stuck` tips (`pickTip` refuses any other on the meeting screen). The host speaks; the stage's own hints stay as toasts.
- A screen under a sheet holds its tip (Home passes `covered`).
- The muted-at-start notice is not a tip (it shows whatever the switch says, because the meeting can't work); it now speaks as Claude, with Claude's mark instead of a crossed-out mic.

**Talking while muted.** The Mac shell's voice loop counts loud frames while muted (about half a second over the noise floor, never while the host speaks, at most every 45 s) and sends `muted-talk`; nothing is captured or kept. On the iPhone, voice processing's own muted-speech listener (`setMutedSpeechActivityEventListener`) says only that speech started. Either fires the `stuck` tip at the mic: "You're muted, so I can't hear you. Click me or press ⌘D." (iPhone: "Tap the mic to talk.") with Unmute.

**Telemetry.** `TipStore.stats[id] = { shown, dismissed, showMe, noMore }` (additive, beside ADR-066's fields), and a log line per event: `[tip] shown work-find` in `~/Library/Logs/In the Loop/shell.log` (new optional window call `app.tip`, handled by the shell), `tip shown loop-picture` in the phone's log under `ui`. `grep '\[tip\]' shell.log` or `inloop phone-log --category ui` reads them.

**Sync.** The iPhone never shared tip state with the Mac, so tips stay per device. No protocol change; PROTOCOL stays 2. The iPhone gets its own switch, You › Tips from Claude.

**The tips** are listed in the two data files. The Mac has thirteen (Home's row and share-sheet tip, the loop page's share/picture/moodboard, the moodboard's drag and phone tips, Work's ⌘F/search/Present, pre-join's phone tip, the muted tip, After's phone tip); the iPhone has five (Today's live-share news, Loops' search, the loop picture, After's picture in picture, the muted tip), and its setup cards (Let me hear you, Put me in your share sheet), the muted-at-start notice and the meeting's point hint are reworded in the same voice. The "one moment" bridge gets no tip: Claude says it aloud, which explains itself. Shared loops get a tip on the Mac only (the beta is switched on there), and the iPhone's loop page moodboard gets none for now (another change to that page is in flight).

## Why
- The product's promise is that Claude does the work and shows it. A tip in Claude's voice, beside the thing, is the same promise at small scale; an app card isn't.
- On context and rarely, because a tip that comes when you're about to need it teaches, and one on a timer nags (Clippy's lesson, and TipKit's guidance).
- A popover on iOS and a placed bubble on the Mac both guarantee the thing pointed at stays visible and clickable.
- Written copy is free at runtime, reviewable, and the same every time; generated copy would cost plan usage for no gain.
- Local counts answer "which tips help" without sending anything anywhere.

## Decisions for the owner
1. **Claude's mark on a bubble** (A). B: the meeting's orb flies to the thing on every screen. C: app cards, new words.
2. **"No more tips" turns every tip off** (with a goodbye line), the same as the switch. B: "Fewer tips", which would keep only `longway` and `stuck` tips. C: it mutes only that family, as ADR-066's link did.
3. **Tapping outside an iPhone tip counts as Got it.** B: it comes back next time until answered. C: it counts as nothing.
4. **The muted tip can come back on three days.** B: once ever. C: every time, rate-limited only by the 45 s.
5. **The muted-at-start notice ignores the tips switch** (it's how the meeting works). B: the switch hides it too.
6. **No tip for the "one moment" bridge.** B: a first-meeting tip saying Claude will say "one moment" while it thinks.
7. **No moodboard tip on the iPhone's loop page yet.** B: add it once that page's moodboard strip lands.

## Revisit
- When the iPhone's loop page moodboard settles, add its tip to `TipsData.swift`.
- If the counts show a tip is mostly dismissed unread, cut or rewrite it.
- If the Mac and the iPhone ever share settings, tips' on/off could travel with them (additive).
