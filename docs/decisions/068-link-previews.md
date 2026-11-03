# 068: Link previews on the moodboards

- **Status:** accepted
- **Date:** 2026-11-01

## Context
A link pin was text: its host and title on a strip of paper. The owner: "If saving a link, use the preview image like it was shared in chat." Links come from five places (the window, the phone's add, the share sheet through the inbox, Claude's sort, a kickoff drop), and older boards hold links with no picture. Nothing in `src/core` fetched web pages, and a fetch the Mac makes on a URL someone shared is a server-side request into the Mac's own network if it isn't fenced.

## Options
1. **Read the card tags on the Mac, after the pin lands** (one GET of the page, one of its `og:image`), stored on the board like any picture. Pro: every path gets it, the phone and Claude see the same file, works offline afterwards. Con: the Mac fetches strangers' URLs, so it needs an SSRF fence.
2. **The phone's LinkPresentation (`LPMetadataProvider`) at save time.** Pro: Apple's own preview, no fetching on the Mac. Con: only share-sheet and phone saves get one; Mac drops, Claude's pins and older links don't.
3. **Load the page in a hidden WebKit view.** Pro: sees pages that build their tags with scripts. Con: runs strangers' scripts with cookies; heavy; the card tags are in the HTML for nearly every site that has them.

## Choice
Option 1. `unfurl.ts` reads the page (8 s, first 1.5 MB, three redirects, no cookies, never a script) and its picture (5 MB, sniffed as JPEG, PNG, GIF or WebP; never SVG). Every address a name resolves to is checked inside the socket's own lookup, on every hop, so a name can't pass the check and connect elsewhere; loopback, private, link-local (cloud metadata), CGNAT, multicast and reserved ranges, and IPv4 inside IPv6, are refused. The agent is Safari's with `facebookexternalhit/1.1 Facebot Twitterbot/1.0` on the end, as iMessage sends: some sites only put their card tags in for those.

The picture is the link's `asset` (a link had none, except when the share sheet sent one, which stays). `preview` (ADDITIVE, optional) holds when it was tried, the site, the description, the picture's size and any error: one try per pin. `LinkPreviews` reads two at a time in the background; a board's opening queues four of its unread links, so older boards fill as they're looked at. Adding never waits.

The card (Mac and phone, `shared/link-card.ts`): a landscape picture at 1.91:1, a square or tall one at its own shape (no taller than 4:5), a small one (an icon) on a tinted tile, and no picture the tile with the site's initial in Fraunces; then the title in two lines and the host, small.

## Why
Every path and every old link gets the same card, and the phone needs nothing new to show it. Revisit if many saved sites turn out to need scripts for their tags (then option 2 on the phone as a first try), or if reading strangers' pages on the Mac becomes a worry (a setting to turn it off).
