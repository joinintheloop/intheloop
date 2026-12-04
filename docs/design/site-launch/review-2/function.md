# Function, tested on the live site, 2026-12-03

Playwright (Chromium and WebKit), against https://joinintheloop.com. Test addresses were `review2-*@example.com` and `review3-*@example.com`, each removed with the site's own "Take me off" form and checked gone in D1 (a read of those rows only).

## Waitlist forms

| Test | Before | After |
|---|---|---|
| Mac form, good email, with JavaScript | "Got it…", focus moves to the message, row stored | same |
| Same email again | "Got it…", still one row, first date kept | same |
| Bad email (`not-an-email`) | the browser stops it, nothing posted | same |
| Bad email past the browser (`bad@x`) | "That email doesn't look right…" | same |
| Other computers, no "What you use" | the browser stops it | same |
| Other computers, Windows | stored as `windows` | same |
| iPhone form | stored as `iphone` | same |
| **Any form without JavaScript** | **blank page, 405** (Cloudflare's assets answered the page-load POST) | `/done` "You're on the list." |
| Bad email without JavaScript | blank 405 | `/done#oops` "That didn't go through." |
| Take me off, with JavaScript | "Done. That email is on none of our lists now." | same, rows gone |
| Take me off, without JavaScript | blank 405 | `/done#left` "You're off the list.", row gone |

Fix: `run_worker_first` in `web/wrangler.jsonc` (#233), with a test.

## Keyboard, screen reader basics, motion
- Tab order on the home page at 1440 follows the page: skip link, logo, nav, waitlist button, hero links, Chrome strip, the video's own controls, the transcript, links, each form's field and button, every FAQ question. Every stop has a visible ring.
- Every form and field has an accessible name; status messages are `role="status"`; after a sign-up focus moves to the answer.
- Contrast: `qa-gate` finds no failures on any page.
- Reduced motion: no running animations, and the video doesn't autoplay. Captions are on by default (English track, `showing`), and a transcript sits under the video.

## Weight and speed, home page at 390 (phone Chromium, 1.6 Mbps, 150 ms, CPU ×4)

| | Before | After |
|---|---|---|
| Transferred on load | 4,503 KB | 335 KB |
| Load event | 23.8 s | 2.1 s |
| Largest contentful paint | 1.34 s (the lede) | 0.76 s |

The promo video (4.2 MB, 2,400 px down) downloaded on the first screen despite `preload="metadata"`. Now `preload="none"` until the section is near (#238). Other pages: Chrome 325 KB, starting points 356 KB, privacy 154 KB, all with LCP under 0.7 s.

## Gates, live, after the fixes
- `qa-gate`: pass, 10 pages (home, Chrome, setup, built, starting points, privacy, done and its two states, 404), 30 renders (Chromium 390, WebKit 390, 1440), no failures, no warnings. (Before: same pages pass except that `/no-such-page` reports its 404 status, which is right.)
- `copy-check web`: 0 errors.
- `npm run check` through `local-status run`: 1,620 tests pass.

## Not verified
- A real iPhone and real Safari on a Mac: WebKit in Playwright only.
- VoiceOver itself: names, roles and focus order were checked, not spoken output.
- A real slow network: throttled Chromium only.
