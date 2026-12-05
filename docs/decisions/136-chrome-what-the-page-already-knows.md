# 136: In the Loop for Chrome sends what the page already knows

- **Status:** accepted
- **Date:** 2026-12-05
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-133 (which file)

## Context
Ticket #198 (B48): "Attach console errors and failed requests since the last reload to a pin, and a phone-width screenshot beside the desktop one." When something looks broken, the page has usually already said why in its console or network tab, and Claude otherwise has to ask or guess. A layout note is often about the phone view, which a desktop screenshot doesn't show.

## Options
For the errors:
1. **`chrome.debugger`** (DevTools protocol): complete, but a new permission, and Chrome shows a "started debugging this browser" bar on the tab the whole time.
2. **`webRequest`** for failed requests: a new permission, and still nothing for console errors.
3. **A small recorder in the page's own world** (chosen): wraps `console.error`, `fetch` and `XMLHttpRequest`, listens for uncaught errors and rejections, and keeps a short list in the page's memory. No new permission (`scripting` and the host permission already cover it).

For the phone picture:
1. **`chrome.debugger` device emulation:** the real thing, with the same bar and permission.
2. **Resize the window:** moves the person's window around.
3. **Frame the page's address 390 wide over the page for a moment** (chosen) and cut it out of the tab's capture, drawing the pins where their selectors land there.

## Choice
The recorder starts when Point is pressed on a site, and from then on is registered for that host at `document_start` (the last 40 hosts), so after a reload it sees everything from the first line. Failed requests from before it ran come from the browser's resource timing. It sends nothing; the panel reads it only when pins are sent, and the composer says what goes ("Goes with it: 1 console error, 1 failed request and a phone-width picture"). The extension's own lookups (source maps, Next's stack-frame endpoint) are left out.

The phone frame is sandboxed without top navigation, and taken only of a dev server on this computer (localhost, 127.x, `.local`, `.test`): framing loads the page again and runs its scripts with the same cookies, which is fine on a dev server and not on a live or signed-in site. Claude is told the frame loaded the page afresh, and when the pins weren't found there.

## Why
- No new permission and no debugging bar, which keeps the store review and the person's trust as they are.
- "Nothing runs on a site until you point there" stays true.
- Revisit if the phone picture is wanted for preview deploys (an opt-in per site), or if a missed early error turns out to matter before the first reload.
