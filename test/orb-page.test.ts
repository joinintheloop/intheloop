/// <reference lib="dom" />
import { writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

/** The orb's measuring in the stage client, in a real browser (#38). The orb itself is drawn by the window. */
describe('the orb in the page', async () => {
  const store = await createProject('orbpage', tmp());
  writeFileSync(
    store.path('site/index.html'),
    `<html><body style="margin:0;font:20px Georgia">
      <h1 data-anchor="name" style="margin:60px">Crumb and Co</h1>
      <p data-anchor="story" style="width:260px;margin:40px">A small sourdough bakery on Alberta Street, open since spring, baking every morning.</p>
      <a data-anchor="order" href="#o" style="display:inline-block;margin:40px;padding:12px 20px;border-radius:999px;background:#a34a24;color:#fff">Order</a>
      <div data-anchor="gone" style="display:none">Hidden</div>
    </body></html>`,
  );
  const preview = new LivePreview(store.dir);
  await preview.start();
  const browser = await (process.env.INLOOP_TEST_BROWSER === 'webkit' ? webkit : chromium).launch();
  afterAll(async () => {
    await browser.close();
    await preview.stop();
  });

  type Geo = {
    key: string;
    shape: string;
    anchor?: string | null;
    box?: { x: number; y: number; w: number; h: number; r?: number };
    line?: { x0: number; x1: number; y: number };
    text?: { x: number; y: number; w: number; h: number }[];
  };

  it('measures what the app aims at, and picks the shape that fits', async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.setContent(
      `<iframe id="f" src="${preview.url()}" style="width:1000px;height:700px;border:0"></iframe>`,
    );
    const frame = page.frames().find((f) => f.url().startsWith(preview.origin))!;
    await frame.waitForFunction(() =>
      Boolean((window as unknown as { __inloopOrb?: unknown }).__inloopOrb),
    );
    // What the page posts to the window, as the window would receive it.
    await page.evaluate(() => {
      const w = window as unknown as { geos: unknown[] };
      w.geos = [];
      addEventListener('message', (e) => {
        if ((e.data as { type?: string })?.type === 'inloop:orb-geo') w.geos.push(e.data);
      });
    });
    let n = 0;
    const aim = async (a: Record<string, unknown> | null): Promise<Geo> => {
      const key = `k${++n}`;
      await page.evaluate(
        (m) =>
          (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(
            { type: 'inloop:orb', state: m },
            '*',
          ),
        a ? { on: true, aim: { key, ...a } } : { on: false },
      );
      if (!a) return { key: '', shape: 'none' };
      await page.waitForFunction(
        (k) => (window as unknown as { geos: { key: string }[] }).geos.some((g) => g.key === k),
        key,
        { timeout: 3000 },
      );
      return page.evaluate(
        (k) => (window as unknown as { geos: Geo[] }).geos.filter((g) => g.key === k).at(-1) as Geo,
        key,
      );
    };
    // One line of text: an underline under its words.
    const line = await aim({ at: 'name' });
    expect(line).toMatchObject({ shape: 'line', anchor: 'name' });
    expect(line.line!.x1).toBeGreaterThan(line.line!.x0);
    expect(line.line!.y).toBeGreaterThan(line.box!.y + line.box!.h - 1);
    // The words near it come along, so a listening orb can keep off them: the heading's own
    // line and the paragraph's lines below it.
    expect(line.text?.length).toBeGreaterThanOrEqual(3);
    expect(line.text!.some((t) => Math.abs(t.y - line.box!.y) < 4)).toBe(true);
    expect(line.text!.some((t) => t.y > line.box!.y + line.box!.h + 20)).toBe(true);
    // A paragraph over several lines gets the loop, even when asked for a line.
    expect(await aim({ at: 'story', move: 'line' })).toMatchObject({
      shape: 'loop',
      anchor: 'story',
    });
    // A filled, rounded button is a box: the loop follows its corners.
    const loop = await aim({ at: 'order' });
    expect(loop).toMatchObject({ shape: 'loop', anchor: 'order' });
    expect(loop.box!.r).toBeGreaterThan(10);
    // Claude's highlight by selector, and beside it when asked.
    expect(await aim({ selector: 'h1' })).toMatchObject({ shape: 'line' });
    expect(await aim({ at: 'order', move: 'near' })).toMatchObject({ shape: 'near' });
    // Hidden, missing or unknown: nothing to point at, never a guess.
    expect(await aim({ at: 'gone' })).toMatchObject({ shape: 'none' });
    expect(await aim({ at: 'nope' })).toMatchObject({ shape: 'none' });
    // Your ring on the same thing: the orb steps beside it, and knows where your ring is.
    await frame.evaluate(() => {
      const r = (window as unknown as { __inloopRing: { place: (k: string, el: Element) => void } })
        .__inloopRing;
      r.place('you', document.querySelector('[data-anchor="order"]')!);
    });
    const mine = await aim({ at: 'order' });
    expect(mine).toMatchObject({ shape: 'near' });
    expect(mine).toHaveProperty('you');
    // Off: the page stops measuring.
    await aim(null);
    expect(
      await frame.evaluate(() =>
        (window as unknown as { __inloopOrb: { state: () => unknown } }).__inloopOrb.state(),
      ),
    ).toBeNull();
    await page.close();
  }, 30_000);
});
