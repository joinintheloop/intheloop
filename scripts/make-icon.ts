/**
 * Renders mac/packaging/icon.svg into mac/packaging/AppIcon.icns, the Dock and Finder icon.
 * Chromium draws the SVG (ImageMagick's renderer drops gradients and filters), and iconutil
 * packs the sizes macOS asks for. Run after changing the SVG: `npx tsx scripts/make-icon.ts`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const svg = readFileSync('mac/packaging/icon.svg', 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'inloop-icon-'));
const set = join(dir, 'AppIcon.iconset');
try {
  execFileSync('mkdir', ['-p', set]);
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = size * scale;
      await page.setViewportSize({ width: px, height: px });
      await page.setContent(
        `<style>html,body{margin:0;background:transparent}svg{display:block;width:${px}px;height:${px}px}</style>${svg}`,
      );
      const name = scale === 1 ? `icon_${size}x${size}.png` : `icon_${size}x${size}@2x.png`;
      await page.screenshot({ path: join(set, name), omitBackground: true });
    }
  }
  await browser.close();
  execFileSync('iconutil', ['-c', 'icns', set, '-o', 'mac/packaging/AppIcon.icns']);
  console.log('mac/packaging/AppIcon.icns');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
