// Draws the toolbar icons from the Open O mark: `node light/tools/make-icons.mjs` (needs the
// repo's Playwright). The PNGs are committed; rerun only when the mark changes.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = join(dirname(fileURLToPath(import.meta.url)), '../extension/icons');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <rect width="128" height="128" rx="30" fill="#1d4a41"/>
  <g transform="translate(22 22) scale(0.84)">
    <path d="M84 50.3A34 34 0 1 1 49.7 16" fill="none" stroke="#f3f7f4" stroke-width="16" stroke-linecap="round"/>
    <circle cx="74.1" cy="25.9" r="10.4" fill="#e0a422"/>
  </g>
</svg>`;
const browser = await chromium.launch();
for (const size of [16, 32, 48, 128]) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  });
  await page.setContent(`<body style="margin:0;background:transparent">${svg}</body>`);
  await page.screenshot({ path: join(here, `${size}.png`), omitBackground: true });
  await page.close();
}
await browser.close();
