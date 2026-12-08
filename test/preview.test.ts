/// <reference lib="dom" />
import { writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  // INLOOP_TEST_BROWSER=webkit runs these in WebKit, the Mac app's engine (not in CI: it needs
  // Playwright's WebKit download).
  const browser = await (process.env.INLOOP_TEST_BROWSER === 'webkit' ? webkit : chromium).launch();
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

  describe('point and select (#20)', () => {
    const SITE = `<html><body style="margin:0">
      <h1 class="title" style="margin:40px">Crumb</h1>
      <p class="intro">Fresh <em>sourdough</em> daily</p>
      <a class="order" href="menu.html" style="display:inline-block;padding:10px;border-radius:8px">Order for pickup</a>
      <a class="cta" href="menu.html" style="background:#a34a24;color:#fff;padding:8px">Book</a>
      <a class="away" href="https://example.invalid/elsewhere">Our supplier</a>
      <button class="buy" onclick="window.bought=true">Buy</button>
      <input class="email" placeholder="Email">
      <div class="choices"><button data-inloop="select" class="opt" onclick="window.chose='a'">Keep the emblem</button></div>
      <div class="scaled" style="transform:scale(.5);transform-origin:0 0;width:400px;margin-left:40px"><div class="big" style="border-radius:20px;width:300px;height:80px;background:#eee"></div></div>
      <canvas class="chart" width="200" height="100"></canvas>
    </body></html>`;

    // Written once and settled first: a write reloads open pages (live reload), which would
    // reset point mode in the middle of a test.
    beforeAll(async () => {
      writeFileSync(store.path('site/index.html'), SITE);
      writeFileSync(store.path('site/menu.html'), '<html><body><h1>Menu</h1></body></html>');
      await new Promise((r) => setTimeout(r, 600));
    });

    async function open() {
      const page = await browser.newPage();
      await page.setContent(`<iframe id="f" src="${preview.url()}" style="width:900px;height:700px"></iframe>
        <script>window.got=[];addEventListener('message',e=>{if(String(e.data&&e.data.type).startsWith('inloop:')&&e.data.type!=='inloop:looking')window.got.push(e.data)});</script>`);
      const frame = page.frameLocator('#f');
      await frame.locator('h1.title').waitFor();
      const send = (m: Record<string, unknown>) =>
        page.evaluate(
          (msg) =>
            (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(
              msg,
              '*',
            ),
          m,
        );
      await send({ type: 'inloop:point-mode', on: true, hints: { first: false, cmd: true } });
      const got = () =>
        page.evaluate(() => (window as unknown as { got: Record<string, unknown>[] }).got);
      const inFrame = <T>(fn: () => T) => page.frames()[1]!.evaluate(fn);
      const ring = (kind: string) =>
        page.frames()[1]!.evaluate((k) => {
          const root = document.querySelector('[data-inloop-overlay]')?.shadowRoot;
          const r = root?.querySelector(`.ring.${k}:not(.out)`) as HTMLElement | null;
          if (!r) return null;
          const b = r.getBoundingClientRect();
          return {
            x: b.x,
            y: b.y,
            w: b.width,
            h: b.height,
            hint: root?.querySelector('.hint:not(.out)')?.textContent ?? null,
            dot: Boolean(root?.querySelector('.dot:not(.out)')),
          };
        }, kind);
      return { page, frame, send, got, ring, inFrame };
    }

    it('draws your ring and cursor in your look’s colour, and ignores anything else (#23)', async () => {
      const { page, frame, send, ring, inFrame } = await open();
      const colours = () =>
        inFrame(() => {
          const root = document.querySelector('[data-inloop-overlay]')?.shadowRoot;
          const r = root?.querySelector('.ring.you:not(.out)') as HTMLElement | null;
          return {
            ring: r ? getComputedStyle(r).borderTopColor : '',
            cursor: getComputedStyle(document.querySelector('h1.title')!).cursor,
          };
        });
      // The default look's pine until the window says otherwise.
      await frame.locator('h1.title').click();
      expect(await ring('you')).not.toBeNull();
      expect((await colours()).cursor).toContain(encodeURIComponent('#4a9a86'));
      await send({ type: 'inloop:point-mode', on: true, color: '#7d6bc4' });
      await page.waitForTimeout(100);
      let c = await colours();
      expect(c.cursor).toContain(encodeURIComponent('#7d6bc4'));
      // Iris (125 107 196) at 70%, however the engine writes a mixed colour.
      expect(c.ring).toMatch(/0\.490\d* 0\.419\d* 0\.768\d* \/ 0\.7\b|rgba\(125, 107, 196, 0\.7\)/);
      // Not a colour: kept as it was (the page never takes CSS from a message).
      await send({ type: 'inloop:point-mode', on: true, color: 'red;background:url(x)' });
      await page.waitForTimeout(100);
      c = await colours();
      expect(c.cursor).toContain(encodeURIComponent('#7d6bc4'));
      await page.close();
    }, 30_000);

    it('a click points and draws your ring; the same click again clears it', async () => {
      const { page, frame, got, ring, inFrame } = await open();
      await frame.locator('p.intro em').click();
      await page.waitForFunction(() =>
        (window as unknown as { got: { type: string }[] }).got.some(
          (m) => m.type === 'inloop:pointed',
        ),
      );
      // The page said which page it is when it loaded, for restoring a point after a reload.
      expect((await got()).find((m) => m.type === 'inloop:ready')).toMatchObject({
        page: 'index.html',
      });
      // A word in a paragraph points at the paragraph, not the word.
      expect((await got()).find((m) => m.type === 'inloop:pointed')).toMatchObject({
        selector: 'p.intro',
        text: 'Fresh sourdough daily',
      });
      // Ringed round its words, not edge to edge across the page.
      const r = await ring('you');
      expect(r!.w).toBeLessThan(400);
      // Hidden without a scroll (a deck changing slides): the ring goes with it.
      await inFrame(() => {
        (document.querySelector('p.intro') as HTMLElement).style.display = 'none';
      });
      // Waited for, not timed: under a loaded full check 100 ms wasn't always enough (#264).
      await expect.poll(async () => (await ring('you'))?.w, { timeout: 5000 }).toBe(0);
      await inFrame(() => {
        (document.querySelector('p.intro') as HTMLElement).style.display = '';
      });
      await page.waitForTimeout(100);
      await frame.locator('p.intro').click();
      await expect
        .poll(async () => (await got()).some((m) => m.type === 'inloop:unpointed'), {
          timeout: 5000,
        })
        .toBe(true);
      await page.close();
    }, 30_000);

    it('a plain click on a link or button uses it; ⌥-click points at it instead', async () => {
      const { page, frame, got, ring, inFrame } = await open();
      // ⌥-click: your ring lands on the link, and the page stays where it is.
      await frame.locator('a.order').click({ modifiers: ['Alt'] });
      await page.waitForTimeout(150);
      expect(await ring('you')).toBeTruthy();
      expect((await got()).some((m) => m.type === 'inloop:pointed')).toBe(true);
      expect(await inFrame(() => location.pathname)).toBe('/index.html');
      // A plain click follows it, as on any page, and the window hears it was used.
      await frame.locator('a.order').click();
      await frame.locator('text=Menu').waitFor();
      expect((await got()).some((m) => m.type === 'inloop:used')).toBe(true);
      await page.close();
    }, 30_000);

    it('a plain click on a link to another site points at it: the work stays on stage', async () => {
      const { page, frame, got, inFrame } = await open();
      await frame.locator('a.away').click();
      await page.waitForTimeout(200);
      expect(await inFrame(() => location.pathname)).toBe('/index.html');
      const pointed = (await got()).filter((m) => m.type === 'inloop:pointed');
      expect(pointed.at(-1)?.selector).toBe('a.away');
      expect((await got()).some((m) => m.type === 'inloop:used')).toBe(false);
      await page.close();
    }, 30_000);

    it('a click on the work itself still points, and ⌘-click still uses whatever is under it', async () => {
      const { page, frame, got, inFrame } = await open();
      await frame.locator('h1.title').click();
      await page.waitForTimeout(150);
      expect((await got()).some((m) => m.type === 'inloop:pointed')).toBe(true);
      await frame.locator('a.order').click({ modifiers: ['Meta'] });
      await frame.locator('text=Menu').waitFor();
      expect(await inFrame(() => location.pathname)).not.toBe('/index.html');
      await page.close();
    }, 30_000);

    it('tells the window the person is active in the page, at most once a second (M3)', async () => {
      const { page, frame, got } = await open();
      const box = await frame.locator('h1.title').boundingBox();
      for (let i = 0; i < 6; i++) await page.mouse.move(box!.x + 5 + i * 4, box!.y + 5);
      await page.waitForTimeout(100);
      const active = (await got()).filter((m) => m.type === 'inloop:active');
      // Moving keeps saying so (unlike "looking", which waits for the pointer to stop), but
      // not on every event.
      expect(active.length).toBe(1);
      await page.waitForTimeout(1050);
      await page.mouse.move(box!.x + 60, box!.y + 8);
      await page.waitForTimeout(100);
      expect((await got()).filter((m) => m.type === 'inloop:active').length).toBe(2);
      await page.close();
    }, 30_000);

    it('a field or button works with a plain click; ⌥-click points at it without using it', async () => {
      const { page, frame, got, inFrame } = await open();
      // ⌥-click: pointed at, not typed in or pressed.
      await frame.locator('input.email').click({ modifiers: ['Alt'] });
      await frame.locator('button.buy').click({ modifiers: ['Alt'] });
      await page.waitForTimeout(100);
      expect(await inFrame(() => document.activeElement?.tagName)).not.toBe('INPUT');
      expect(await inFrame(() => (window as unknown as { bought?: boolean }).bought)).toBeFalsy();
      const pointed = (await got()).filter((m) => m.type === 'inloop:pointed');
      expect(pointed.map((m) => m.selector)).toEqual(['input.email', 'button.buy']);
      // A plain click: the field takes the cursor and the button is pressed, with no new point.
      await frame.locator('input.email').click();
      expect(await inFrame(() => document.activeElement?.tagName)).toBe('INPUT');
      await frame.locator('button.buy').click();
      expect(await inFrame(() => (window as unknown as { bought?: boolean }).bought)).toBe(true);
      expect((await got()).filter((m) => m.type === 'inloop:pointed')).toHaveLength(2);
      await page.close();
    }, 30_000);

    it('a choice selects: the page handles it, Claude hears it, no ring', async () => {
      const { page, frame, got, ring, inFrame } = await open();
      await frame.locator('button.opt').click();
      await page.waitForTimeout(100);
      expect(await inFrame(() => (window as unknown as { chose?: string }).chose)).toBe('a');
      expect((await got()).find((m) => m.type === 'inloop:selected')).toMatchObject({
        text: 'Keep the emblem',
      });
      expect((await got()).some((m) => m.type === 'inloop:pointed')).toBe(false);
      expect(await ring('you')).toBeNull();
      await page.close();
    }, 30_000);

    it('rings a scaled element where it is drawn, and a canvas at the spot clicked', async () => {
      const { page, frame, got, ring, inFrame } = await open();
      await frame.locator('div.big').click();
      await page.waitForTimeout(100);
      const r = await ring('you');
      const b = await inFrame(() => {
        const x = document.querySelector('div.big')!.getBoundingClientRect();
        return { x: x.x, w: x.width };
      });
      // Three px of air plus the stroke, around the scaled box (not the unscaled one).
      expect(r!.w).toBeCloseTo(b.w + 7.5, 0);
      expect(r!.x).toBeCloseTo(b.x - 3.75, 0);
      await frame.locator('canvas.chart').click({ position: { x: 50, y: 25 } });
      await page.waitForTimeout(100);
      expect((await got()).filter((m) => m.type === 'inloop:pointed').at(-1)).toMatchObject({
        selector: 'canvas.chart',
        at: { x: 0.25, y: expect.closeTo(0.25, 1) },
      });
      expect((await ring('you'))?.w).toBe(57.5);
      await page.close();
    }, 30_000);

    it('points from the keyboard, forwards Esc, and draws the host ring with its dot', async () => {
      const { page, frame, got, ring, send } = await open();
      await frame.locator('button.buy').focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      expect((await got()).find((m) => m.type === 'inloop:pointed')).toMatchObject({
        selector: 'button.buy',
      });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(50);
      expect((await got()).some((m) => m.type === 'inloop:escape')).toBe(true);
      await send({ type: 'inloop:highlight', selector: 'h1.title' });
      await page.waitForTimeout(100);
      expect(await ring('claude')).toMatchObject({ dot: true });
      // The pin survives a reload: the app sends it back and the ring is redrawn.
      await send({ type: 'inloop:clear-pin' });
      await page.waitForTimeout(450);
      expect(await ring('you')).toBeNull();
      await send({ type: 'inloop:pin', selector: 'a.order' });
      await page.waitForTimeout(50);
      expect(await ring('you')).not.toBeNull();
      await page.close();
    }, 30_000);

    it('with pointing off, clicks use the page', async () => {
      const { page, frame, got, send, inFrame } = await open();
      await send({ type: 'inloop:point-mode', on: false });
      await frame.locator('button.buy').click();
      expect(await inFrame(() => (window as unknown as { bought?: boolean }).bought)).toBe(true);
      expect((await got()).some((m) => m.type === 'inloop:pointed')).toBe(false);
      await page.close();
    }, 30_000);

    it("in a meeting, forwards the meeting's keys and keeps the page's own (Codex 03, 04)", async () => {
      const { page, frame, got, send, inFrame } = await open();
      await send({ type: 'inloop:point-mode', on: false });
      await inFrame(() => {
        const w = window as unknown as { pressed: string[] };
        w.pressed = [];
        addEventListener('keydown', (e) => w.pressed.push(e.code));
      });
      const keys = async () => (await got()).filter((m) => m.type === 'inloop:key');
      const pressed = () => inFrame(() => (window as unknown as { pressed: string[] }).pressed);
      // Without the meeting's keys on (between meetings), the page has them all.
      await frame.locator('h1.title').click();
      await page.keyboard.press('PageDown');
      expect(await keys()).toEqual([]);
      await send({ type: 'inloop:host-keys', on: true, ptt: true });
      // A round trip through the frame, so it has taken the message before the keys arrive
      // (50 ms alone wasn't enough under a loaded machine with the whole suite running).
      await inFrame(() => new Promise((r) => setTimeout(r, 0)));
      await page.waitForTimeout(50);
      await page.keyboard.press('PageDown');
      await page.keyboard.down(' ');
      await page.keyboard.up(' ');
      await page.waitForTimeout(50);
      expect((await keys()).map((k) => `${k.code}:${k.phase}`)).toEqual([
        'PageDown:down',
        'Space:down',
        'Space:up',
      ]);
      // The meeting's keys don't also act on the page (a deck would move by itself).
      expect(await pressed()).toEqual(['PageDown']);
      // Space on a focused button, or keys in a field, stay the page's.
      await frame.locator('button.buy').focus();
      await page.keyboard.press(' ');
      await frame.locator('input.email').focus();
      await page.keyboard.press('ArrowRight', { delay: 0 });
      await page.waitForTimeout(50);
      expect((await keys()).length).toBe(3);
      expect(await inFrame(() => (window as unknown as { bought?: boolean }).bought)).toBe(true);
      await page.close();
    }, 30_000);

    it('tells the app about a page change made inside the page (Codex 22)', async () => {
      const { page, got, inFrame } = await open();
      await inFrame(() => history.pushState(null, '', '/menu.html'));
      await page.waitForTimeout(50);
      expect((await got()).filter((m) => m.type === 'inloop:navigated')).toEqual([
        { type: 'inloop:navigated', page: 'menu.html' },
      ]);
      await page.close();
    }, 30_000);
  });
});
