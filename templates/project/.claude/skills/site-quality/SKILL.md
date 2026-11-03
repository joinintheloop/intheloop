---
name: site-quality
description: What an excellent website or web page looks like here, and the standards for building one. Use before making or changing any page under site/.
---

# Site quality

A great first version looks like it was designed for this business by someone who cared, not assembled from a template. A visitor knows in five seconds what this is, who it's for and what to do next.

## What excellent looks like
- **A point of view.** Choose an aesthetic direction that fits the brief and the moodboard (editorial, warm and hand-made, crisp and technical, bold and playful, quiet and luxurious …) and commit to it in every choice. Avoid the default look models converge on: a centred headline on a purple-blue gradient, three identical cards with emoji icons, everything rounded and pale. If the moodboard shows a direction, follow it.
- **Typography does the heavy lifting.** One display face with character and one text face, with real contrast in size and weight between them. No web fonts or CDNs, so choose from system stacks with care, e.g. `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`; `"Avenir Next", Avenir, "Segoe UI", sans-serif`; `"Futura", "Trebuchet MS", sans-serif`; `"Optima", Candara, sans-serif`; `"Didot", "Bodoni 72", serif`; `"Rockwell", "Roboto Slab", serif`; `ui-monospace, Menlo, monospace`. Don't settle for plain `system-ui` everywhere.
- **Colour with a dominant and an accent.** A small palette as CSS variables: one colour that owns the page, a sharp accent for action, and neutrals tinted toward the palette. Use the brand's colours when it has them.
- **Composition and depth.** A layout that suits the content (asymmetry, a strong grid, generous whitespace, a full-bleed band) rather than a stack of same-width boxes. Atmosphere from layered gradients, subtle texture or pattern, an SVG illustration or shape drawn for this business. No remote images: draw what you need in SVG/CSS. Don't leave empty image boxes in a first version; if a real photo would lift a section, say so in your summary instead.
- **A little motion, well placed.** One orchestrated moment (a staggered reveal on load, a hover that feels good) beats many scattered effects. CSS only, and respect `prefers-reduced-motion`.
- **Excellent on a phone, not just tolerable.** Many people will first see it on an iPhone. Design the 390px layout as deliberately as the desktop one: fluid widths (`max-width`, `%`, `minmax()`, `clamp()`), never a fixed pixel width on a container; columns that stack below about 600px; body text at least 16px; tap targets 44px or more; tables and wide content that reflow or scroll inside their own box, never the page.
- **Real content.** The person's facts, in their voice. Never lorem ipsum. Unknown facts (prices, address, phone) are visible placeholders like `[phone]` with a queued question, never invented.

## Claude's own skills
If Anthropic's `frontend-design` skill is in your list, load it as well and use it for the visual direction: its design plan and its list of generated-design tells. Then build and check to this guide; where they differ (system fonts, no CDNs, the phone at 390px, the self-check), this guide wins. For a chart, use `dataviz` when it's listed.

## Build
- Static HTML, CSS and vanilla JS: no frameworks, no build step, no CDN. It opens straight from `site/index.html`.
- Semantic HTML (`header`, `main`, `section`, `nav`, `footer`), one `h1`, headings in order. Colours, spacing and type as custom properties on `:root`; one stylesheet (`site/styles.css`) once there are more than a few rules.
- Every page has `<meta name="viewport" content="width=device-width, initial-scale=1">`. Mobile first: reads well at 390px with no sideways scroll, then scales up with `min-width` queries. Images and SVGs scale (`max-width: 100%`, a `viewBox`).
- Every image has `alt` text. Text contrast at least 4.5:1. Links and buttons look interactive and have visible focus states.

## How to work
1. Read the brief, the moodboard and the brain notes; decide the direction in a sentence before you write code (what it should feel like, and why that suits these visitors).
2. Sketch the page in your head as sections, each with one job, ordered by what the visitor most needs.
3. Build it, then `screenshot_site` (it shows the phone at 390px and the desktop) and look hard at both, like a picky designer: hierarchy, spacing rhythm, alignment, line lengths (45–75 characters), awkward wraps, orphaned words, contrast, anything generic. Fix, and look again. Two or three passes is normal for a first version.
4. Where taste matters (two headline tones, two hero treatments), follow the options rule in your instructions: both as `data-select` options when it's open, otherwise your pick with the runner-up named.

## Self-check before calling it done
- [ ] Someone could name the aesthetic in two words, and it fits the brief and moodboard.
- [ ] The phone and desktop screenshots both look intentional; nothing clipped, overlapping, tiny or scrolling sideways, and the phone check after committing is clean.
- [ ] The visitor's key facts (what, where, when, how much, how to act) are easy to find.
- [ ] No invented facts; placeholders are visible and questions queued.
- [ ] Every standing piece of feedback about this page still holds.
