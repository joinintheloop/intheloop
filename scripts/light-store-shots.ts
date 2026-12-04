// The Chrome Web Store pictures for In the Loop for Chrome (light/STORE.md, Pictures): each is
// 1280×800, the page on the left and the side panel on the right, as Chrome shows them. Built
// from the shots `npx tsx scripts/light-smoke.ts` leaves in scratch/lightshots/, so run that
// first. Free; writes docs/design/chrome-store/.
//
//   npx tsx scripts/light-smoke.ts && npx tsx scripts/light-store-shots.ts

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const shots = join(root, 'scratch/lightshots');
const out = join(root, 'docs/design/chrome-store');

// [file name, page shot, panel shot], in the order STORE.md lists them.
const pictures: [string, string, string][] = [
  ['1-point-and-say.jpg', '3-note.png', '3-note-panel.png'],
  ['2-pins.jpg', '4-pinned.png', '5-ready-to-send.png'],
  ['3-reply-before-after-undo.jpg', '8-reply-page.png', '8-reply.png'],
  ['4-permission.jpg', '7-permission-page.png', '7-permission.png'],
  ['5-empty.jpg', '1-no-session-page.png', '1-no-session.png'],
];

const missing = pictures.flatMap(([, a, b]) => [a, b]).filter((f) => !existsSync(join(shots, f)));
if (missing.length) {
  console.error(`Missing ${missing.join(', ')}: run npx tsx scripts/light-smoke.ts first.`);
  process.exit(1);
}

const uri = (file: string) =>
  `data:image/png;base64,${readFileSync(join(shots, file)).toString('base64')}`;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const [name, site, panel] of pictures) {
    // The page is shot at 1280 wide; here it gets what the panel leaves (889 px), scaled, on its
    // own background colour, so nothing is cropped.
    await page.setContent(`<!doctype html>
      <body style="margin:0;display:flex;width:1280px;height:800px;overflow:hidden;background:#e8e6e1">
        <div style="width:889px;height:800px;overflow:hidden">
          <img src="${uri(site)}" style="width:889px;display:block">
        </div>
        <div style="width:1px;background:#c9c5bd"></div>
        <img src="${uri(panel)}" style="width:390px;height:760px;display:block">
      </body>`);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    // Fill below the scaled page with the page's own bottom colour, so there is no seam.
    await page.evaluate(() => {
      const img = document.images[0];
      if (!img?.parentElement) return;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(img, 0, 0);
      const [r, g, b] = context.getImageData(4, img.naturalHeight - 4, 1, 1).data;
      img.parentElement.style.background = `rgb(${r}, ${g}, ${b})`;
    });
    await page.screenshot({ path: join(out, name), type: 'jpeg', quality: 85 });
    console.log(`wrote ${join('docs/design/chrome-store', name)}`);
  }
} finally {
  await browser.close();
}
