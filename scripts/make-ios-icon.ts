/**
 * Renders ios/Icon/icon*.svg into the iOS app icon: one 1024 px PNG each for the light, dark and
 * tinted appearances, in ios/Resources/Assets.xcassets/AppIcon.appiconset. Chromium draws the SVG
 * (as in make-icon.ts). The light icon goes through JPEG on its way to PNG so it has no alpha
 * channel: App Store Connect rejects an app icon with one (ITMS-90717). The dark and tinted ones
 * keep theirs; iOS fills the background. Run after changing an SVG: `npx tsx scripts/make-ios-icon.ts`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const OUT = 'ios/Resources/Assets.xcassets/AppIcon.appiconset';
const icons = [
  { svg: 'ios/Icon/icon.svg', png: 'AppIcon.png', opaque: true },
  { svg: 'ios/Icon/icon-dark.svg', png: 'AppIcon-dark.png', opaque: false },
  { svg: 'ios/Icon/icon-tinted.svg', png: 'AppIcon-tinted.png', opaque: false },
];

const dir = mkdtempSync(join(tmpdir(), 'inloop-ios-icon-'));
try {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    deviceScaleFactor: 1,
    viewport: { width: 1024, height: 1024 },
  });
  for (const icon of icons) {
    const svg = readFileSync(icon.svg, 'utf8');
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:1024px;height:1024px}</style>${svg}`,
    );
    const dest = join(OUT, icon.png);
    if (icon.opaque) {
      const jpg = join(dir, `${icon.png}.jpg`);
      await page.screenshot({ path: jpg, type: 'jpeg', quality: 100 });
      execFileSync('sips', ['-s', 'format', 'png', jpg, '--out', dest], { stdio: 'ignore' });
    } else {
      await page.screenshot({ path: dest, omitBackground: true });
    }
    console.log(dest);
  }
  await browser.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
