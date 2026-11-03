/**
 * Renders every piece of work in a project (pages, decks slide by slide, documents, sheets)
 * through the same site server the stage uses, screenshots each at desktop width (1280) and phone
 * width (390), and reports page errors and the fit check's issues (src/core/work/fit.ts) at both.
 * For checking what the builder made looks right, without opening the app. `--look paper|bold|
 * clean|night` renders decks, documents and sheets in that look instead of the loop's (ADR-063).
 *
 *   npx tsx scripts/work-shots.ts <project-dir> [out-dir] [--look <look>]
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { closeBrowser, serveSite } from '../src/core/builder/screenshot.js';
import {
  checkFit,
  DESKTOP_VIEWPORT,
  type FitReport,
  PHONE_VIEWPORT,
} from '../src/core/work/fit.js';
import { listWork } from '../src/core/work/list.js';

const args = process.argv.slice(2);
const lookAt = args.indexOf('--look');
if (lookAt >= 0) {
  // Read by render.ts on every render, in this process (the site server runs here).
  process.env.INLOOP_WORK_LOOK = args[lookAt + 1];
  args.splice(lookAt, 2);
}
const [dir, outDir = 'scratch/workshots'] = args;
if (!dir) throw new Error('usage: work-shots.ts <project-dir> [out-dir]');
const site = join(resolve(dir), 'site');
mkdirSync(outDir, { recursive: true });
const items = listWork(site).filter((i) => i.kind !== 'image' && i.kind !== 'pdf');
const { origin, server } = await serveSite(site);
const browser = await chromium.launch();
let problems = 0;
let warnings = 0;
const shown = (r: FitReport | undefined, label: string) =>
  (r?.issues ?? []).map(
    (i) =>
      `    ${i.severity === 'problem' ? '!' : '·'} ${label}: ${i.message}${i.selector ? ` [${i.selector}]` : ''}`,
  );
try {
  const pages = items.map((i) => i.path);
  const [desk, phone] = [
    await checkFit({ siteDir: site, pages, viewport: DESKTOP_VIEWPORT }),
    await checkFit({ siteDir: site, pages, viewport: PHONE_VIEWPORT }),
  ];
  for (const item of items) {
    const views =
      item.kind === 'slides'
        ? Array.from({ length: item.count ?? 1 }, (_, i) => `${item.path}#${i + 1}`)
        : [item.path];
    const errors: string[] = [];
    for (const [vp, label] of [
      [DESKTOP_VIEWPORT, 'desktop'],
      [PHONE_VIEWPORT, 'phone'],
    ] as const) {
      const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 });
      for (const v of views) {
        const page = await context.newPage();
        page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
        await page.goto(`${origin}/${v}`);
        await page.waitForTimeout(300);
        // A sheet's formulas that don't work out (ADR-058); the same at either width.
        if (label === 'desktop') {
          const bad = await page.$$eval('td.err', (tds) =>
            tds.slice(0, 5).map((td) => `${td.id.replace('cell-', '')} ${td.textContent}`),
          );
          if (bad.length) errors.push(`formula errors: ${bad.join(', ')}`);
        }
        const name = `${v.replace(/[/#]/g, '-')}-${label}`;
        // On a phone a deck is a column of cards: shoot the slide's own card.
        const card = item.kind === 'slides' && label === 'phone' ? `#slide-${v.split('#')[1]}` : '';
        if (card) await page.locator(card).screenshot({ path: join(outDir, `${name}.png`) });
        else
          await page.screenshot({
            path: join(outDir, `${name}.png`),
            fullPage: label === 'phone' && item.kind !== 'slides',
          });
        await page.close();
      }
      await context.close();
    }
    const d = desk.find((r) => r.page === item.path);
    const p = phone.find((r) => r.page === item.path);
    const lines = [...shown(d, 'desktop'), ...shown(p, 'phone')];
    const bad =
      errors.length +
      [d, p].flatMap((r) => r?.issues ?? []).filter((i) => i.severity === 'problem').length;
    warnings += [d, p]
      .flatMap((r) => r?.issues ?? [])
      .filter((i) => i.severity === 'warning').length;
    if (bad) problems++;
    console.log(`${bad ? '!' : '✓'} ${item.kind.padEnd(6)} ${item.path}`);
    for (const e of errors) console.log(`    ! page error ${e}`);
    for (const l of lines) console.log(l);
  }
} finally {
  await browser.close();
  await closeBrowser();
  server.close();
}
console.log(
  `${items.length} item(s), ${problems} with problems, ${warnings} warning(s), screenshots in ${outDir}`,
);
if (problems) process.exitCode = 1;
