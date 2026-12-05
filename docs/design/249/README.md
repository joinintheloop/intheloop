# #249: which file and line for Next.js server components

2026-12-04. A fresh `create-next-app` (Next 16.5.0, React 19.3.1, App Router, JavaScript) with a
small client component `app/Counter.js` added at the end of `<main>` (so the h1 sits on line 18 of
`app/page.js`). `light/extension/source.js` run on the page in Playwright's Chromium as the panel
runs it (the function's text, in the page's world), before and after this change.

| Element | Bundler | Before (main) | After |
| --- | --- | --- | --- |
| `h1` (server component) | Turbopack | no file | `app/page.js:18:11` |
| `p` (server component) | Turbopack | no file | `app/page.js:22:11` |
| `<Image>` (server component) | Turbopack | no file | `app/page.js:9:9` |
| `#counter` (client component) | Turbopack | `…/app/Counter.js:7:5` | same |
| `h1` | webpack | `app/page.js`, no line | `app/page.js:18:11` |
| `p` | webpack | `app/page.js`, no line | `app/page.js:22:11` |
| `<Image>` | webpack | `app/page.js`, no line | `app/page.js:9:9` |
| `#counter` | webpack | `app/Counter.js`, no line | `app/Counter.js:7:5` |

## How

React's dev stack for a server component's element points into a server chunk
(`about://React/Prerender/file:///…/.next/dev/server/chunks/ssr/….js` under Turbopack,
`webpack-internal:///(rsc)/./app/page.js` under webpack). The page can't fetch either. Next's dev
server answers `POST /__nextjs_original-stack-frames` with each frame's original file (relative
to the project) and line; that's what its error overlay uses. `source.js` now sends a stack's
Next frames there (server and browser frames separately, since the endpoint takes one
`isServer`), and falls back to the old answer (the module without a line) when there's no answer.
Each lookup took 3 to 13 ms on the warm dev server.

## Notes

- Under Turbopack a client component's file comes back absolute (`/private/tmp/…/app/Counter.js`),
  as before; the server makes it relative to the project.
- The component names for a server component's element are Next's own (`InnerLayoutRouter`,
  `SegmentViewNode`, …), since the server component itself isn't a fiber in the browser. Not
  changed here.
