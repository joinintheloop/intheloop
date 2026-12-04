# Site launch: design pass, 2026-12-03

The public site (`web/`), every page, read as a stranger at 390 (Chromium and WebKit) and 1440, scored on the rubric in `~/jack-os/standards/design.md` (pass: every criterion 4 or more, Nothing cut off and Phone layout at 5). Shots are in this folder: `before-*`, `option-b-*`, `round-1-*`, `round-2-*`, `after-*` (first screens as JPEG, and full home pages at 390 cut into columns side by side).

## Brief
- **For:** a stranger sent by a post or a friend, on a phone more often than not. Not only engineers.
- **Job:** understand what In the Loop is in one screen, see that the work is real, and leave an email for the piece they want (Mac download, another computer, iPhone), since nothing is downloadable yet.
- **Action:** the Mac waitlist before launch; Download for Mac after (one CSS line, `web/README.md`, Launch day).

## References
- **Linear's home page:** one plain promise, then the real product, large and legible, not a drawing of it. Taken: real screenshots of the meeting and the work, at a size you can read on desktop.
- **Things 3 (culturedcode.com/things):** calm paper ground, a single accent, generous space. Already the site's look (the Open O identity, ADR-060); kept.
- **Apple's "coming soon" product pages (e.g. Vision Pro before launch):** a coloured field that says plainly it's coming and has its own "notify me". Taken: the pine field for In the Loop for iPhone with its own sign-up.
- **Stripe's pricing page:** what you need, in pills, before the button. Kept from the existing Get it card.

## Round 0: before (origin/main, 68c1416)

`qa-gate`: **FAIL** (15 contrast failures: the moodboard's swatch labels and note caption, the Chrome mock's button, the starting points eyebrow). Warnings: the logo link under 44px, waitlist fields under 16px (iOS zooms on focus).

