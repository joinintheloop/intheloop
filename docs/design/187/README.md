# #187: pointing at a claude.ai artifact

2026-12-04. The ticket asked for two things in the owner's Chrome: a claude.ai artifact, and a real
dev server (Vite, Next).

**Dev servers** were done in [#251](../251/README.md): a real Claude Code session on fresh Vite and
Next apps, every step passed.

**Artifacts.** claude.ai shows an artifact inside a sandboxed frame on another origin
(claudeusercontent.com), and the artifact itself can sit one frame further down, in a sandboxed
`srcdoc` frame with an opaque origin. `scripts/light-smoke.ts` now builds that shape (the chat page
on 127.0.0.1, a sandboxed frame on localhost, a sandboxed `srcdoc` frame inside it) and points at a
button two frames down, in Playwright's Chromium with the extension loaded.

| Step | Result |
| --- | --- |
| The picker reaches both frames, including the opaque `srcdoc` one | passed (no change needed: Point already injects into every frame) |
| Hover outline and note card inside the artifact | passed (`13-artifact-note.png`) |
| Click becomes a pin in the panel | passed |
| The picture shows the pin on the artifact | passed (`15-artifact-what-claude-sees.jpg`) |
| Claude gets the element and its selector | passed |

## Found and fixed

- **Two outlines at once.** Moving the pointer from the chat into the artifact left the chat
  column outlined as well as the element under the pointer. `13-artifact-pointing.png` is the same
  moment after the fix: one outline. A page never hears the pointer go into a frame on another origin. Each
  frame's picker now says when it starts outlining, and the panel tells the other frames to let go.
  The smoke test reads a pixel of the chat column and fails without the fix.
- **"Frame: about:srcdoc" told Claude nothing,** and the box position was measured from the
  frame's corner while the screenshot is the whole tab. A pin in a frame now says
  `Frame: about:srcdoc inside <the origin that frames it>`, and its box says `in that frame`
  (test in `test/light-channel.test.ts`).

## Not tried

- **claude.ai itself, in the owner's Chrome.** That needs his sign-in, which an unattended run
  doesn't have. The frame structure here is a stand-in for claudeusercontent.com. When he next
  uses the extension on an artifact, the things to watch are whether Point outlines inside the
  artifact at all (if claude.ai's frame refused scripts, the panel would show "can't point on this
  page") and whether the picture is the artifact.
