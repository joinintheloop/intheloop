# Chrome Web Store listing

What goes in the developer dashboard, kept here so it is reviewed like code. Upload the zip from
`node tools/pack.mjs`. After the first upload the dashboard shows the item's ID: put it in
`STORE_EXTENSION_ID` in `server/channel.mjs` and publish the npm package again, or the store's
copy can't reach a session.

## Listing

- **Name:** In the Loop for Chrome
- **Summary (132 characters at most):** Point at anything on your site and tell Claude Code what
  should change. Your feedback goes to the terminal session doing the work.
- **Category:** Developer Tools
- **Language:** English

**Description**

Point at it. Say it.

In the Loop for Chrome is a side panel for people who build with Claude Code. Open your site,
press Point, click the thing that's wrong, and say what should change. Your note goes straight to
the Claude Code session in your terminal, with the element and a screenshot. Claude makes the
change, tells you in the panel, and the page reloads.

- Pin as many things as you like, then send them together.
- On a React or Vue dev build, each pin says which file and line made the element.
- Claude's replies and permission prompts show in the panel, so you can stay on the page.
- Each change comes with a before and after picture of the page, and Undo puts the files back.
- Several terminals open? The panel remembers which project each site belongs to.
- The panel talks only to a small server on your own computer, which hands your note to your
  Claude Code session. Claude Code sends it to Anthropic, as it does anything you type there. No
  account, no analytics.
- Free and open source (MIT).

You also need the `loop` command, which starts Claude Code so the panel can reach it:
npm install -g intheloop

In the Loop for Chrome is the smallest piece of In the Loop, an open source way to work with AI by
seeing the work and reacting to it.

## Privacy tab

- **Single purpose:** Send what the person points at on a web page, with their note, to the
  Claude Code session running on their own computer.
- **`sidePanel`:** the extension's whole interface is a side panel.
- **`scripting`:** injects the picker into the current tab when the person presses Point, so they
  can choose an element. After they click one, it reads which source file and line the page's
  own development build says made that element (React or Vue dev data), so the note can name
  it. On sites the person has pointed at, a small recorder notes the page's console errors and
  failed requests in the page itself, read only when they send pins, and a phone-width picture is
  taken by framing the page at 390 pixels for a moment. All scripts are in the package.
- **`tabs`:** reads the current tab's address to remember which project a site belongs to, and
  takes the screenshot that goes with a pin.
- **`storage`:** remembers which session each site was last sent to. Stored locally.
- **Host permission (`<all_urls>`):** the person can point at any page they are building or
  reviewing (localhost, a preview deploy, a live site), and the screenshot needs access to that
  page. Nothing runs on a site until they press Point there. The extension also calls
  `http://127.0.0.1:47100-47119` to find sessions on their computer.
- **Microphone (asked at runtime, not a manifest permission):** when the person holds ⌥ in a
  note, the panel uses Chrome's own speech recognition to write what they say into the note. Chrome
  does it on the computer when it has the language, otherwise with its own speech service. The
  extension receives only the text, and only while the key is held.
- **Remote code:** none. Every script is in the package.
- **Data use:** declare **website content** (the text and HTML of what the person points at, the
  source file and line a development build gives for it, the page's console errors and failed
  requests, and screenshots of the page at its own width and a phone's) and **web history** (the address of the page they are on). Google asks
  for this even when data is handled locally. Both are handled only while the person is pointing at
  a page or sending a note, and only to pass them to the server on 127.0.0.1 that their own Claude Code session
  started, and from there into that session. Claude Code then sends them to Anthropic as the
  person's own request, like anything typed there. The developer receives none of it and runs no
  server. Certify: not sold, not used for unrelated purposes, not used for creditworthiness.
- **Privacy policy URL:** the site's privacy page (it has a section for the extension).

## Pictures

1280×800, the page beside the panel in a 1280×800 window as Chrome shows them (the page 889 wide,
the panel 390), on the demo page. In the monorepo, `npx tsx scripts/light-smoke.ts --store`, then
`npx tsx scripts/light-store-shots.ts`; they are in `docs/design/chrome-store/`, each at 1280×800
for the store and at 2x (`@2x`, 2560×1600) for the README, the site and posts, with the tile.
Make them again after any change to the panel.

1. One element pointed at on the page and the note being typed.
2. Two pins numbered on the page, listed in the panel.
3. Claude's reply after the change, the page updated, the before and after pictures and Undo.
4. A permission prompt in the panel with Allow and Not now.
5. The empty panel: "Point at it. Say it." and the three steps.

Small promo tile 440×280 (`tile-440x280.png`): the Open O on the deep green, "Point at it. Say
it."

The 30-second clip of point, say, change (`media/point-say-change.mp4`, 1280×800, for the README,
the site's hero and posts): `npx tsx scripts/light-smoke.ts --clip`, then
`npx tsx scripts/light-store-shots.ts --clip` (needs ffmpeg).

## Review notes

`<all_urls>` and `scripting` together get a slower, manual review (days to a couple of weeks).
Submit before any launch date is set. If the review asks for a narrower permission, the fallback
is `activeTab` plus optional host permissions asked per site.