| Criterion | Score | Evidence |
|---|---|---|
| Hierarchy | 4 | Headline, lede, one button lead; the hero art drops below the fold at 390 but the action is clear. |
| Spacing and alignment | 4 | One spacing scale; the Get card's waitlist is tight under the buttons. |
| Nothing cut off | 2 | Nothing clipped, but the gate fails (contrast), which caps it at 2. |
| Type | 4 | Fraunces and Figtree on a scale; waitlist fields at 15.5px. |
| Colour and contrast | 3 | A chosen palette, but small text under AA in four places. |
| Phone layout | 4 | One column that reads well; no nav at all on a phone; fields zoom on iOS. |
| Real content | 3 | The work is only drawn (no screenshot of the app or of real work, #183); the iPhone shown as if it were out; roles that aren't the app's (Board meant what the app now calls Advisory panel). |
| Looks like a real business | 3 | Download goes to a private repository's releases (404 for anyone else); every GitHub link 404s; `starting-points.html` had no `noindex`. |
| Restraint | 4 | Calm; the share-sheet icons and moodboard are busy but earn it. |

## Hero: two options
- **A, the drawn meeting (kept).** The existing HTML hero: a farm stand's price list, the clay orb, the decision card closing the loop, animated (still under reduced motion). Readable at 390 because it's drawn for that width.
- **B, the real meeting screenshot.** `meeting-orb-decision` from `scripts/ui-shots.ts` in a window frame. More trust on desktop, but the decision card's words are about 7px at 390 and 11px at 1440: you can't read what the app is asking.

| Criterion | A | B |
|---|---|---|
| Hierarchy | 5 | 4 |
| Spacing and alignment | 4 | 4 |
| Nothing cut off | 5 | 5 |
| Type | 4 | 3 (the screenshot's text is too small to read) |
| Colour and contrast | 4 | 4 |
| Phone layout | 5 | 3 |
| Real content | 4 | 5 |
| Looks like a real business | 4 | 5 |
| Restraint | 4 | 5 |

**Pick: A in the hero, B's screenshot lower down, full width**, after "How a meeting works", where it's large enough to read at 1440 and captioned as the real app. B loses the first screen on a phone, which is where most visitors arrive. A third option, the promo video as the hero, was ruled out before building: 4 MB on the first screen and 16:9 at 390.

## Round 1: build
What changed: the iPhone waitlist section (pine field, "Coming later", no date, its own form); a Mac launch-day list and the launch switch (`mac-out`/`mac-soon`, `chrome-out`/`chrome-soon` at the top of `styles.css`); "What it makes between meetings" with real renders of three sample loops (#183); the roles from `src/core/project/role-info.ts`; the needs list without the iPhone; a "take me off" form on the privacy page and `done.html`; `noindex` on starting points; the contrast failures fixed; waitlist fields at 16px; the nav unified across pages; the built page's stale claims ("no server", the iPhone app) fixed.

Scored from the shots: Real content 4 (the samples are too small to read: three columns at 1440, thumbnails at 390), Phone layout 4 (no nav on a phone), Nothing cut off 2 (the new "Coming later" eyebrow failed contrast on pine). Everything else 4.

**Outside critique, round 1:** Codex (`codex exec --sandbox read-only`, the code, the copy and five screenshots). 23 findings.
- **Fixed:** hero and header said "Get it for Mac" but led to a waitlist (now "Join the Mac waitlist", straight to the form, before launch); no nav on phones (a short row: How it works, For Chrome, For iPhone); "Nothing leaves your computer" on the Chrome page contradicted the privacy page (Claude Code sends notes to Anthropic; now said); "Your work stays on your Mac" sharpened to what's kept and what's sent; "puts the next meeting on your calendar" (it opens your calendar with the details; now "you book the next meeting together"); "a chat window uses a sliver of what a paid plan can do" (unsupported; cut); "nothing else to pay for" with an API key (now says Anthropic bills a key by use); starting points' `inloop://` buttons hidden before launch with a waitlist link; the Chrome page's pre-launch note moved above the steps and its buttons switched; "Two minutes to set up" removed (not measured); h1 jumping to h3 (the lead paragraph is now the h2); a transcript for the video; the party sample's alt text; Worker: 413 and errors for plain form posts, D1 failures caught, a free edge rate limit.
- **Pushed back:** the headline and eyebrow (the owner's words, 2026-11-11); `noindex` (intentional until the flip, documented); "Instead of a chat that scrolls away" (the product's premise, the owner's framing); the moodboard looking dense (the owner asked for realistic examples, 2026-11-15); emailed proof before leaving a list (no sender exists; ADR-116); a separate atomic counter for the cap.

## Round 2
| Criterion | Score | Evidence |
|---|---|---|
| Hierarchy | 5 | One focal point per screen; the pre-launch action is one pine button that says what it does. |
| Spacing and alignment | 4 | The 1440 samples grid left a hole under the big Harbor shot (left column shorter than the right). |
| Nothing cut off | 5 | `qa-gate` pass on all 8 pages, 24 renders; nothing clipped. |
| Type | 4 | Scale holds; sample captions 16px. |
| Colour and contrast | 5 | Every text AA, including on pine; one accent for decisions only. |
| Phone layout | 4 | Phone nav in; samples at 390 crop the Harbor page to its sky (the 4:5 crop hid the button), and "Watch it work" was under 44px. |
| Real content | 5 | The real meeting at full width, three sample loops' real renders labelled as samples, roles and claims traced to the code. |
| Looks like a real business | 4 | Honest pre-launch state everywhere; the share image still said "Work with Claude" and an old nav. |
| Restraint | 4 | Calm; three "Tell me" buttons in one region. |

**Outside critique, round 2:** Codex again, on the round 2 screenshots and code (23 findings; a fresh Claude reviewer was blocked by the machine's agent cap, so Codex and my own read of every shot are the outside eyes).
- **Fixed:** header button straight to the Mac form, and a visible "On Windows or an older Mac?" link to that form from the hero; "Download it and use it" reads "When it's out, download it" before launch; the FAQ, built and setup pages no longer link to a private repository or promise a public backlog before launch; the Chrome privacy heading now names Claude Code; the privacy page says Cloudflare sees IP addresses to serve pages and slow floods, and isn't stored; "an earlier version is never lost" softened to "you can go back to an earlier version"; "only change files in one folder" made exact (its loop's folder); distinct errors for the edge limit (`slow`) and the daily cap (`busy`); refused plain form posts go to the done page instead of raw JSON; each waitlist form and email field has its own accessible name; a captions track for the video from the voiceover's own timings; "Two to try" became "Two to start from", and the starting points review card is labelled "In the app"; the samples grid at 1440 (Harbor full width, the other two side by side); the Harbor crop at 390 (3:5, the whole page).
- **Pushed back:** the headline and lede rewrite again; leave-without-proof and the counter again (ADR-116); `noindex` again; "Bring the Claude plan you already have" (the owner's approved line; the plans section and the needs list spell out the key); the loop metaphor in "How a meeting works" (it's the brand); the pricing card's width (a deliberate single focal card); simplifying the hero at 390 (it's drawn for that width; its small text is part of a picture, and the caption and decision card carry the meaning).

## Round 3
`qa-gate`: **pass**, 8 pages, 24 renders. One warning: the "What you use" select was 40px tall in WebKit (now 46px, as are every waitlist field and button).

| Criterion | Score | Evidence |
|---|---|---|
| Hierarchy | 5 | One focal point per screen at both widths; the pre-launch button is the only filled button in the hero. |
| Spacing and alignment | 5 | Samples: Harbor full width, guitar and party side by side, edges on one grid; one spacing scale throughout. |
| Nothing cut off | 5 | Gate clean; Harbor's whole page shows at 390 (3:5). |
| Type | 4 | Fraunces display and Figtree body on one scale, 16px+ body on a phone; the hero illustration's small text is part of a drawing. |
| Colour and contrast | 5 | Paper, pine and one amber for decisions; every text AA, including on the pine field. |
| Phone layout | 5 | A short nav row, 44px targets, 16px fields, one column; 1440 is its own composition (two-column hero, full-width meeting, side-by-side samples). |
| Real content | 5 | Real app screenshot and real renders of sample loops, labelled; roles, plans and numbers traced to the code and dated. |
| Looks like a real business | 4 | Honest pre-launch state, privacy page with a self-serve way off; no owner name or contact yet (the owner's call, #186). |
| Restraint | 4 | Calm; the moodboard is still the busiest block (kept: the owner asked for realistic pins). |

**Outside critique, round 3:** Codex, told what was already decided. 15 findings, all medium or low.
- **Fixed:** the other-computers select defaulted to Windows (now a required "What you use" with nothing chosen, so the list stays accurate); "Works today" on the plan cards read as "the app is out" (now "Supported"); the Chrome strip on the home page now says "Coming soon" before launch; forms promised one email while the privacy page allowed "a short follow-up" (the follow-up is gone; one email it is); the footer said screenshots "run on your Mac" (cut); "The Chrome extension collects nothing" (now: we receive nothing from it, and it has no analytics); after a successful sign-up, focus moves to the confirmation so keyboard and screen reader users don't lose their place; "You never have to read a wall of text" softened.
- **Pushed back:** a lede rewrite (third time; the owner's framing); visible labels on every email field (the placeholder plus a form heading and an accessible name carry it, and labels would double the forms' height); hiding the Chrome install steps before launch (the note above them says they won't work yet; the steps are the page's content); full-width samples at 390 (the phone frame is what says "fitted to a phone"); the plans heading (the owner's).

## Round 4
`qa-gate`: pass, one warning (WebKit still drew the native select at 40px; it's now drawn by the page at 46px). Scores unchanged from round 3. Codex: 7 findings, none about layout.
- **Fixed:** "read the code and build it yourself" before launch (now "build it from its public code", when it's out); the setup page's "Get In the Loop" and "Open In the Loop" before launch (a waitlist link and a note); the API key mentioned at the plan step instead of at the bottom; captions on by default; "never shared" (now "never sold or shared. Cloudflare stores it for us."); the no-JavaScript error page links back to each list and to taking yourself off.
- **Pushed back:** an email already on a list hearing "too many sign-ups" once the 500-a-day cap is hit (only on a day that's already far past real traffic).

## Round 5
`qa-gate`: pass, no warnings. Codex: 8 findings, all copy.
- **Fixed:** "Not on an Apple silicon Mac?" left out Apple silicon on an older macOS (now "On Windows, an Intel Mac or an older macOS?"); the sign-in step says API key users skip it; the privacy page says Hugging Face and GitHub see your IP address when they serve the downloads; "people who will never open a terminal" (the setup needs one; now "people who don't want to work in a terminal"); the install command now wraps on a phone instead of scrolling out of sight; the FAQ's waitlist link goes straight to the other-computers form.
- **Pushed back:** the video playing muted when it comes into view (the owner asked for that, 2026-11-15; captions are on by default); the party sample's alt text (it already describes both the plan and the budget).

## Round 6 (last)
`qa-gate`: pass, no warnings, 8 pages, 24 renders. My read of every shot at both widths found nothing left to fix in layout, spacing or type. Codex: 8 findings, all one-line wording.
- **Fixed:** the Chrome strip before launch reads "Coming soon. Point at your page…"; the "You're the board" line says what the AI takes on; the cost answer names the API key and its bill; the privacy page's search description no longer says "collects nothing".
- **Pushed back:** "the next meeting is already booked" (it is: the app books it; the calendar entry is the extra step); a filled hidden field on the leave form answering "done" (browsers don't fill a field marked `autocomplete="off"` and hidden; and the Worker is already live); the daily-cap wording on the no-JavaScript page; the plans intro (the owner's).

Stopping here: rounds 4 to 6 found only wording, each round less than the one before, and the rubric was already at the bar from round 3.

## Final scores
| Criterion | Score |
|---|---|
| Hierarchy | 5 |
| Spacing and alignment | 5 |
| Nothing cut off | 5 |
| Type | 4 |
| Colour and contrast | 5 |
| Phone layout | 5 |
| Real content | 5 |
| Looks like a real business | 4 |
| Restraint | 4 |

Pass: every criterion 4 or more, Nothing cut off and Phone layout at 5. What keeps the two 4s from 5: Type (the hero drawing's small text) and Looks like a real business (no owner's name or contact on the site yet: the owner's call, #186, and a contact address needs the domain).
