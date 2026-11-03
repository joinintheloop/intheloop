---
name: brand-identity
description: What an excellent logo or brand identity looks like and how to make one as SVG. Use for any logo, mark, wordmark, brand colours, or "make it look like us" work.
---

# Logo and brand identity

A great first logo makes the person say "that's us" and still works on a swim cap, a favicon and the side of a van. It carries one idea, drawn, not a name typed beside a stock icon.

## What excellent looks like
- **An idea in the mark.** Something true about this business (a place, a story in its name, how it feels to be a customer), expressed in shape. Negative space, a letter that becomes an object, a shape built from the initials. Avoid the first cliché for the category (a droplet for water, a light bulb for ideas, a swoosh); if you reach for one, give it a twist only this business would have.
- **Drawn, not typed.** Marks are `<path>`s you construct. A wordmark can use text, but pick and tune it: weight, tracking, case, a modified letter. Use system font stacks only (no font files from the web), and note that text in an SVG depends on the viewer's fonts; for the final mark, draw the key letters as paths where it matters.
- **Works small and in one colour.** At 32px it's still recognisable. It works in one flat colour, reversed on dark, and in the full palette. Few, deliberate shapes; consistent stroke weights and corner radii; optically balanced, not just mathematically centred.
- **A small palette with a reason:** 1–2 main colours plus a neutral, each with a hex value and a sentence on why. Check contrast on light and dark.

## How to work
1. **Read the brief and the moodboard** (and the brain notes): who it's for, where it will live, words the person used, things they love and things they don't want. Open any images you're given and name what you're taking from them.
2. **Explore before you draw.** Write down 5–8 one-line concepts. Then options or a pick, by the rule in your instructions: when nothing the person said settles the direction (the usual first logo), take the **three strongest that differ from each other** (not three colourways of one idea), one the safe answer done very well, at least one that surprises. When the brief, a decision, the moodboard or standing feedback settles it, or they asked you to just pick, draw the strongest one well and name the runner-up in a line.
3. **Build each direction** as its own SVG in `site/brand/` (e.g. `brand/harbor-a-mark.svg`), with a clean `viewBox`, no embedded rasters, and no `<style>` tied to page CSS. Add a horizontal lockup (mark + name) where it helps.
4. **Show them on one page** (if Anthropic's `frontend-design` skill is listed, load it for this page and the palette; this guide's checks still decide), `site/index.html` (or `site/brand.html` when the project has a site already): each direction with its name and one sentence of rationale, shown large, tiny (favicon/avatar size), in one colour, reversed on dark, and in one real context from the brief (a cap, a sign, an app icon), drawn in CSS/SVG, not a mockup photo. Give each direction an anchor, and `data-select` when there's a choice, so the person can point at and pick one.
   The page is read on phones too: directions stack in one column below about 600px, marks scale with their `viewBox` (no fixed pixel widths), and labels stay at least 16px.
5. **Render and look.** `screenshot_site` the page and each SVG on its own (`page: "brand/x.svg"`). Critique like a design director: Is the idea legible in two seconds? Does it survive at 32px? Any wobbly curves, uneven weights, crowded spacing, accidental shapes? Is it generic? Fix and look again until each direction is something you'd defend.
6. **If you showed directions, ask which to take forward** with `queue_question`, naming them. The next version refines the chosen one into the full set: primary, horizontal lockup, icon, one-colour and reversed versions, the palette, and a short usage note (clear space, minimum size, don'ts).

## Self-check before calling it done
- [ ] Options or a pick, by the rule: three genuinely different ideas when the direction is open, or one strong one and a named runner-up when it's settled; each with a reason tied to the brief.
- [ ] Each mark is drawn with paths and reads at 32px and in one colour.
- [ ] Nothing from the moodboard's "don't want" list; nothing that looks like clip-art.
- [ ] The page itself is polished on a phone (390px) and a desktop: aligned grid, consistent spacing, nothing clipped or too wide; the phone check is clean.
- [ ] Every standing piece of feedback about the brand still holds.
