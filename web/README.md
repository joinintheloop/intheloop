# The public site

Hand-written pages in the app's own look (the Open O identity, `brand/`): `index.html`, `chrome.html`, `starting-points.html`, `setup.html`, `privacy.html`, `built.html`, `done.html`, `404.html`. No framework and no build step.

- **Preview:** `python3 -m http.server -d web 8791`, then open http://127.0.0.1:8791. The waitlist forms need the Worker, so they only work deployed (or under `npx wrangler dev`).
- **Deploy:** `web/deploy.sh` (Cloudflare: static assets plus the waitlist Worker, free). It needs `npx wrangler login` once on this Mac.
- **The video** isn't in this repo. `deploy.sh` copies it into `web/media/` (gitignored) from the private companion repo or `$SITE_MEDIA`.
- **The pictures of work** on the home page (`assets/work/`) are the app's own renders of three sample loops, made for the promo video (`intheloop-private/launch/video`, "Remake it"): `scripts/ui-shots.ts` for the meeting, `scripts/work-shots.ts` for the work. The page says they're samples; keep it that way.
- **Until launch** every page carries `noindex` and `robots.txt` disallows everything; `docs/PUBLIC-RELEASE.md` says when to lift both.
- `open-o.css` and `assets/*.svg` are drawn by `brand/tools/openo.py`; don't edit them by hand.

## The waitlists
The site's only server code is `worker/index.js` (ADR-114, ADR-116). It stores an email, what the person asked to hear about, and the date in the D1 database `intheloop-waitlist` (free tier; tables in `worker/schema.sql`). No IP address, no cookie.

| List | Form | Stored in |
|---|---|---|
| The Mac download, before launch day | home page, "Get it" (`wants=mac`) | `signups` |
| Another computer (Windows, Intel Mac, older macOS) | home page, "Get it" (`wants=computer`, `on=…`) | `waitlist` |
| In the Loop for iPhone | home page, "For iPhone" (`wants=iphone`) | `signups` |

- **Read everyone:** `npx wrangler d1 execute intheloop-waitlist --remote --command "select * from everyone order by created_at"`. One list: add `where wants = 'iphone'`.
- **Take someone off:** they can do it themselves on the privacy page (`POST /waitlist/leave` deletes the email from every list). By hand: `... --command "delete from waitlist where email = 'x@y.z'; delete from signups where email = 'x@y.z'"`.
- **Back up first:** `npx wrangler d1 export intheloop-waitlist --remote --output <file>` before any schema change, and keep the file outside the repo (it holds real emails).
- **Schema changes are additive only:** `IF NOT EXISTS`, new tables or nullable columns; never drop or rebuild `waitlist`. Apply with `npx wrangler d1 execute intheloop-waitlist --remote --file worker/schema.sql`.
- **Abuse:** POSTs must come from the site's own pages, a hidden field catches form-filling programs, bodies are capped at 2 KB, and after `DAILY_CAP` (500) new sign-ups in a day the forms say to try tomorrow. Tests: `test/site-waitlist.test.ts`.
- **Without JavaScript** a form posts as a page load, which Cloudflare's assets would answer with a blank 405; `run_worker_first` in `wrangler.jsonc` sends `/waitlist` to the Worker first.
- The privacy page says what is kept; change both together.

## Launch day
Each piece has one switch, at the top of `styles.css`. Before launch, the parts that only work once a piece is public (its download, its install links, its code on GitHub) are marked `mac-out` or `chrome-out` and hidden; what to do meanwhile is marked `mac-soon` or `chrome-soon` and shown.

- **The Mac app** (after the GitHub release exists and the repository is public): change `.mac-out { display: none !important; }` to `.mac-soon { display: none !important; }`. The home page then shows Download for Mac and See the code, and the footers show Security and GitHub; the "download isn't out yet" sign-up goes away. Then email the `mac` list.
- **In the Loop for Chrome** (after `npm publish` and the `joinintheloop/chrome` repository): change `.chrome-out` to `.chrome-soon` the same way.
- **Announcing the site:** remove the `noindex` line from every page and set `robots.txt` to allow (`docs/PUBLIC-RELEASE.md`, The flip). Once there's a domain, make `og:image` an absolute address on it (`https://<domain>/assets/og.jpg`) on each page: link previews need one.
- **Links that name a repository** say `jackinthesandbox/…` today. If the code moves to another owner on flip day (`docs/FLIP.md`), change them in the same PR; the starting points (`starting-points.html`, `inloop-grocery-list` and `inloop-event-finder`) are created new on that day, so GitHub has no redirect for them. `test/site-pages.test.ts` fails on any GitHub or `inloop://` link that isn't behind a switch.
- **The share image** shows the pre-launch button; re-render it after the switch: `local-status lock -- node scripts/site-og.mjs web web/assets/og.jpg`.
- Then `web/deploy.sh`.
