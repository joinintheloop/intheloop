# 140: In the Loop for Chrome points by region and selected text, and hears a held ⌥

- **Status:** accepted
- **Date:** 2026-12-11
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-136 (what the page already knows)

## Context
Ticket #192 (B42): "Drag a region, select text, and hold a key to say the note aloud (the app's voice pipeline is Mac-only; Chrome's own speech recognition first)." A click pins one element, but a note is often about an area ("this whole block is crowded") or about some words ("say loaves here"), and typing every note is slower than saying it.

## Options
Region and text, while Point is on, every press is the picker's:
1. **A modifier for each** (⌥-drag for text, plain drag for a region): more to learn and say.
2. **Drag draws a region; text is selected before Point** (chosen). A press that moves more than 6 px draws a dashed box; one that doesn't is a click, as before. Text the person selected on the page is what they mean when they then press Point (or the shortcut), so the note opens on those words.

Where to listen:
1. **In the page** (the picker): the microphone prompt names the site, is asked again on every site, and claude.ai's artifact frames don't allow the microphone at all.
2. **In the side panel** (chosen): one permission for the extension, on every page. A side panel can't show Chrome's permission prompt, so the first hold opens a small extension window (`mic.html`) that asks once.

Which recognizer:
1. **The Mac app's pipeline:** Mac-only, and `light/` imports nothing from `src/`.
2. **Chrome's Web Speech API** (chosen), on this computer when Chrome has the language (`processLocally`, Chrome 139 and later; the language pack install is asked for in the background), else Chrome's speech service.

## Choice
Hold ⌥ (Option) on its own for a quarter of a second, in the note on the page or in the panel's composer. The panel listens with interim results and sends the words back as they come; they land after whatever was typed. Letting go stops it and keeps the last words. ⌥ with another key is a typed character and is left alone. The note's border turns amber while listening.

A region is kept in page coordinates, so it scrolls with the page; text pins follow their range. Claude gets `Selected text: "…"` and `Inside: <p>` for text, and `Region`, `Covers: …` (up to eight things mostly inside it) and its box for a region; a region over the whole page names no element.

## Why
- No new permission: the microphone is asked at runtime, not in the manifest.
- Point's one gesture stays the same; drag and selection are what people already do on a page.
- Revisit if Chrome's server fallback matters to someone (an "on this computer only" switch), or when the Mac app's voice pipeline can serve the panel.
