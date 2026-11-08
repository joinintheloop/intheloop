# 029: The orb presenter: Claude in the slides, with decks built for it

- **Status:** accepted (an experiment, behind a setting)
- **Date:** 2026-10-30

## Context
The owner asked for a presentation mode where Claude isn't a tile at the side but "a ball that hops
around on the screen... shows you where you should focus, highlights things", and for the decks the
builder makes to be built for it (#38). A prototype was reviewed by the owner, Codex and Fable; the
build plan on the issue is the spec. The owner's rules: the loop sits right on the element's border;
the clay blob has no dot, and any loop or line has the amber dot; the dot rests at the logo spot
while speaking, travels round the loop while thinking, and rides the underline as it's said.

## Options
**Where the orb is drawn**
1. An overlay in the app window over the iframe. It has to mirror the page's scroll, slide scaling
   and reloads, and can't see the page's elements.
2. **Inside the page**, from the injected stage client, in its own shadow root beside the rings
   (ADR-028). Scrolling, scaling and reflow come for free; the app owns the state and sends it over
   the validated `postMessage` channel, and re-sends it when a page loads.

**How the orb knows what's being said**
1. Match the caption text against the plan's sentences. Breaks on any rewording, and on the same
   sentence twice.
2. **The beat travels with the speech.** In orb mode the app says a prepared segment's beats itself,
   word for word, and each sentence carries `{segment, beat, at, move}` through the speech queue to
   the `spoken` event it emits when the sound starts. Improvised speech carries none and gets the
   plain blob. Interrupt, Next and Back cut the queue (`speechGen`), so nothing late moves the orb.

**What the plan says about motion**
1. Positions, timings and styles per beat. Brittle, and the planner can't see the page.
2. **Only what and where:** beats `{id, say, at?, move?}` with moves `blob | loop | line | near`.
   The page picks the geometry, and downgrades what it can't draw (a line on two lines is a loop, a
   hidden or missing anchor parks the blob), never guesses.

**Where the choice lives**
1. A button in the control bar or the ⋯ menu. Adds a persistent control for an experiment.
2. **A picker on the pre-join screen** next to Claude's voice ("Claude in its tile" / "Claude in the
   slides (new)"), remembered in config as `meeting.presenter` (default `classic`), plus one quiet
   "Back to the tile" link on Claude's shrunk tile in the meeting.

