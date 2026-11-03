# 080: Each loop has a picture Claude draws (and you can change)

- **Status:** accepted
- **Date:** 2026-11-01

## Context
Every loop showed its first letter on a green square: on the iPhone's Loops tab and Today, and in the Mac's sidebar. The owner, with a screenshot of the Loops tab: "Loops have letter in green square. Especially on mobile. Help me have Claude build the visual for each as they are building. Can update over time. Mix of loops visual and the project. More customizable." The Harbor Swim School mockup he liked showed the project's own logo in that spot.

## Options and choices
**Who makes it.** (A) A deterministic generator (colour plus a symbol picked by keywords): free, but generic. (B) Fold it into the builder's session: no extra call, but the builder works only in `site/`, runs only after meetings, and a stray picture task would compete with the person's work. (C) One short turn of a small model, no tools, JSON out, as moodboard sorting does (`claudeModel`, a new `visual` trace role). **C**, on `models.visual` = Sonnet 5.5: on the same three loops Sonnet's drawings matched their own descriptions better than Haiku's (Haiku described crumb holes and a loaf in a bag that weren't drawn). Haiku is one config change away.

**What Claude makes.** Three ideas as SVG, 64 × 64, from an allowlist of shapes and attributes, plus a three-colour palette. Claude draws without a background; the app puts it on the field colour, so the person's colour pick recolours it (ink flips to white or near-black if contrast would drop under 3:1). SVG is treated as untrusted (the loop's words and moodboard could carry an injection): `svg.ts` parses it and writes it out again from what it understood, and anything outside the list fails the whole idea. No `<text>`, no links, no `url()` but local gradients.

**When.** When a loop is made (or first listed, for older loops); after a meeting (the kickoff fills in the goal and charter, and the person may have asked in the meeting); after a build (a logo may now exist; the newest `site/brand/*.svg` or `logo*.svg` is passed in and Claude is told to use it). An automatic redraw needs the loop's words or logo to have changed, and either the last drawing was from before it had a goal or is over twelve hours old. Never over a kept picture or the person's choice. A request ("more blue") is never held back.

**Customising, in one place.** Click the picture on the Mac's hero, or tap it on the iPhone's loop page: Claude's three ideas, six colours, "Draw again" with what to change, your own emoji or photo, Keep this picture (a lock), and Back to Claude's. In a meeting, saying so calls the host's `change_loop_picture`, which records the request; it's drawn after the meeting.

**The phone.** iOS has no safe SVG renderer short of a web view per card. (A) A WKWebView per tile: heavy, and runs a browser for an icon. (B) Send SVG and draw a subset natively: a second renderer to keep in step. (C) Rasterise on the Mac, a 160 px JPEG (about 5 KB), with the app's existing headless renderer (the Mac app's offscreen WebKit, else Chromium) and `sips`. **C.** Without a JPEG (an older Mac, a raster failure, a Home snapshot over Connect's size limit) the phone draws the pattern below from the same numbers as the Mac.

**The stand-in.** Before Claude's first drawing: the loop's colour (one of six, by the window's old name hash) with the Open O large in a corner, its break turned to the middle and the amber dot in it.

## Data model
ADDITIVE. Files in `<project>/.inloop/visual/` (gitignored, app-owned). `ProjectSummary.visual` and the phone's `LoopSummary.visual` are optional; new methods `visual:get` and `visual:set`, capability `visual`. PROTOCOL stays 2; older phones ignore the field, older Macs send none.

## Cost
On the plan, one turn per drawing (about 30 s, roughly 3k tokens in, 3–4k out). A loop typically gets two or three in its life plus any the person asks for. At API prices (people on an API key) that is a few cents a drawing; the trace records the SDK's estimate. No cloud cost: rasterising is local.

## Revisit when
People ask for animated or larger art; or the small model gets good enough to make Haiku the default.
