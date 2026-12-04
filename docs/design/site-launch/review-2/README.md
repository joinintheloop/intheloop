# Site launch: the independent review, 2026-12-03

A second reviewer with no stake in the first pass (`../scores.md`) read the live site (https://joinintheloop.com) as three readers, tested every form live, and fixed what it found. Scores were written from the shots before reading `../scores.md`, then compared.

Shots: `before-*` are the live site before these fixes, `after-*` after, at 390 (WebKit) and 1440 (Chromium): each page's first screen (`-top`), plus the strips where something changed. The full set, every page at both widths in both engines and cut into strips, was read top to bottom.

## Scores, before the fixes

Rubric: `~/jack-os/standards/design.md`. H hierarchy, S spacing, C nothing cut off, T type, Co colour and contrast, P phone layout, R real content, B looks like a real business, Re restraint.

| Page | H | S | C | T | Co | P | R | B | Re | Earlier pass |
|---|---|---|---|---|---|---|---|---|---|---|
| Home | 5 | 4 | 5 | 5 | 5 | 4 | 3 | 4 | 3 | all 4 or 5 |
| Chrome | 4 | 5 | 5 | 5 | 5 | 5 | 3 | 4 | 4 | not scored per page |
| Setup | 5 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 5 | |
| How it was built | 4 | 5 | 5 | 5 | 4 | 5 | 4 | 4 | 5 | |
| Starting points | 5 | 5 | 5 | 5 | 5 | 5 | 3 | 5 | 4 | |
| Privacy | 4 | 5 | 5 | 5 | 4 | 5 | 3 | 5 | 5 | |
| Done, 404 | 5 | 3 | 4 | 5 | 4 | 4 | 5 | 4 | 5 | |

Evidence for the low ones:
- **Home, Real content 3:** the 40th party's phone render shows "[party start time, suggested 1pm]", an unfilled template line in a marketing image; "Free and open source" stated flat in the hero and footer while the code is private and nothing downloads.
- **Home, Restraint 3 and Phone 4:** 14,100 px tall at 390, thirteen sections. The big line under the hero repeated the hero's first sentence. The real meeting screenshot is unreadable at 390 (kept: its caption carries it).
- **Chrome, Real content 3:** `npm install -g intheloop` shown live while the name is unclaimed on npm; "say what should change" for a panel you type into; the header button "How it works" sat beside the nav item "How it works".
- **Starting points, Real content 3:** the event finder sample said "Events near Madison", Dane County Farmers' Market, Capitol Square, Picnic Point, Vilas Park.
- **Privacy, Real content 3:** didn't say the meeting's look-ups search the web by default (#215), nor link previews, ideas from past work, Copy to Google or Brain notes, all of which the README lists.
- **Done and 404, Spacing 3:** the footer ends halfway down the window with a band of page colour under it.

**Where I disagree with the earlier pass:** it scored Real content 5 and called the site done. The words and claims were close, but it never posted a form without JavaScript in a real browser (broken live: a blank 405), it kept the npm command visible on the argument that a note said it wouldn't work, and it missed the Wisconsin sample and the template line in a sample image. Its layout, type and colour scores I agree with.

## Three readers

### (a) Doesn't code, on a phone, from a 20-second video
1. **What it is, in 10 seconds: yes.** "Work with AI in meetings, not chat." and "A Mac app for big things that take more than one sitting" land on the first screen, with one green button.
2. **Does it run on my computer: mostly.** "A Mac app" is in the lede; Apple silicon and macOS 14 only appear far down (needs list, FAQ). The "On Windows or an older Mac?" link in the fine print is the only early hint. Acceptable.
3. **What to do: clear.** "Join the Mac waitlist" is the only filled button.
4. **Jargon:** "Claude Code" in the strip right under the hero, "host", "OpenAI-compatible model", "Ollama or LM Studio" in the plans section. The Chrome strip says who it's for ("Already build with Claude Code?"), so a non-coder skips it.
5. **Length:** thirteen sections. Every one has a job, but moodboards and roles are second-meeting ideas for this reader. Left in place (the owner asked for them); the repeated line under the hero is cut.

### (b) Hiring manager, three minutes on a laptop
1. **Polish: yes.** Its own identity (Fraunces and Figtree, pine and one amber), a drawn meeting that animates the decision, real renders of sample work, a real screenshot of the app. Passes next to Linear or Things.
2. **Weakest thing on the page:** the "[party start time, suggested 1pm]" line in a sample image. It reads as a bug in the product. (Filed as #235. The brackets turned out to be the plan's own way of marking open items, so it wasn't changed here.)
3. **"How it was built" is the best page for this reader** and it's only linked from the footer and the FAQ. Left as is: the home page's job is the waitlist.
4. **No name or contact anywhere** (the owner's call, #186). This reader will look for one.
5. **Numbers on the built page** were a day stale (112 decision records; there are 113).

### (c) The skeptic
1. **"Free and open source"** while the repository is private and nothing downloads. Fixed: "open source at launch" until the switch.
2. **The Chrome install command** for a package name anyone could register. Fixed: hidden until published; claiming the name is on the owner's list (#234).
3. **The privacy page** left out the web look-ups (on by default) and four other things the README lists. Fixed (#215).
4. **"Say it"** on the Chrome page: there's no voice in the extension. The lede and steps now say type; the headline stays.
5. **Dark patterns: none found.** Every form says what's kept, one email is promised and nothing pre-ticked; the leave form works without proof (a known trade, ADR-116). The video autoplays muted only when on screen and not under reduced motion.

Checked and true: Claude Pro or Max and an Anthropic key (README, setup); the meeting host can be Gemini, an OpenAI-compatible server, Ollama or LM Studio (`src/core/hosts.ts`, `openai-compat.ts`); on-device speech (`requiresOnDeviceRecognition = true`); the six roles and the three step sizes (`role-info.ts`); 33 eval cases; Apple silicon and macOS 14; the Firebase relay only for Connect.

## Wisconsin
- **Event finder (starting points):** re-set to no named town ("Events near you", Market Square, Lakeside and Riverside parks, a farmers' market with no county) in `examples/starting-points/event-finder`, which becomes the public starting point on flip day, and both pictures re-rendered from it.
- **Swim school:** the site's words never named a place. The deck's title slide in the promo video says "on the Milwaukee lakefront" (`sample-harbor/site/launch.slides.md`). That folder was in use by the video agent, so it is ticket #235 (with the party plan's template line), not changed here.
- The other samples were already in Portland (the 40th, the bakery on Alberta Street).

## After the fixes (second look, every page again at 390 and 1440, both engines)

| Page | H | S | C | T | Co | P | R | B | Re |
|---|---|---|---|---|---|---|---|---|---|
| Home | 5 | 4 | 5 | 5 | 5 | 4 | 4 | 4 | 4 |
| Chrome | 5 | 5 | 5 | 5 | 5 | 5 | 5 | 4 | 4 |
| Setup | 5 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 5 |
| How it was built | 4 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 5 |
| Starting points | 5 | 5 | 5 | 5 | 5 | 5 | 5 | 5 | 4 |
| Privacy | 4 | 5 | 5 | 5 | 4 | 5 | 5 | 5 | 5 |
| Done, 404 | 5 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 5 |

Every page passes the bar (all 4 or more; Nothing cut off 5). Home's Phone layout stays at 4: the page is long (about 14,000 px at 390), the real meeting screenshot can't be read at that width, and the three sample phones sit at two thirds of the width on the left. None is broken, and each was a call the owner or the first pass made on purpose; they're the next things to look at. The second look found nothing new to fix, so there was no third.

## What changed
- #233: forms without JavaScript work (`run_worker_first`); privacy names the web look-ups and four other things that leave the Mac (#215); "open source" only "at launch" until the switch; the Chrome install command hidden until the npm name is held; "type" on the Chrome page; every GitHub and `inloop://` link behind its own piece's switch, tested with a tag walker; 113 decision records; the line under the hero no longer repeats it. Codex's five findings fixed.
- #237: the event finder sample names no town, both its pictures re-rendered; short pages end on the footer's colour; the featured starting point's reviewed hash updated.
- #238: the video loads only near its section (4.5 MB to 335 KB on a phone's first screen).
- Filed: #234 (claim the npm name; the owner's to do), #235 (Milwaukee in the swim school deck and video; the party plan's brackets).

## Function, live
See `function.md`.

## Round 3, 2026-12-04: the reader findings left open

Asked for after round 2: fix what a non-coder or a hiring reader would still hit. Shots: `round3-*` (live, after the deploy).

| Item | Before | After |
|---|---|---|
| Swim school place | deck title slide "on the Milwaukee lakefront", shown in the between-meetings short and the site video | "on the Tacoma waterfront" (intheloop-private#17); harbor-deck retaken with `shoot.mjs`, between-meetings remade with `make.mjs` (`check --strict`: ok; text median 54 px, smallest 34 px). The site's own harbor pictures never showed the place, so they didn't change. The site video still shows the old slide: #240 says what a remake needs |
| Party sample image | "[party start time, suggested 1pm]" on screen | the plan's rain plan, cropped from a fresh `work-shots` render of the unchanged sample |
| Mac requirement | only in the needs list and FAQ | under the first button, 597 px down at 390 and in the first screen at 1440 |
| Jargon | "Already build with Claude Code?", "host", "OpenAI-compatible", "Ollama" | "For developers" leads the Chrome strip; plan cards say Gemini or a model on your Mac "can lead your meetings", Claude "still does the work"; exact servers in a "Which models?" disclosure |
| Route to "How it was built" | footer and one FAQ answer | a strip before the questions |
| Home height at 390 | 14,060 px | 13,443 px live (13,393 local) |
| Sample loops at 390 | 219 px wide, words at 56% of real size | 338 px, about 87% |
| Meeting screenshot at 390 | 350 px, its question unreadable | caption quotes the question; the picture opens full size |
| Built page counts | exact numbers, one already stale | floors a test checks against the repo ("over 1,400" tests: 1,499 declared, 1,621 run; "more than 30" eval cases: 33; "more than 110" decision records: 113) |

Where the 617 px came from: square sample windows, the moodboard in three rows of two, the drawn iPhone left out on phones (it repeats the hero's farm stand), and two type steps. Added back: the requirement line, the built strip, the disclosure. Nothing Jack asked for was cut. Further cuts would mean collapsing the roles or the moodboard behind a tap, which hides the point of those sections; left as they are.

### Scores, round 3 (390 Chromium and WebKit, 1440)

| Page | H | S | C | T | Co | P | R | B | Re |
|---|---|---|---|---|---|---|---|---|---|
| Home | 5 | 5 | 5 | 5 | 5 | 5 | 5 | 5 | 4 |
| How it was built | 4 | 5 | 5 | 5 | 4 | 5 | 5 | 4 | 5 |

Home Phone layout to 5: samples and the meeting read on a phone, the requirement is in the first screen, nothing sideways. Restraint stays 4: still thirteen sections. Other pages unchanged since round 2.

Gates, live: `qa-gate` pass (10 pages, 30 renders, 0 failures, 0 warnings); `copy-check web` 0 errors; `npm run check` 1,621 tests. Home at 390 on throttled phone Chromium: 336 KB, load 2.2 s, LCP 0.89 s.

Codex, one pass on the diff (#241): 7 findings. Fixed: the "run the meetings" overstatement (now "lead"), eval cases counted only with `case.json`, "more than" tested strictly, a visible chevron on the disclosure, the screenshot link no longer overriding the image's description. Partly: tests now counted in nested folders, but not through Vitest's executed count (too slow for a page test; the static count errs low, the safe side for a floor). Pushed back: square windows crop the samples (each is a window onto a longer page, as the old 3:5 pictures were).
