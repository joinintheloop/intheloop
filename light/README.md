# Loupe

Point at anything on your site and tell Claude Code what should change. Loupe is a Chrome side
panel that sends what you point at to the Claude Code session doing the work. The work stays in
your terminal; you stay on the page.

Loupe is In the Loop's light version (ADR-113): the same idea, see the work and react to it,
for people who already work in Claude Code. The name is a working name.

## Try it

1. **Load the extension, once.** Open `chrome://extensions`, turn on Developer mode, choose
   **Load unpacked**, and pick `light/extension`. Pin Loupe to the toolbar.
2. **Start Claude Code with Loupe on,** in your project's folder:

   ```sh
   node /path/to/intheloop/light/bin/loupe.mjs          # or: loupe --continue
   ```

   Every argument goes to `claude`. Claude Code shows a warning about development channels each
   time; choose "I am using this for local development".
3. **Open your site or artifact in Chrome and click the Loupe icon.** The panel finds the session
   and shows its folder's name.
4. **Press Point, click something, say what should change.** ↵ pins it (pin as many as you like),
   ⌘↵ sends at once. Or type a note with no pin. Claude makes the change, tells you in the panel,
   and the page reloads.

`light/demo/index.html` is a page to try it on.

## How it works

```
Chrome                                   your Mac
┌──────────┬───────────┐   127.0.0.1    ┌────────────────────┐  stdio (MCP)  ┌─────────────┐
│ the page │ side      │ ─────────────▶ │ server/channel.mjs │ ────────────▶ │ Claude Code │
│ picker.js│ panel     │ ◀───────────── │ one per session    │ ◀──────────── │ in terminal │
└──────────┴───────────┘  replies (SSE) └────────────────────┘  reply tool   └─────────────┘
```

- **`bin/loupe.mjs`** starts `claude` with the channel server registered for that one run
  (`--mcp-config` and `--dangerously-load-development-channels server:loupe`). Nothing is written
  into the project, and other Claude sessions don't start the server.
- **`server/channel.mjs`** is a Claude Code [channel](https://code.claude.com/docs/en/channels):
  an MCP server that can push a message into a running session. It takes the first free port
  from 47100 to 47119, so each terminal has its own. No dependencies.
- **`extension/`** is the side panel and the picker. The panel looks for sessions on those ports
  and remembers which project each site was last sent to, so with several terminals open the
  right one is already selected.
- **What Claude gets** for each pin: your note, the element (tag, text, a CSS selector, size,
  key styles), the page address, and a screenshot with the pin numbered on it, saved to a
  temporary file that is removed when the session ends.
- **Permission prompts** from Claude Code show in the panel with Allow and Not now; the terminal's
  own prompt stays live, and whichever answer comes first counts.

## Who can talk to your session

The server listens on this Mac only. A request that names an Origin must name this extension's;
a request with no Origin must carry an `x-loupe` header, which a web page can't send to another
site without a preflight that names its Origin. So a page you visit can't post feedback into your
session. Programs you run on your Mac can, as they can already type into your terminal.

Page text travels with a pin (the element's text and HTML). Claude is told that only the lines
marked "Note" are yours and the rest is data from the page.

## Checks

- `npx vitest run test/light-channel.test.ts`: the server, with the test playing Claude Code.
- `npx tsx scripts/light-smoke.ts`: the extension in a real Chromium, end to end, with
  screenshots in `scratch/lightshots/`. Free. It needs Playwright's full Chromium
  (`npx playwright install chromium`), or `LOUPE_CHROMIUM=<path to one>`.

## Limits today

- Channels are a research preview in Claude Code: the flag and the protocol may change, and the
  warning at startup can't be turned off for a channel that isn't on Anthropic's list.
- At startup Claude Code prints "server:loupe · no MCP server configured with that name" under
  the channel notice. It is wrong: the channel is on, as the line above it says.
- A session has to be started with `loupe`; a terminal that's already running can't be joined
  (quit it and run `loupe --continue`).
- Feedback sent while Claude is working waits for the end of that turn.
- The picker can't run on `chrome://` pages or the Chrome Web Store.
