# 133: In the Loop for Chrome says which file, from the page's own dev build

- **Status:** accepted
- **Date:** 2026-12-04
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-115 (launchable pieces)

## Context
Pointing at a page and sending it to Claude Code is common now (`docs/brain/research/2026-11-16-point-and-tell-tools.md`). Claude still has to search the code for the element by its text and classes, which is slow and sometimes wrong. A dev build knows where each element was written: React 16 to 18 keep `_debugSource` on the fiber, React 19 keeps a `_debugStack` whose frames point into the served module, Vue 3 keeps the component's `__file`, and some build plugins write `data-source` or `data-inspector-*` attributes. Ticket #188 (B38) is one of the three things the launch plan says must be built before the Show HN.

## Options
1. **Read it in the picker.** The picker runs in Chrome's isolated world, which sees the page's DOM but not the properties React and Vue put on elements. Attributes only.
2. **A main-world script at Point time,** injected with the picker. It would sit in the page for as long as the person points, where the page could see and call it.
3. **One function run in the page's world for each pin** (chosen). The picker marks the clicked element, the panel runs `findSource` (`light/extension/source.js`) with `chrome.scripting.executeScript({ world: 'MAIN' })` on that frame, the function takes the mark off and returns plain data. Nothing stays in the page.
4. **A build plugin** that writes `data-source` everywhere. Exact, but each person would have to install and configure it; it is read when present.

## Choice
Option 3, with the attributes of option 4 read first when a project has them. React 19's stack frames are positions in the served code, so the function reads the module's source map (inline or a `.map` file, same origin only, 1.5 s timeout) and maps the frame back to the original file and line. In a bundle every frame has the bundle's address, so frames that map into `node_modules` are skipped, and if the element was made inside a library component the answer is the nearest owner whose JSX is in the site's code. The server makes a full path relative to the session's folder, and Claude's instructions say to start from the `Source:` line.

## Why
- No new permission: `scripting` and the host permission already cover a main-world call, and the function ships in the package (the store's "remote code: none" still holds).
- A production build has none of this data, so live sites behave as before.
- What the page says is still page data: Claude is told only the "Note" lines are the person's, and a page that lies about its source can only send Claude to the wrong file of its own project.
- Revisit when React or Vue change what their dev builds keep (React 19 already moved it once), or when the store asks why a main-world script runs.

## Amendment, 2026-12-04: Next.js server components (#249)
On Next.js, React's stack for a server component's element points into a server chunk (`.next/…` under Turbopack, `webpack-internal:///(rsc)/…` under webpack) that the page can't fetch or map, so the pin got no file (Turbopack) or no line (webpack). `findSource` now sends a stack's Next frames to the dev server's `POST <basePath>/__nextjs_original-stack-frames`, the endpoint Next's own error overlay uses, and takes each frame's original file and line from the answer. Options weighed: map the chunk ourselves (the page can't read server files), ask the person to add a build plugin (option 4 above, still read first when present), or the endpoint (chosen: nothing to install, and Next does the mapping with the same maps it uses for its overlay). The endpoint is internal to Next and could change; any failure (not Next, a 404, non-JSON, a 1.2 s timeout) stops further asks for that pin and falls back to the old answer, the module without a line. The timeout keeps the whole lookup inside the panel's 3 seconds. Measured on Next 16.5: `docs/design/249/README.md`.
