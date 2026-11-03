/**
 * Renders the demo meeting's stage pictures (src/phone/demo.ts) with the real renderer, for the
 * phone's fixture runs: `<key>-<part>.jpg` and `stage-images.json` in the given folder. Each entry
 * has the stage event as the phone gets it, its `stage-image` event, and each part's tap map
 * (what `stage:point` hit-tests, in the part's CSS px) with where the part sits in the page.
 *
 *   npx tsx scripts/phone-stage-shots.ts <out-dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { DEMO_SCRIPT, demoStageRenderer } from '../src/phone/demo.js';
import { phoneEvent } from '../src/phone/hub.js';
import { type StageEvent, type StageImageEvent, StageImages } from '../src/phone/stage.js';

const out = resolve(process.argv[2] ?? 'scratch/stage-shots');
mkdirSync(out, { recursive: true });
let last: StageImageEvent | undefined;
const stages = new StageImages(
  demoStageRenderer(),
  (e) => {
    last = e;
  },
  console.error,
);
const entries: unknown[] = [];
try {
  for (const [, e] of DEMO_SCRIPT) {
    if (e.type !== 'stage') continue;
    await stages.update(e as StageEvent);
    const image = last!;
    const elements: Record<string, unknown> = {};
    const placement: Record<string, { top: number; pageHeight: number }> = {};
    for (const p of image.parts) {
      const found = stages.get(image.key, p.name)!;
      writeFileSync(join(out, `${image.key}-${p.name}.jpg`), found.part.jpeg);
      elements[p.name] = found.part.elements;
      placement[p.name] = { top: found.part.top, pageHeight: found.part.pageHeight };
      console.log(`${image.key}-${p.name}.jpg  ${found.part.jpeg.length} bytes`);
    }
    const first = image.parts[0] ? placement[image.parts[0].name] : undefined;
    entries.push({
      stage: phoneEvent(e),
      image,
      elements,
      // The first part's placement, plus each part's own (before/after differ).
      ...(first && { top: first.top, pageHeight: first.pageHeight }),
      placement,
    });
  }
  writeFileSync(
    join(out, 'stage-images.json'),
    `${JSON.stringify({ stages: entries }, null, 2)}\n`,
  );
  console.log(`wrote ${entries.length} stages to ${out}`);
} finally {
  await closeBrowser();
}
