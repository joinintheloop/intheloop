# 138: A recap picture to share after a meeting

- **Status:** accepted
- **Date:** 2026-12-11
- **Ticket:** B31 (jackinthesandbox/intheloop#181)

## Context
NotebookLM spread partly on an output people wanted to post. A meeting in In the Loop ends on one card ("That's a wrap") with nothing to show anyone else. The ticket asks for a recap card (what changed, before and after, what was decided) saved as a picture, with the mark.

## Options
1. **Draw it in the renderer** (a canvas, or an HTML card turned into an image in the page). The WKWebView can't download, so the bytes still go through the shell, and text layout on a canvas is hand work.
2. **Render it as a page in the service**, through the screenshot path the before/afters already use (headless Chromium in dev, the Mac app's own WebKit when packaged), and let the shell save a copy.
3. **Ask the host to write the recap.** Reads well, but can claim more than happened, costs plan usage, and is slow at the end of a call.

## Choice
2, from records only.

- The words come from what the project already keeps: the builder's commits the meeting opened on (first sentence each), `decisions.md` and `feedback.md` items tagged with the meeting (`mtg=`). Nothing the model says goes on the card, so it can't overclaim. At most four lines a section.
- The picture is the page most of those commits touched: before the first of them, and as it is now (live edits made in the meeting included). A page that's new or unchanged shows once, as "Now".
- The card is 1280 wide, in the brand's paper, pine and amber, with the closed Open O (the meeting's done, as on the end screen) and the wordmark. It's kept at `.inloop/recaps/<meeting>.png` (gitignored) and made fresh on each click.
- The shell asks where to save a copy with its save sheet, Desktop first. A place the person picked needs no folder permission prompt, unlike writing to Downloads unasked. `INLOOP_SAVE_TO` names a folder instead for automated runs.
- The end screen's button is secondary, beside Back to home. When the meeting left nothing (no changes, decisions or next steps, and no page), it says so instead of saving an empty card.

## Consequences
- `recap:make` (service) and `recap:save` (shell) are new; the phone doesn't get the button yet.
- The picture is 1x (1280 px). The WebKit provider has no scale option; a 2x card needs one.
