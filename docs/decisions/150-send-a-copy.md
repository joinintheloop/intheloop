# 150: Send a copy: work leaves the app as one file that opens anywhere

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-022 (Google copies), ADR-065 (unreviewed starting points), ADR-084 (the Work view), ADR-138 (the recap picture)

## Context
The Work view can open, present and mark up what Claude made, but nothing in it gets the work to anyone else. A document or sheet can be copied to Google, if the person has connected Google in Claude. A website, a deck for people without Google, or an invitation page had no way out except finding `site/` in Finder, and a page sent from there arrives without its styles and pictures. The work ends when someone else sees it, so this was the biggest thing missing from the loop.

## Options
1. **Publish to the web** through the person's own hosting connector (#31). A real address, but it needs an account, some setup and a decision about who can see it. Still worth doing later.
2. **Host copies ourselves.** One click, and the app would then have a server, a cost, other people's private work on it, and abuse to deal with. The site says none of that exists.
3. **A file that carries everything with it, through the Mac's own share menu** (chosen). AirDrop, Mail and Messages are already there. Free, private, no account.

## Choice
Option 3: one button, **Send a copy**, beside Present in the Work view, with Send… (the share menu) and Save….

- `src/core/work/copy.ts` makes it. A page, deck or document becomes one HTML file with its styles, scripts, fonts and pictures inside. A page that links to others of the loop's becomes a zip of them all. A sheet, picture or PDF goes as it is.
- Only files under `site/` can be included, checked after links are followed, as the site's own server does. HTML comments are taken out: they're Claude's notes, not the reader's.
- A loop started from an unreviewed link keeps its rule in the copy: the policy goes before anything of the page's own, and files that could run something when opened (an SVG) go as a picture or not at all.
- Each copy gets its own folder, cleared after a day, because the share menu reads the file after the app has moved on.
- If a page loads code modules as it runs, a file can't bring them. The copy is still made, and the button says to check it first.

## What it costs
- It's a copy. A later change means sending it again, as with an attachment.
- Some phones preview an HTML attachment without running its scripts. Pages and documents read fine there; a deck shows best in a browser.
- The phone app doesn't have the button yet.
