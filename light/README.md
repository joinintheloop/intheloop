# In the Loop for Chrome

Point at anything on your site and tell Claude Code what should change. In the Loop for Chrome
is a side panel that sends what you point at to the Claude Code session doing the work. The work
stays in your terminal; you stay on the page.

[![Thirty seconds of In the Loop for Chrome: point at a button and a headline, say what should change, allow the edit, and the page reloads changed. Click to play.](media/point-say-change.jpg)](media/point-say-change.mp4)

It is the smallest piece of [In the Loop](https://github.com/joinintheloop): see the work, react
to it. If you like working this way, the Mac app does the same thing as a short voice meeting.

Free and open source (MIT). The panel talks only to a small server on 127.0.0.1 that Claude Code
starts. That server hands your note, what you pointed at and the screenshot to your Claude Code
session, and Claude Code sends them to Anthropic, as it does anything you type there. Nothing goes
to us: no account, no analytics.

## Install

You need Chrome, Node 20 or newer, and a recent [Claude Code](https://claude.com/claude-code) (checked on 2.1.326)
on a Mac or Linux.

1. **The command.**

   ```sh
   npm install -g intheloop
   ```

   This adds one command, `loop`.
2. **The extension, once.** Run `loop extension`: it prints the extension's folder. Open
   `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, pick that folder, and
   pin In the Loop to the toolbar. (A Chrome Web Store listing is on the way; this step goes away
   when it is approved.)

## Use it

1. **Start Claude Code with `loop`** in your project's folder, where you would have typed
   `claude`. Every argument goes to `claude`, so `loop --continue` picks your last conversation
   back up. Claude Code shows "WARNING: Loading development channels" each time; choose "I am
   using this for local development". `loop` says so before it appears, the first three times.
   [Why it shows](#limits-today).
2. **Open your site in Chrome and click the In the Loop icon.** The panel finds the session and
   shows its folder's name.
3. **Press Point, click something, say what should change.** Drag to pin a region instead, or
   select some text first and then press Point to pin those words. Hold ⌥ in a note to say it
   aloud (Chrome turns it into text, on your computer when it can; it asks for the microphone
   once). ↵ pins it (pin as many as you like), ⌘↵ sends at once. Or type a note with no pin. Claude makes the change, tells you in the
   panel, and the page reloads. If it can't reload (the reload box is off, or pins are waiting to
   be sent), the reply says to reload. Under the reply are the page before and after, and Undo.

`demo/index.html` is a page to try it on. `loop help` lists the other commands (`sessions`,
`send`, `extension`, `review`, `later`).

## How it works

```
Chrome                                   your computer
┌──────────┬───────────┐   127.0.0.1    ┌────────────────────┐  stdio (MCP)  ┌─────────────┐
│ the page │ side      │ ─────────────▶ │ server/channel.mjs │ ────────────▶ │ Claude Code │
│ picker.js│ panel     │ ◀───────────── │ one per session    │ ◀──────────── │ in terminal │
└──────────┴───────────┘  replies (SSE) └────────────────────┘  reply tool   └─────────────┘
```

- **`bin/loop`** starts `claude` with the channel server registered for that one run
  (`--mcp-config` and `--dangerously-load-development-channels server:loop`). Nothing is written
  into the project, and Claude sessions started without `loop` never start the server.
- **Busy or idle.** For the same run, `--settings` adds three hooks (prompt submitted, turn
  stopped, idle) that run `bin/hook.mjs`. It tells the session's server which event happened, and
  nothing else, so the panel shows when Claude is working, also on work you started in the
  terminal. It also allows the session's own reply tool, so Claude's first reply to the panel
  doesn't wait on a permission prompt. Your own settings and hooks are left as they are.
- **`server/channel.mjs`** is a Claude Code [channel](https://code.claude.com/docs/en/channels):
  an MCP server that can push a message into a running session. It takes the first free port
  from 47100 to 47119, so each terminal has its own. No dependencies.
- **`extension/`** is the side panel and the picker. The panel looks for sessions on those ports
  and remembers which project each site was last sent to, so with several terminals open the
  right one is already selected.
- **What Claude gets** for each pin: your note, the element (tag, text, a CSS selector, size,
  key styles), the page address, and a screenshot with the pin numbered on it, saved to a
  temporary file that is removed when the session ends (a note sent as Later keeps its picture in
  `~/.intheloop/later/` until you remove it or it ages out).
- **What the page already knows.** With pins, the page's console errors and failed requests
  since it loaded go too (up to ten of each, counted, marked as page data), and a second
  screenshot of the same page 390 pixels wide, with the pins drawn where they land there. The
  panel says what goes before you send. The errors come from a small recorder
  (`extension/recorder.js`) that keeps them in the page's own memory and sends nothing; it starts
  when you press Point, and from then on it is registered for that site so that after a reload it
  sees everything from the first line. Failed requests from before it started still come from the
  browser's own resource timing. The phone picture is the page's address in a 390-wide frame over
  the page for a moment (sandboxed, so the page can't move the tab). Framing runs the page's
  scripts again, so it is taken only of a dev server on your computer (localhost, 127.0.0.1,
  `.local`, `.test`), never a live site; a site that refuses to be framed goes without it.
- **Which file.** On a dev build that says where an element comes from, the pin carries the file
  and line too (`src/Hero.jsx:5`), so Claude starts there instead of searching. It reads React's
  dev data (React 16 to 19), Vue 3's component file, and `data-source` or `data-inspector-*`
  attributes that some build plugins add. For React 19 it reads the page's own source map from
  the same server to find the line. On Next.js, for server components and webpack's modules, it
  asks the dev server, the way Next's own error overlay does. A production build has none of
  this, and the pin goes without.
- **Before, after and Undo.** Under Claude's reply the panel shows the page before your
  feedback and after the change, the files it changed, and Undo, which puts exactly those files
  back and tells Claude. It needs git. When Claude starts on your feedback, the server records the
  project's files as a git tree, using a throwaway index (never your branch, index or stash), and
  again when Claude replies. Files git ignores aren't recorded, and Undo won't run if one of the
  files changed again since. The two pictures stay on your computer, in the session's temporary
  folder; Claude isn't sent them.
- **Permission prompts** from Claude Code show in the panel with Allow and Not now; the
  terminal's own prompt stays live, and whichever answer comes first counts.

## The morning review

At the first `loop` of the day, In the Loop reads the Claude Code sessions in that folder since
the last review (and in its git worktrees under `.claude/worktrees/`), in the background, and
writes one page of what went wrong: a tool that failed and was retried, a permission you
refused or a rule stopped, a turn you interrupted, a correction ("no, I meant…"), and Undo in
the panel. Each item has the prompt it happened under and a proposed CLAUDE.md line or test.
When proposals wait, the panel says so under the top bar; Open shows the page.

- **Keep** adds the line under "From the morning review" in the project's CLAUDE.md, or, for a
  test, asks the session to write it. **Adjust** lets you change it first. **Undo** drops a
  proposal, or takes back one you kept (the line comes out again; for a test, Claude is told).
- The proposals come from one `claude -p` call on your own plan, only when something went
  wrong, with no tools and nothing saved as a session. What it sees: the prompts and errors
  listed on the page, and your CLAUDE.md.
- The page is also kept as Markdown, at `~/.intheloop/reviews/<folder>/<date>.md`.
- `loop review` writes one now (`--since 24h` to choose the window, `--no-claude` for the list
  without proposals). `loop review off` stops the one at the first start of the day, and
  `loop review on` brings it back.

## Later

Press **Later** instead of Send (⌘⇧↵) and the note waits in a queue for that folder instead of
going to Claude now. It runs on its own once the session has sat idle for 10 minutes, one at a
time, while you're away; the bar under the top bar says how many wait and when the next starts.
Open it to run one now, remove one, or turn running on its own off.

- **Only edits inside the folder run unattended.** Before each tool call, a hook checks it while
  a Later item runs: reading and editing files in the project, and a short list of commands that
  only read (`ls`, `grep`, `git status`, `git diff`…), go ahead. Anything else waits for your
  click, in the terminal or with Allow in the panel: a file outside the folder, an install, the
  network, a file git ignores (it can't be checkpointed), a file that decides what runs
  (`package.json`, git hooks, `.claude/`), and anything that runs the project's own code, such
  as `npm test` or `git commit`, since the item may have written that code. Claude is told the
  same rule with the item.
- **A checkpoint before and after.** In the Loop keeps the project's files as two commits on a
  private ref, `refs/intheloop/later/<id>/before` and `…/after`, never on your branch, index or
  stash. Without git, nothing runs on its own; Run now still works.
- **Before and after for each.** The page as it was when you queued it, and as it is once it ran
  (taken when the panel is on that page; See it opens it), what changed, and Undo, which puts
  exactly those files back from the checkpoint, even after the session has ended.
- **Your plan's week.** The queue stops at 80% of your plan's weekly usage on ordinary days. In
  the 24 hours before the weekly reset, usage you don't spend expires, so it keeps going, item
  after item, until 5% of the week is left. `loop later floor <n>` changes what it leaves.
  The weekly figure comes from Claude Code's status line: `loop` puts a small status line in
  front of yours that keeps the reading and then runs your own one unchanged
  (`LOOP_STATUSLINE=off` leaves the status line alone; the queue then goes by idle time alone).
  On an API key there is no weekly window, and the queue goes by idle time alone.
- `loop later` lists the queue; `loop later off` and `loop later on` stop and restart running
  on its own. The queue is kept in `~/.intheloop/later/<folder>/`, so it outlives the session.

## Who can talk to your session

The server listens on this computer only. A request that names an Origin must name this
extension's; a request with no Origin must carry an `x-loop` header, which a web page can't send
to another site without a preflight that names its Origin. So a page you visit can't post
feedback into your session. Programs you run on your computer can, as they can already type into
your terminal.

Page text travels with a pin (the element's text and HTML, and the file and line a dev build
gives). Claude is told that only the lines marked "Note" are yours and the rest is data from the
page.

## Limits today

- The warning at startup: channels are a research preview in Claude Code, and
  `--dangerously-load-development-channels` is how Claude Code loads one that isn't on
  Anthropic's approved list. The warning can't be turned off for such a channel. The flag's name
  is Claude Code's; what it loads is the one server in this repository (`server/`,
  about 800 lines, no dependencies). The flag and the protocol may change.
- At startup Claude Code prints "server:loop · no MCP server configured with that name" under
  the channel notice. It is wrong: the channel is on, as the line above it says.
- A session has to be started with `loop`; a terminal that's already running can't be joined
  (quit it and run `loop --continue`).
- Feedback sent while Claude is working waits for the end of that turn. The panel says so.
- The picker can't run on `chrome://` pages or the Chrome Web Store.
- No Windows yet (the command is a shell script).

## Working on it

- `npm test`: the server, with the test playing Claude Code.
- `node tools/pack.mjs`: the zip for the Chrome Web Store, in `dist/`.
- `STORE.md`: the store listing's text and the reason for each permission.

In the monorepo this folder is `light/` (it imports nothing from the app and has no
dependencies), the server's test is `test/light-channel.test.ts`, and
`npx tsx scripts/light-smoke.ts` drives the extension in a real Chromium end to end with
screenshots in `scratch/lightshots/`. `node light/tools/export.mjs <dir>` cuts the standalone
repository.
