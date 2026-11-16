# 114: The site keeps a waitlist, and nothing else

- **Status:** accepted
- **Date:** 2026-11-15
- **Works with:** ADR-062 (open source), the privacy page (`web/privacy.html`)

## Context
The app needs an Apple silicon Mac on macOS 14. The owner, reviewing the site through Loupe on 2026-11-15, asked for a "waitlist for non-mac, older mac, etc.", and when asked where the emails should go: "on cloudflare, yes add line … goal will just be a list of emails for later follow-up, not heavy marketing".

Until now the site was files only (an assets-only Worker) and the privacy page said "What we collect: nothing". A waitlist is the first server code and the first personal data the project holds.

## Options
1. **A form on the page, stored on Cloudflare** (chosen). Stays on the site, free, and the list is ours to read and delete from. Costs: code to keep, and a privacy promise to keep true.
2. **An "email me" link.** No storage and no code, but it opens a mail app and fewer people finish.
3. **A form service or newsletter tool** (Buttondown, Google Forms). Quick, but a third party holds the list, most add tracking, and it reads as marketing.

## Choice
1.
- `web/worker/index.js` runs only for requests that match no file. `POST /waitlist` stores the email (lowercased), the platform chosen (Windows, an Intel Mac, an older macOS, something else) and the date. No IP address, no cookie.
- Storage is D1 (`intheloop-waitlist`), one table, the email as its key, so asking twice is one row. D1 over KV because this is writes (`standards/free-tier.md`).
- It accepts the site's own form only (a cross-site POST names its Origin and is refused), a hidden field catches programs that fill in everything, and the body is capped at 2 KB.
- The form says what is kept in one line and links to a new section of the privacy page, which also says how to be taken off (an issue or a reply; one `delete`).
- Reading and deleting are `wrangler d1 execute` commands in `web/README.md`. No admin page.

## Why
- The owner chose it, for a plain list to follow up with later.
- Free: static files stay unmetered, and Workers and D1 are on the free plan, which stops serving at its limits instead of charging.
- Keeping no IP address means there is no rate limit per person. A flood would hit the free plan's daily ceiling (100,000 requests) and stop.

Revisit if the list is ever used for more than "it runs on your computer now" (the privacy page changes first), or if junk sign-ups appear (add Turnstile).
