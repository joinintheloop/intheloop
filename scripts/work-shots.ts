/**
 * Renders every piece of work in a project (pages, decks slide by slide, documents, sheets)
 * through the same site server the stage uses, screenshots each, and reports page errors. For
 * checking what the builder made looks right, without opening the app.
 *
 *   npx tsx scripts/work-shots.ts <project-dir> [out-dir]
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { serveSite } from '../src/core/builder/screenshot.js';
import { listWork } from '../src/core/work/list.js';

const [dir, outDir = 'scratch/workshots'] = process.argv.slice(2);
if (!dir) throw new Error('usage: work-shots.ts <project-dir> [out-dir]');
const site = join(resolve(dir), 'site');
mkdirSync(outDir, { recursive: true });
const items = listWork(site);
const { origin, server } = await serveSite(site);
const browser = await chromium.launch();
let problems = 0;
try {
  for (const item of items) {
    if (item.kind === 'image' || item.kind === 'pdf') continue;
    const views =
      item.kind === 'slides'
        ? Array.from({ length: item.count ?? 1 }, (_, i) => `${item.path}#${i + 1}`)
        : [item.path];
    for (const v of views) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${origin}/${v}`);
      await page.waitForTimeout(300);
      // Text cut off at the right edge, or a slide's content overflowing its frame.
      const overflow = await page.evaluate(() => {
        const frame = document.querySelector('.slide.on .frame') as HTMLElement | null;
        if (frame)
          return frame.scrollHeight > frame.clientHeight + 2 ? 'slide content overflows' : '';
        return document.documentElement.scrollWidth > innerWidth + 2 ? 'page scrolls sideways' : '';
      });
      const name = v.replace(/[/#]/g, '-');
      await page.screenshot({ path: join(outDir, `${name}.png`) });
      const issue = [...errors, overflow].filter(Boolean).join('; ');
      if (issue) problems++;
      console.log(`${issue ? '!' : '✓'} ${item.kind.padEnd(6)} ${v}${issue ? `: ${issue}` : ''}`);
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`${items.length} item(s), ${problems} with problems, screenshots in ${outDir}`);
if (problems) process.exitCode = 1;
