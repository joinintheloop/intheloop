# Third-party notices

In the Loop's own code is MIT licensed (see `LICENSE`). The packaged Mac app also contains, or downloads on first use, the following. `scripts/license-check.mjs` fails any packaged build that would ship GPL, LGPL or AGPL code (ADR-020).

## Shipped inside the app

| Component | Licence | What it does |
|---|---|---|
| [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) (JavaScript only) | © Anthropic PBC, [Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance) | talks to Claude Code |
| [transformers.js](https://github.com/huggingface/transformers.js) (`@huggingface/transformers`) | Apache-2.0 | runs the voice model |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) (`onnxruntime-node`, `onnxruntime-web`, `onnxruntime-common`) | MIT | runs the voice model |
| [SpeexDSP](https://github.com/xiph/speexdsp) (vendored in `mac/Sources/SpeexDSP`) | BSD-3-Clause (see its `COPYING`) | optional software echo canceller |
| [protobufjs](https://github.com/protobufjs/protobuf.js) and its `@protobufjs/*` helpers | BSD-3-Clause | ONNX model loading |
| Smaller runtime packages of the above (`@huggingface/jinja`, `flatbuffers`, `long`, `guid-typescript`, `platform`, `tar`, `minipass`, `global-agent` and others) | MIT, ISC, Apache-2.0 or BSD | |
| Node.js | MIT, plus the licences of its bundled dependencies | runs the service |
| [Fraunces](https://github.com/undercasetype/Fraunces) and [Figtree](https://github.com/erikdkennedy/figtree) (`templates/work/fonts`, with their `OFL-*.txt`) | SIL Open Font License 1.1 | the type in Claude's decks, documents and sheets (ADR-063) |

Each package's own licence file ships alongside it in the app (`Contents/Resources/service/node_modules`).

## Downloaded on first use

| Component | Licence | Size |
|---|---|---|
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (ONNX, from [onnx-community](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)) and its voices | Apache-2.0 | ~160 MB |
| [misaki](https://github.com/hexgrad/misaki) English pronunciation dictionaries, at a pinned commit and hash | Apache-2.0 | ~6 MB per accent |
| Chromium for screenshots, through [Playwright](https://github.com/microsoft/playwright) (`inloop doctor --install`, development only) | Apache-2.0 (Playwright), BSD-3-Clause and others (Chromium) | |

## Not included
- **Claude Code** itself: the app runs your own install (ADR-021).
- **eSpeak NG** (GPL-3.0): `kokoro-js` used it for pronunciation. It was replaced (ADR-020).
- **libvips** (LGPL-3.0), through `sharp`: the packaged app ships a stub instead, because speech never processes images.

## Fonts

| Font | Licence | Where |
|---|---|---|
| [Figtree](https://github.com/erikdkennedy/figtree) by Erik Kennedy | SIL Open Font License 1.1 | the Mac app's interface and titles (`src/app/renderer/src/assets/fonts`), the iPhone's titles (`ios/Resources/Assets.xcassets/Figtree.dataset`, a static SemiBold cut), the headings of Claude's decks and documents, the wordmark's outlines (`brand/`), the website (`web/fonts`) |
| [Fraunces](https://github.com/undercasetype/Fraunces) by Undercase Type | SIL Open Font License 1.1 | Claude's words in the Mac app and on the iPhone (`ios/Resources/Assets.xcassets/Fraunces.dataset`, a static cut), pull quotes in the paper and night looks of Claude's work, the website |

The licence texts sit next to the fonts in the source (`OFL-Figtree.txt`, `OFL-Fraunces.txt`), and every shipped font file, the iPhone's cuts included, carries its copyright and the licence in its own metadata; the iPhone also shows both licences in full (You › About). The fonts are not sold on their own, and the iPhone's cuts keep the names Figtree and Fraunces (the OFL reserves no font name for either).

## Artwork
The voice portraits and AI presence styles were made for this project with OpenAI's Codex, and ship under the project's MIT licence.
