/// <reference lib="dom" />
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

describe('live preview (the stage)', async () => {
  const store = await createProject('preview', tmp());
  writeFileSync(
    store.path('site/index.html'),
    '<html><body><header class="hero"><h1 class="title">Crumb</h1></header></body></html>',
  );
  const preview = new LivePreview(store.dir);
  await preview.start();
  const browser = await chromium.launch();
  afterAll(async () => {
    await browser.close();
    await preview.stop();
  });

  it('lets the person point at an element and reports its selector to the app', async () => {
    const page = await browser.newPage();
    await page.setContent(`<iframe id="f" src="${preview.url()}" style="width:800px;height:600px"></iframe>
      <script>window.pointed=null;addEventListener('message',e=>{if(e.data.type==='inloop:pointed')window.pointed=e.data});</script>`);
    const frame = page.frameLocator('#f');
    await frame.locator('h1').waitFor();
    await page.evaluate(() =>
      (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(
        { type: 'inloop:point-mode', on: true },
        '*',
      ),
    );
    await frame.locator('h1').click();
    await page.waitForFunction(() => (window as unknown as { pointed: unknown }).pointed);
    const pointed = await page.evaluate(
      () => (window as unknown as { pointed: { selector: string; text: string } }).pointed,
    );
    expect(pointed).toMatchObject({
      type: 'inloop:pointed',
      selector: 'header.hero > h1.title',
      text: 'Crumb',
      page: 'index.html',
    });
    await page.close();
  }, 30_000);

  it('reloads the page when the site changes', async () => {
    const page = await browser.newPage();
    await page.goto(preview.url());
    await page.waitForSelector('h1');
    await page.waitForTimeout(300);
    writeFileSync(store.path('site/index.html'), '<html><body><h1>Crumb and Co</h1></body></html>');
    await page.waitForFunction(
      () => document.querySelector('h1')?.textContent === 'Crumb and Co',
      null,
      { timeout: 5000 },
    );
    await page.close();
  }, 30_000);
});
