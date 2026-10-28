---
name: site-quality
description: Design and build standards for the project's static site. Use before making any change under site/.
---

# Site quality

## Build
- Static HTML, CSS and vanilla JS only: no frameworks, no build step, no CDN dependencies. It has to open straight from `site/index.html`.
- Semantic HTML (`header`, `main`, `section`, `nav`, `footer`), one `h1`, and headings in order.
- CSS custom properties for colors, spacing and type on `:root`. One stylesheet (`site/styles.css`) once there's more than a few rules.
- Mobile first: it must read well at 375px wide with no horizontal scroll, then scale up with `min-width` media queries.
- Every image has `alt` text. Text contrast is at least 4.5:1. Links and buttons look interactive and have visible focus states.

## Design
- One clear message per section. Lead with what the visitor most needs.
- A restrained palette (2–3 colors plus neutrals) and at most 2 typefaces (system fonts are fine).
- Generous whitespace: consistent spacing steps, not ad-hoc pixel values.
- Real-sounding copy from the brief in plan.md. Never lorem ipsum. If you don't know a fact (prices, hours, address), use a clearly marked placeholder like `[hours]` and queue a question.

## Verify
After each change, call `screenshot_site` (mobile and desktop) and compare the result against the feedback item or task that asked for it. If it doesn't match, fix it, or say exactly what's still off.
