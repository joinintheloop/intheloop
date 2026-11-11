# 112: On stage, buttons and links work with a plain click; a click on the work still points

- **Status:** accepted
- **Date:** 2026-11-10
- **Amends:** the pointing model of #20 / M16 (a click points, ⌘-click uses the page)

## Context
With work on stage, every click pointed, and using the page took ⌘-click. In the owner's meeting on Nov 10 the host said "Do you want to try the servings stepper and the review screen yourself?"; he then spent over a minute on a page whose buttons didn't respond, and left. His question afterwards: "the 'clicks' require cmd + click to work: is that the best way?"

## Options
- **A (chosen). What you click decides.** A plain click on a button, link or field uses it, as on any page. A plain click on anything else (a heading, a paragraph, a picture) points. ⌥-click points at a button or link without pressing it; ⌘-click still uses whatever is under it.
- B. Keep ⌘-click, teach it harder (a bigger hint).
- C. Flip the default: clicks use the page, a Point mode is switched on to point.

## Why A
- It's what the page looks like it does. A button that doesn't press reads as broken, whatever a hint says.
- Pointing loses nothing people use: you talk about a section, a heading, a picture, far more than about a button, and ⌥-click still reaches those.
- C makes pointing, the thing that makes a meeting about the work, a mode to find.

## Consequences
- The cursor is the usual pointer over buttons and links, the text cursor in fields, and the pointing ring's cursor elsewhere; no hover ring previews over something a click would press.
- The first-point hint reads "Talk about it. Buttons still work". The "⌘-click to open it / press it" hints are gone.
- A click on a link now follows it when the person may only have meant to mention it. The stage's back button returns.
- `data-select` choices are unchanged.
