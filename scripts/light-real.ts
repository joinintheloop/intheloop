// Drives In the Loop for Chrome against a REAL Claude Code session (ticket #251): unlike
// light-smoke.ts, nothing here plays Claude. Start these yourself first:
//   1. the site's dev server (Vite, Next, ...), in a git repository with a clean tree;
//   2. `LOOP_PORT_FIRST=47900 light/bin/loop --permission-mode acceptEdits` in that folder, in a
//      terminal, past the two startup questions.
// Then:
//   npx tsx scripts/light-real.ts <site-url> <project-dir> <css-selector> "<note>" <shots-dir>
// It pins the element, sends the note, waits for Claude's turn, then checks the change, the before
// and after pictures, Undo refused after a further edit, and Undo. Spends a little plan usage.
// LOOP_RELOAD=off unticks the panel's reload box first, so the change must arrive by hot update
// (#253): the run then fails if the page reloads.

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [siteUrl, project, selector, note, shotsArg] = process.argv.slice(2);
if (!siteUrl || !project || !selector || !note) {
  console.error('usage: light-real.ts <site-url> <project-dir> <selector> "<note>" [shots-dir]');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '..');
const extension = join(root, 'light/extension');
const shots = resolve(shotsArg || join(root, 'scratch/lightreal'));
mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'inloop-light-real-'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
const t0 = Date.now();
const log = (line: string) => {
  const stamped = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`;
  console.log(stamped);
  appendFileSync(join(shots, 'run.log'), `${stamped}\n`);
};
let failed = false;
const check = (ok: unknown, what: string) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};
declare const chrome: {
  tabs: { query(q: { url: string }): Promise<{ id: number }[]> };
  windows: { create(o: Record<string, unknown>): Promise<unknown> };
};

if (git('status', '--porcelain').trim()) {
  console.error(`${project} has uncommitted changes; commit them first`);
  process.exit(2);
}

const context = await chromium.launchPersistentContext(profile, {
  ...(process.env.LOOP_CHROMIUM
    ? { executablePath: process.env.LOOP_CHROMIUM }
    : { channel: 'chromium' }),
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [
    ...(process.env.LOOP_CHROMIUM ? ['--headless=new'] : []),
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
  ],
});

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(siteUrl);
  await page.waitForSelector(selector);
  const textBefore = (await page.textContent(selector))?.trim();
  log(`element text before: ${JSON.stringify(textBefore)}`);
  const tabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` });
    return tab?.id;
  }, siteUrl);
  const [panel] = await Promise.all([
    context.waitForEvent('page'),
    worker.evaluate(
      (id) =>
        chrome.windows.create({
          url: `panel.html?tab=${id}&port=47900`,
          type: 'popup',
          width: 390,
          height: 760,
        }),
      tabId,
    ),
  ]);
  await panel.setViewportSize({ width: 390, height: 760 });
  await panel.waitForSelector('#session:not([hidden])', { timeout: 15_000 });
  log(`panel found session: ${await panel.textContent('#session-name')}`);
  await panel.screenshot({ path: join(shots, '1-session.png') });
  const hmrOnly = process.env.LOOP_RELOAD === 'off';
  if (hmrOnly) {
    await panel.uncheck('#reload');
    log('reload box off: the change has to arrive by hot update');
  }

  // Pin the element. A click while the picture is taken can be swallowed, so retry.
  for (let attempt = 0; attempt < 5 && (await panel.locator('#pins li').count()) === 0; attempt++) {
    await panel.click('#point');
    await page.bringToFront();
    await page.waitForTimeout(300);
    await page.click(selector);
    await page.waitForTimeout(200);
    await page.keyboard.type(note);
    await page.keyboard.press('Enter');
    for (let i = 0; i < 15 && (await panel.locator('#pins li').count()) === 0; i++)
      await page.waitForTimeout(200);
  }
  await panel.waitForSelector('#pins li');
  const pinFile =
    (await panel
      .locator('#pins .file')
      .textContent()
      .catch(() => null)) ?? '(none)';
  log(`pin shows file: ${pinFile}`);
  await page.waitForTimeout(800);
  await panel.screenshot({ path: join(shots, '2-pinned.png') });

  // A reload sets this back to undefined; HMR keeps it.
  await page.evaluate(() => {
    (window as unknown as { stale: boolean }).stale = true;
  });
  await panel.click('#send');
  log('sent');

  // Working, then quiet.
  await panel.waitForSelector('#status:not([hidden])', { timeout: 30_000 });
  log(`panel status: ${await panel.textContent('#status-text')}`);
  await panel.screenshot({ path: join(shots, '3-working.png') });
  // A permission prompt in the panel is answered there, as a person would; logged, since `loop`
  // allows its own reply tool and a prompt for it would be a regression.
  const replied = panel.waitForSelector('.msg.claude', { timeout: 240_000 });
  const asking = setInterval(async () => {
    const allow = panel.locator('.ask .allow');
    if (await allow.count().catch(() => 0)) {
      log(`permission prompt in the panel: ${await panel.locator('.ask').first().textContent()}`);
      await panel.screenshot({ path: join(shots, '3b-permission.png') }).catch(() => {});
      await allow
        .first()
        .click()
        .catch(() => {});
    }
  }, 1000);
  await replied.finally(() => clearInterval(asking));
  log(`Claude replied: ${(await panel.textContent('.msg.claude'))?.trim().slice(0, 300)}`);
  await panel.waitForSelector('#status', { state: 'hidden', timeout: 120_000 });
  log('panel status hidden (quiet)');

  const diff = git('diff', '--stat');
  check(diff.trim(), `the file changed: ${diff.trim().replace(/\n/g, ' | ')}`);
  await page
    .waitForFunction(
      ([sel, before]) => document.querySelector(sel)?.textContent?.trim() !== before,
      [selector, textBefore] as const,
      { timeout: 20_000 },
    )
    .catch(() => {});
  const textAfter = (await page.textContent(selector).catch(() => null))?.trim();
  const reloaded = await page
    .evaluate(() => !(window as unknown as { stale?: boolean }).stale)
    .catch(() => false);
  check(
    textAfter !== textBefore,
    `the page shows the change (${JSON.stringify(textAfter)}; ${reloaded ? 'full reload' : 'hot update, no reload'})`,
  );
  if (hmrOnly) check(!reloaded, 'no reload with the box off');

  await panel
    .waitForFunction(() => document.querySelectorAll('.change img[src]').length === 2, undefined, {
      timeout: 30_000,
    })
    .catch(() => {});
  const pictures = await panel.locator('.change img[src]').count();
  const files =
    (await panel
      .locator('.change .files')
      .textContent()
      .catch(() => null)) ?? '';
  check(pictures === 2, `before and after pictures under the reply (${pictures}); ${files}`);
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: join(shots, '4-reply.png'), fullPage: true });
  await page.screenshot({ path: join(shots, '4-page-after.png') });

  // Undo refused after a further edit.
  const changed = git('diff', '--name-only').trim().split('\n')[0] ?? '';
  const changedPath = join(project, changed);
  const afterContent = readFileSync(changedPath, 'utf8');
  writeFileSync(changedPath, `${afterContent}\n// a further edit\n`);
  await panel.click('.change .undo');
  await panel.waitForSelector('#error:not([hidden])', { timeout: 15_000 }).catch(() => {});
  const refusal = (await panel.textContent('#error').catch(() => '')) ?? '';
  check(
    /changed again since/.test(refusal) &&
      readFileSync(changedPath, 'utf8').includes('a further edit'),
    `Undo refused after a further edit: ${JSON.stringify(refusal.trim())}`,
  );
  await panel.screenshot({ path: join(shots, '5-undo-refused.png') });
  writeFileSync(changedPath, afterContent);
  await page.waitForTimeout(1500);

  // Undo.
  await page.evaluate(() => {
    (window as unknown as { stale: boolean }).stale = true;
  });
  await panel.click('.change .undo');
  const end = Date.now() + 20_000;
  while (git('status', '--porcelain').trim() && Date.now() < end) await page.waitForTimeout(250);
  check(!git('status', '--porcelain').trim(), 'Undo puts the file back (git status clean)');
  await page
    .waitForFunction(
      ([sel, before]) => document.querySelector(sel)?.textContent?.trim() === before,
      [selector, textBefore] as const,
      { timeout: 20_000 },
    )
    .catch(() => {});
  check(
    (await page.textContent(selector).catch(() => null))?.trim() === textBefore,
    'and the page shows the old text again',
  );
  await panel
    .waitForSelector('.change .files:text-matches("^Undone")', { timeout: 15_000 })
    .catch(() => {});
  log(
    `files line: ${await panel
      .locator('.change .files')
      .first()
      .textContent()
      .catch(() => '')}`,
  );
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: join(shots, '6-undone.png'), fullPage: true });
  // Claude takes a short turn on the Undo notice; let it finish so the session is quiet.
  await panel.waitForSelector('#status', { state: 'hidden', timeout: 120_000 }).catch(() => {});
  await panel.screenshot({ path: join(shots, '7-end.png'), fullPage: true });
} catch (error) {
  failed = true;
  log(`ERROR ${error instanceof Error ? error.message : error}`);
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
log(failed ? 'light-real: FAILED' : 'light-real: passed');
process.exit(failed ? 1 : 0);