## Choice
2, 2, 2 and 2.
- **Contract:** the builder names parts (`data-anchor="name"` on pages, `{@name}` at the end of a
  line in decks and documents; `annotateAnchors` turns the markers into attributes and hides them).
  `anchorInventory` lists them by page (`deck.slides.md#3` per slide). The planner gets the
  inventory; `checkBeats` rejects unknown anchors (for the segment's own page or slide), duplicate
  ids, beats that don't end a sentence, and moves that need an anchor without one. `script` is the
  beats' words joined. `loadPrepared` schema-parses the saved plan instead of casting it.
- **Speech:** `AppChannel.sayBeats` (orb mode only) says the beats through the same queue as the
  host. It runs for the prepared opening, for `show_segment` when the host hasn't spoken yet in that
  response (`ResponseVoice.claim`), and for Next, Back and jumps (`TurnGo.said`). The host is told
  the words were said. Sentence splitting is one function for the stream and the queue
  (`speechSentences` on `SentenceStream`). The natural voice reports each sentence's audio length
  (`onStart({ms})`), so the dot rides the real audio; the Mac voice doesn't, so the dot eases most
  of the way and lands when the sentence ends.
- **Drawing (`src/core/preview/orb.ts`):** WAAPI transforms and opacity (and the stroke drawing in),
  measured on events, never per frame. Travel 0.7s ease-out, the loop draws out of the dot 150ms
  after arriving. The loop reuses `ring.ts`'s geometry for Claude's ring, so it straddles the
  element's border and follows its radius. Your ring sits above the orb, and when you point at
  what the orb is on, the orb steps beside it (`near`).
- **Fallbacks:** reduced motion keeps the tile and places loops and lines at once; a stage under
  480px wide (or the phone preview), before/afters, decision cards and text boards keep the tile;
  thinking and listening changes settle 350ms so the orb doesn't flicker between sentences.

## Why
- Drawing inside the page is what lets the loop sit on the element's real border at any scale, and
  it reuses the ring and the messaging #20 already built.
- Carrying the beat with the speech is the only sync that survives interruptions, rewording and
  repeated sentences, and it makes the prepared words instant (no model turn before they're said).
- Keeping motion out of the plan keeps the planner's job to what it can know.
- **Deferred:** dim (spotlight), word timings, before/after screenshots and pages without anchors,
  and a native "playback started" acknowledgement from the shell (the `spoken` event is sent as the
  audio is handed to the shell, tens of milliseconds early).
- **Revisit** if people turn it off quickly (a sign it distracts), if planners point at the wrong
  parts often, or if the 350ms settle feels laggy in real meetings.

## Revised 2026-10-30: the default, over the whole stage
The owner asked for the orb as the default, using more of the screen, playful and bouncing. What changed:
- **Default:** `meeting.presenter` defaults to `orb`; a saved `classic` stays. The pre-join picker is gone; "Claude in its tile" in the meeting's ⋯ menu is the one switch. While the orb presents, Claude has no tile (its state is still read out, and Stop rides its captions); your own tile is a small self-view.
- **Drawn by the window, measured by the page:** the orb is one layer over the whole stage (`renderer/src/orb/`), so it travels between a page, a before/after and a decision card without vanishing on a page load. The page only measures (`preview/orb.ts` answers `inloop:orb` with `inloop:orb-geo`, validated by the window). This replaces drawing inside the page, which couldn't leave it.
- **Everywhere on the stage:** pages, decks, docs and sheets; a side of a before/after; perched beside a decision card; home at a confident size (56 to 88px) when there's nothing to point at. A spotlight dims the rest of the work slightly while it points.
- **Character:** one spring and one motion helper (`shared/orb-motion.ts`): travel on an arc with anticipation, squash and stretch and one overshoot; a hop when it starts to speak; a bouncy hello; a celebration hop when a decision is made (after it lands); a soft breath at rest; a lean towards what you point at; the dot orbits while thinking; it steps aside, pale, while you talk. Transforms and opacity only, each move sampled once.
- **Reduced motion** no longer means the tile: the orb fades between spots with no travel, hop or breath.
- **Position:** the orb reads meeting position through one adapter (`shared/orb-feed.ts`), so it can switch to the single owner of position (#52) without touching the actor.

## Revised 2026-10-31: presenter magic
The owner asked overnight for the presenter to be "magical, awe inspiring, interactive". Four moments, from the strategy pack's ranked list:
- **Turn and listen** (replaces "steps aside, pale"): the moment you talk or type, the orb stops where it is, even mid-flight, turns a short step towards you (your tile; the type box when typing) and quiets (smaller, paler, a slower breath, no spotlight, the loop left faint). When you stop it goes back to what it was on. Voice starts it at once; it ends 350 ms after you stop (the old settle); typing ends when sent, or after 3 s without a key. Measured: the shell logs when the mic hears you and when the orb turned; `voice-timing.ts` reports it (target under 500 ms). *Against:* moving all the way to your tile (B: the orb leaves the work and has to come back, a long trip twice per sentence); only dimming in place (C: reads as "paused", not "listening to you").
- **Spotlight walk:** a page's beats are put in reading order when the plan is saved. Reading order is the anchors' order in the work (HTML source order, a slide's Markdown order), which is what a reader and a screen reader meet. Only independent beats move: unanchored beats stay put and split the runs, a beat that leans on the one before ("It…", "And…") moves with it, and a run that counts ("First…", "Finally…") keeps the planner's order. The spotlight glides from part to part with the orb instead of going out and back. *Against:* measuring geometry with a headless browser at plan time (B: a browser run per plan, and decks need slide rendering, for the rare page whose CSS reorders its parts); telling the planner in its prompt only (C: a prompt change needs eval runs, and the app's ordering is a guarantee rather than a hope).
- **Put it back (#29):** one chip on the stage, and the host's `put_back` tool for "put it back". It undoes the change's diff on top of the work as it is now and saves that as a new version (never a reset or a rewrite), only under `site/`; it refuses, touching nothing, while a live edit is writing, or when the same lines were built on since. "Bring it back" is the same operation on the put-back. *Against:* `git revert` (B: it touches the whole commit, plan and records too, and fails on an unrelated dirty file); swapping the stage to the old render without changing the work (C: looks undone but the next build carries the change on).
- **The reveal (idea 3, chosen as the fourth):** a before/after opens on the old version, and as Claude starts talking the divider sweeps across to the new one, once (on its own after 1.8 s if nothing is said); the orb waits until the wipe has settled to point. Put it back wipes it back. Your own drag always wins; reduced motion starts in the middle. Chosen over the person-points-and-the-orb-nods idea (smaller, and mostly there as the lean) and sound (risks the voice pipeline: web audio isn't in the echo canceller's reference).
- **Fixed on the way:** the first decision's celebration (and the first hop after the hello) never played, because the actor took its first count for "already seen"; a new beat's anchor made the orb start home for a frame before the page measured it.

## Revised 2026-10-31: page changes
Pointing on before/afters stays deferred. Instead a page change can be shown on its live page, where the orb points with the machinery above (ADR-044).

## Revised 2026-10-31: polish
Combining presenter magic with page changes shown live, and the follow-ups both left open:
- **Keeping clear:** the orb and its dot never sit under your self-view, the captions' lane (a fixed band at the bottom, plus the captions themselves when they've moved to the top) or the stage chip (`avoidZones` in `OrbStage.tsx`). Home and a perch move to the nearest clear spot (`clearSpot`); a loop's dot moves round the loop from the logo spot to the nearest clear point (`loopRestF`), and the loop draws, laps and rewinds from there. The listening orb still stops where it is, then settles into the nearest clear margin, preferring your side: the page now reports the lines of text near the part it measures (`text` on `inloop:orb-geo`, up to 80), and the part it was on (with its underline) counts too. *Against:* moving the listening orb to a fixed margin (back to "steps aside"), and asking the page for a clear spot at the moment you speak (a round trip inside the half-second budget).
- **No blank flash:** a new page (a page change, a reload, a put-back) loads in a fresh frame underneath the one on screen, which stays until the new page says it has painted (`inloop:painted` from the stage client, or 400 ms after load for an image or PDF, 2.5 s at most), then fades out; a before/after or a board coming off the stage stays over the page the same way (`WorkFrames.tsx`, `shared/frame-stack.ts`). Live reloads now go through the app (`inloop:reload` with the scroll, restored with `inloop:scroll`) instead of the page reloading itself. *Against:* fading the new frame in over the old (Chromium doesn't paint a hidden frame until it shows: most of a second of blank in the first pass); a screenshot of the old page (cross-origin, so the window can't take one).
- **Put back and the plan:** the task a put-back change finished is marked `blocked` with a note, and the host hears one line saying so; "Bring it back" marks it done again (`put-back-tasks.ts`). Blocked rather than `todo`, because the builder would otherwise rebuild what the person just put back; blocked tasks wait for the person and come up in the next meeting.
- **Live changes** (ADR-044) get the same chip as a before/after: caption, Put it back and Why this changed.
- **Motion review (two passes):** a stale spotlight hole when the stage resized (the panel opening) now goes out at once and fades back once measured; the listening orb keeps a 10 px margin from words and underlines.

## Addendum, 2026-11-07: the ball stays a ball

The owner, trying a real meeting: "the clay blob becomes border outline", and "ensure 'claude' / host clay ball has movement". Pointing now keeps the clay ball whole: for a part the page measures as a loop or a line, the orb perches beside it (the `near` path) and the spotlight shows which part, instead of shrinking to the dot that draws round it. The drawing is one constant away (`POINT_BY_DRAWING` in `orb/actor.ts`), so it can come back as an option. The resting breath grew from about 2% to 4–6% with a small rise, so the ball reads as alive across the room. Claude's tile orb (`presence/option-1.css`) moves on its own while speaking (the tile is only fed your mic's level, so it used to sit still while Claude talked) and breathes while listening.
