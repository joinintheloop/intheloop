/// <reference lib="dom" />
/**
 * Drives the trace viewer in the real Electron app against existing runs. Free: it only reads
 * traces. Needs an INLOOP_HOME with at least one project that has a committed live edit or build.
 *
 *   npx electron-vite build && INLOOP_HOME=<home> npx tsx scripts/trace-smoke.ts [project] [out-dir]
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';

const [project, outDir = 'scratch/traceshots'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const electronPath = createRequire(import.meta.url)('electron') as unknown as string;

const app = await _electron.launch({
  executablePath: electronPath,
  args: [resolve('out/main/index.js')],
  // Any value skips the microphone prompt, which this test doesn't need.
  env: { ...process.env, INLOOP_FAKE_MIC: 'none' },
});
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
const shot = (name: string) => page.screenshot({ path: join(outDir, `${name}.png`) });
const errors: string[] = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
const fail = async (why: string) => {
  console.error(`FAIL: ${why}`);
  await shot('failure');
  await app.close();
  process.exit(1);
};

await page.waitForSelector('.home .proj-item');
await page.keyboard.press('Meta+Shift+D');
await page.waitForSelector('.trace .run-row');
if (project) await page.selectOption('.trace-project', project);
await page.waitForSelector('.trace .ev');
await shot('1-meeting');

// A run that committed something, preferring a live edit (it has a meeting behind it).
const child = page.locator('.run-row.child', { hasText: 'committed' }).first();
const anyCommitted = page.locator('.run-row', { hasText: 'committed' }).first();
await ((await child.count()) ? child : anyCommitted).click();
await page.waitForSelector('.trace .ev.commit');
await shot('2-run');

await page.locator('.ev.commit').first().click();
await page.waitForSelector('.why .chain');
const chain = (await page.locator('.why').textContent()) ?? '';
if (!chain.includes('Committed')) await fail('why chain has no commit step');
console.log(`why chain:\n${chain.slice(0, 600)}\n`);
await shot('3-why');

// Filters narrow the timeline.
const all = await page.locator('.spine .ev').count();
const filter = page.locator('.filters button:not([disabled])').nth(1);
if (await filter.count()) {
  await filter.click();
  const some = await page.locator('.spine .ev').count();
  console.log(`filter "${await filter.textContent()}": ${some} of ${all} events`);
  if (some >= all) await fail('filter did not narrow the timeline');
  await shot('4-filter');
}

// A tool call opens the inspector.
await page.locator('.filters button').first().click();
await page.locator('.ev.tool').first().click();
await page.waitForSelector('.inspector pre');
await shot('5-tool');

await page.keyboard.press('Escape');
if (await page.locator('.trace').count()) await fail('Esc did not close the viewer');
if (errors.length) await fail(`console errors: ${errors.join(' | ')}`);
console.log(`PASS (${outDir})`);
await app.close();
