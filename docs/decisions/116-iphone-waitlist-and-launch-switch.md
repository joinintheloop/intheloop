# 116: An iPhone waitlist beside the first one, and one switch for launch day

- **Status:** accepted
- **Date:** 2026-12-03
- **Works with:** ADR-114 (the site keeps a waitlist), ADR-115 (one brand, pieces that launch on their own), the privacy page (`web/privacy.html`)

## Context
The owner, 2026-12-03, getting In the Loop ready to launch: "waitlist for iPhone app (launch later)". In the Loop for iPhone joins meetings the Mac runs; it isn't on TestFlight or the App Store and has no date. Until now the home page showed the iPhone as if it were out ("Take the meeting on your phone"), and its needs list said "An iPhone, if you'd like one".

The one waitlist (ADR-114) is a D1 table keyed by email, for people whose computer In the Loop doesn't run on yet, and it already holds real sign-ups. The same review found two more things that weren't honest before launch: the Download button points at the releases of a repository that is still private, and the Chrome page's install steps name an npm package and a repository that don't exist yet.

## Options
**Where iPhone sign-ups go**
1. **A second table, `signups (email, wants, created_at)`, keyed by email and what they asked for** (chosen), with a view, `everyone`, that reads both tables as one list.
2. **A column on `waitlist`.** One table, but its key is the email, so someone on both lists would be one row; and `platform` is required, which an iPhone sign-up doesn't have. Changing the key means rebuilding the table, which isn't an additive change.
3. **A table per list** (`waitlist_iphone`). Simple, but every later list is another table and another query.

**Spam and abuse, at no cost**
1. **Keep ADR-114's guards, require the site's own origin, and cap new sign-ups at 500 a day** (chosen).
2. **Turnstile.** Free, but a third-party script and widget on the page, a site key to make in the dashboard and a secret to keep. ADR-114 kept it for when junk appears; none has.
3. **Rate limiting by IP address.** The privacy page promises no IP address is kept, and it needs another binding.

**How a person takes themselves off**
1. **A form on the privacy page that deletes the email from every list** (chosen), answering the same whether or not the email was there.
2. **Open an issue or reply to an email** (ADR-114). The repository is private until launch, and no email has been sent, so neither worked yet.

**The pre-launch state**
1. **One CSS switch per piece** (chosen): parts that only work after launch are marked `mac-out` or `chrome-out`, and what to do meanwhile `mac-soon` or `chrome-soon`; the two lines at the top of `web/styles.css` decide which show. Launch day is a one-line change per piece.
2. **Edit the pages on launch day.** Nothing to build, but it's several edits across pages on the busiest day.
3. **A redirect in the Worker for `/download`.** Moves the link, but the words around the button still need changing.

## Choice
- `POST /waitlist` takes `wants`: `computer` (the original list, with what they use, in `waitlist` as before), `iphone`, or `mac` (the download, until launch day), in `signups`. Asking twice keeps the first date. Nothing alters or drops `waitlist`; `schema.sql` is all `IF NOT EXISTS` and is applied once, after an export of the database.
- A POST must name this site as its origin (or, if a browser sends no origin, a referer on this site). The honeypot field and the 2 KB body cap stay. After 500 new sign-ups in a day, across every list, the form says to try tomorrow; the free plan's limits are far above that.
- `POST /waitlist/leave` deletes the email from both tables.
- Forms posted without JavaScript get a redirect to `/done.html`, whose `#left` and `#oops` say what happened.
- The home page has a section for In the Loop for iPhone, plainly "coming later" with no date, with its own sign-up. The privacy page lists all three lists and what each keeps.
- The launch switch is in `web/styles.css`, documented in `web/README.md` ("Launch day").

## Why
- The owner asked for a plain list to follow up with later (ADR-114); one row per email and thing asked for is that list, and the view keeps reading it one query.
- Every change is additive: old rows, the old form and the old way of reading the list keep working.
- Requiring the origin turns away scripts that post without one at no cost and with nothing added to the page. The daily cap bounds the damage of anything that gets past, without keeping anything about the person.

## What this costs
- Two tables to read instead of one; `everyone` covers it.
- The leave form lets anyone take any email off. The harm is someone missing one email; the alternative (an emailed link) needs a sender address the site doesn't have.
- A real sign-up surge past 500 a day would be turned away. Raise `DAILY_CAP` in `web/worker/index.js` if that ever happens.

Revisit when the domain and a sender address exist (a confirmation email, and a leave link in every email), or if junk sign-ups appear (Turnstile).
