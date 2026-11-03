import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { closeBrowser, getBrowser, setScreenshotProvider } from '../src/core/builder/screenshot.js';
import { parseAnchor } from '../src/core/meeting/anchor.js';
import { demoStageRenderer } from '../src/phone/demo.js';
import { PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, type PhoneEnvelope, parseEnvelope } from '../src/phone/protocol.js';
import {
  hitTest,
  MAX_STAGE_BYTES,
  type StageEvent,
  type StageImageEvent,
  StageImages,
  type StagePart,
  type StageRenderer,
} from '../src/phone/stage.js';
import { inWindow, renderPage, windowFor } from '../src/phone/stage-render.js';
import { tmp } from './helpers.js';

afterAll(() => closeBrowser());

const site = (selector?: string, page = 'index.html'): StageEvent => ({
  type: 'stage',
  item: { kind: 'site', page, ...(selector && { selector }) },
});

function part(over: Partial<StagePart> = {}): StagePart {
  return {
    name: 'page',
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]),
    width: 390,
    height: 1000,
    scale: 2,
    top: 200,
    pageHeight: 2000,
    elements: [
      { x: 0, y: 0, w: 390, h: 400, selector: 'main', text: 'Everything' },
      { x: 20, y: 100, w: 350, h: 50, selector: 'main > button.preorder', text: 'Preorder' },
    ],
    ...over,
  };
}

/** A renderer whose renders finish when the test says, counting them. */
function fakeRenderer(version = () => 'v1') {
  const pending: { e: StageEvent; done: () => void }[] = [];
  const renderer: StageRenderer & { renders: number; finish: (i?: number) => void } = {
    renders: 0,
    async version() {
      return version();
    },
    render(e) {
      renderer.renders++;
      return new Promise((resolve) => {
        pending.push({
          e,
          done: () => resolve({ page: 'index.html', parts: [part()] }),
        });
      });
    },
    finish(i = 0) {
      pending.splice(i, 1)[0]?.done();
    },
  };
  return renderer;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('stage pictures for the phone', () => {
  it('announces a stage without a picture at once, with no parts', async () => {
    const seen: StageImageEvent[] = [];
    const s = new StageImages(fakeRenderer(), (e) => seen.push(e));
    await s.update({ type: 'stage', item: { kind: 'slide', title: 'Hi', bullets: [] } });
    expect(seen).toEqual([
      { type: 'stage-image', key: expect.stringMatching(/^[0-9a-f]{16}$/), parts: [] },
    ]);
    expect(s.get()).toBeUndefined();
  });

  it('renders a page once per key, and again only when its version changes', async () => {
    let version = 'v1';
    const r = fakeRenderer(() => version);
    const seen: StageImageEvent[] = [];
    const s = new StageImages(r, (e) => seen.push(e));
    const a = s.update(site('.brand'));
    const b = s.update(site('.brand'));
    await tick();
    expect(r.renders).toBe(1); // the second waits on the first
    r.finish();
    await Promise.all([a, b]);
    expect(seen).toHaveLength(1); // only the newest is announced
    expect(seen[0]).toMatchObject({
      page: 'index.html',
      parts: [{ name: 'page', width: 390, height: 1000, scale: 2 }],
    });
    await s.update(site('.brand'));
    expect(r.renders).toBe(1); // cached
    expect(seen[1]!.key).toBe(seen[0]!.key);
    version = 'v2'; // a live edit
    const c = s.update(site('.brand'));
    await tick();
    r.finish();
    await c;
    expect(r.renders).toBe(2);
    expect(seen[2]!.key).not.toBe(seen[0]!.key);
    expect(s.get()?.key).toBe(seen[2]!.key);
    expect(s.get(seen[0]!.key, 'page')?.part.jpeg[0]).toBe(0xff);
    expect(s.get(seen[0]!.key, 'after')).toBeUndefined();
  });

  it('pictures the slide a deck moved to, not the slide it opened on (Codex review)', async () => {
    const r = fakeRenderer();
    const pages: (string | undefined)[] = [];
    const render = r.render.bind(r);
    r.render = (e) => {
      pages.push(e.item.kind === 'site' ? e.item.page : undefined);
      return render(e);
    };
    const seen: StageImageEvent[] = [];
    const s = new StageImages(r, (e) => seen.push(e));
    const deck = site(undefined, 'weekend.slides.md#2');
    const first = s.update(deck);
    await tick();
    r.finish();
    await first;
    // #52's slide move: the same stage item, with the slide it's on now.
    const moved = s.update({ ...deck, slide: { n: 3, total: 3 } });
    await tick();
    r.finish();
    await moved;
    expect(pages).toEqual(['weekend.slides.md#2', 'weekend.slides.md#3']);
    expect(seen[1]!.key).not.toBe(seen[0]!.key);
  });

  it('never lets a slow earlier stage overwrite a newer one', async () => {
    const r = fakeRenderer();
    const seen: StageImageEvent[] = [];
    const s = new StageImages(r, (e) => seen.push(e));
    const slow = s.update(site('.brand'));
    await tick();
    const fast = s.update(site('.preorder'));
    await tick();
    r.finish(1); // the newer one lands first
    await fast;
    r.finish(0);
    await slow;
    expect(seen).toHaveLength(1);
    // The earlier one is still kept, for a phone that asks for it by key.
    expect(r.renders).toBe(2);
    expect(s.get()?.key).toBe(seen[0]!.key);
  });

  it('drops a part over the size limit, and a failed render leaves no picture', async () => {
    const seen: StageImageEvent[] = [];
    const big: StageRenderer = {
      version: async () => 'v',
      render: async () => ({ parts: [part({ jpeg: Buffer.alloc(MAX_STAGE_BYTES + 1) })] }),
    };
    await new StageImages(big, (e) => seen.push(e)).update(site());
    const broken: StageRenderer = {
      version: async () => 'v',
      render: async () => {
        throw new Error('no browser');
      },
    };
    await new StageImages(broken, (e) => seen.push(e)).update(site());
    expect(seen.map((e) => e.parts)).toEqual([[], []]);
  });

  it('points at the smallest thing under a tap, as an anchor meeting:say takes', async () => {
    const r: StageRenderer = {
      version: async () => 'v',
      render: async () => ({ page: 'menu.html', parts: [part()] }),
    };
    let key = '';
    const s = new StageImages(r, (e) => {
      key = e.key;
    });
    await s.update(site(undefined, 'menu.html'));
    const hit = s.point(key, 'page', 40, 120);
    expect(hit.box).toEqual({ x: 20, y: 100, w: 350, h: 50 });
    expect(hit.text).toBe('Preorder');
    expect(parseAnchor(hit.anchor)).toEqual({
      pinned: true,
      page: 'menu.html',
      selector: 'main > button.preorder',
      text: 'Preorder',
      scroll: 0.16, // (200 + 120) / 2000
    });
    expect(s.point(key, 'page', 10, 300).text).toBe('Everything');
    expect(() => s.point(key, 'page', 10, 900)).toThrow('Nothing to point at there.');
    expect(() => s.point(key, 'page', 'x', 1)).toThrow('Nothing to point at there.');
    expect(() => s.point('0123456789abcdef', 'page', 40, 120)).toThrow('out of date');
    expect(() => s.point(key, 'before', 40, 120)).toThrow('out of date');
    expect(hitTest([], 1, 1)).toBeUndefined();
  });

  it('places the window with the target a third of the way down, inside the page', () => {
    expect(windowFor(5000, { x: 0, y: 2000, w: 100, h: 40 }, 'target')).toEqual({
      top: 1600,
      height: 1260,
    });
    expect(windowFor(5000, { x: 0, y: 100, w: 100, h: 40 }, 'target').top).toBe(0);
    expect(windowFor(5000, { x: 0, y: 4900, w: 100, h: 40 }, 'target').top).toBe(3740);
    expect(windowFor(800, null, 'target')).toEqual({ top: 0, height: 800 });
    const w = inWindow(
      {
        height: 5000,
        target: { x: 1, y: 1700, w: 10, h: 10 },
        elements: [
          { x: 0, y: 10, w: 5, h: 5, selector: 'a', text: '' },
          { x: 0, y: 1650, w: 5, h: 5, selector: 'b', text: '' },
        ],
      },
      1600,
      1260,
    );
    expect(w.target).toEqual({ x: 1, y: 100, w: 10, h: 10 });
    expect(w.elements.map((e) => [e.selector, e.y])).toEqual([['b', 50]]);
  });
});

describe('the hub and the stage', () => {
  const service = (): PhoneService & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      inMeeting: true,
      liveMeeting: () => ({ project: 'crumb', startedAt: new Date().toISOString() }),
      summary: async (name) => ({ name }) as ProjectSummary,
      async call(method) {
        calls.push(method);
        return null;
      },
    };
  };

  it('sends a stage-image after its stage, and answers stage:point itself', async () => {
    const svc = service();
    const stage: StageRenderer = {
      version: async () => 'v',
      render: async () => ({ page: 'index.html', parts: [part()] }),
    };
    const hub = new PhoneHub({
      service: svc,
      stage,
      ledger: new CommandLedger(join(tmp(), 'l.json')),
      coalesceMs: 1,
    });
    expect(hub.hello().body).toMatchObject({
      capabilities: expect.arrayContaining(['stage-images']),
    });
    const got: PhoneEnvelope[] = [];
    hub.subscribe((e) => got.push(e));
    hub.publish({
      type: 'stage',
      item: { kind: 'site', selector: '.preorder' },
      url: 'http://127.0.0.1:9/',
    });
    await new Promise((r) => setTimeout(r, 30));
    hub.flush();
    const events = got.flatMap((e) => (e.body.kind === 'events' ? e.body.events : []));
    expect(events.map((e) => e.type)).toEqual(['stage', 'stage-image']);
    expect(events[0]).not.toHaveProperty('url');
    const key = (events[1] as unknown as StageImageEvent).key;
    expect(hub.stage(key, 'page')?.part.width).toBe(390);

    const call = envelope('phone', {
      kind: 'call',
      method: 'stage:point',
      args: [key, 'page', 40, 120],
    });
    expect(parseEnvelope(call)).not.toBeNull();
    const r = await hub.handle(call);
    expect(r.body).toMatchObject({ ok: true, result: { text: 'Preorder' } });
    const stale = await hub.handle(
      envelope('phone', { kind: 'call', method: 'stage:point', args: ['nope', 'page', 1, 1] }),
    );
    expect(stale.body).toMatchObject({
      ok: false,
      error: { message: 'That picture of the stage is out of date.' },
    });
    expect(svc.calls).toEqual([]);

    hub.publish({ type: 'meeting-ended', meetingId: 'm', endedIn: 'ended' });
    expect(hub.stage()).toBeUndefined();
    hub.close();
  });
});

describe('rendering the demo site at phone width', () => {
  const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

  it('with headless Chromium: crisp, small, and the target where the element is', async () => {
    const r = await demoStageRenderer().render(site('.brand'));
    const p = r.parts[0]!;
    expect(isJpeg(p.jpeg)).toBe(true);
    expect(p.jpeg.length).toBeLessThanOrEqual(MAX_STAGE_BYTES);
    expect(p).toMatchObject({ name: 'page', width: 390, scale: 2 });
    const brand = p.elements.find((e) => e.selector.endsWith('h1.brand'))!;
    expect(brand.text).toBe('Crumb and Co');
    expect(p.target).toEqual({ x: brand.x, y: brand.y, w: brand.w, h: brand.h });
    expect(p.target!.y + p.target!.h).toBeLessThanOrEqual(p.height);
    const ba = await demoStageRenderer().render({
      type: 'stage',
      item: { kind: 'before_after', page: 'index.html', before: 'before', after: 'after' },
    });
    expect(ba.parts.map((x) => [x.name, x.target])).toEqual([
      ['before', undefined],
      ['after', undefined],
    ]);
  }, 60_000);

  it('with the Mac app’s screenshot provider: the page measures itself and posts back', async () => {
    // Stands in for the native WebKit: loads the URL (running the page's own script) and
    // returns a full-page PNG at 1x, which is all the real one gives.
    setScreenshotProvider(async (req) => {
      const ctx = await (await getBrowser()).newContext({
        viewport: { width: req.width, height: req.height },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(req.url, { waitUntil: 'load' });
        await page.waitForTimeout(300);
        return await page.screenshot({ fullPage: true });
      } finally {
        await ctx.close();
      }
    });
    try {
      const crops: { top: number; height: number }[] = [];
      const crop =
        process.platform === 'darwin'
          ? undefined // the real sips
          : async (_png: Buffer, c: { top: number; height: number }) => {
              crops.push(c);
              return Buffer.from([0xff, 0xd8, 0xff, 0]);
            };
      const p = await renderPage(
        {
          siteDir: join(import.meta.dirname, '..', 'src', 'phone', 'demo-site'),
          page: 'index.html',
          selector: '.preorder',
          name: 'page',
          mode: 'target',
        },
        crop,
      );
      expect(isJpeg(p.jpeg)).toBe(true);
      expect(p.scale).toBe(1);
      expect(p.target?.w).toBeGreaterThan(300);
      expect(p.elements.some((e) => e.selector.endsWith('button.preorder'))).toBe(true);
      if (crops.length) expect(crops[0]).toMatchObject({ top: 0 });
    } finally {
      setScreenshotProvider(undefined);
    }
  }, 60_000);

  it('pictures a deck as the phone card of the slide on stage, with pointing on that card (ADR-061)', async () => {
    const dir = join(tmp('inloop-deck-stage-'), 'site');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'weekend.slides.md'),
      // Nine slides: the last is far past a full-page shot's 6000px limit as a column of cards
      // (Codex review).
      `# Crumb and Co\n\nThe weekend plan\n\n---\n\n## Saturday mornings {@saturday}\n\n- Doors open at 7am {@doors}\n\n---\n\n${Array.from({ length: 6 }, (_, i) => `## Filler ${i + 1}\n\n- More\n\n---\n\n`).join('')}## What we bake {@bakes}\n\n- Country loaf, 40 a morning {@country}\n- Seeded rye, 25 {@rye}\n`,
    );
    const shoot = (crop?: Parameters<typeof renderPage>[1]) =>
      renderPage(
        {
          siteDir: dir,
          page: 'weekend.slides.md#9',
          selector: '[data-anchor="rye"]',
          name: 'page',
          mode: 'target',
        },
        crop,
      );
    const p = await shoot();
    // The ninth card alone, a phone screen tall, and nothing of the slides around it.
    expect(p).toMatchObject({ top: 0, height: 844, pageHeight: 844 });
    const texts = p.elements.map((e) => e.text);
    expect(texts).toContain('What we bake');
    expect(texts).not.toContain('Saturday mornings');
    const rye = p.elements.find((e) => e.text === 'Seeded rye, 25')!;
    expect(p.target).toEqual({ x: rye.x, y: rye.y, w: rye.w, h: rye.h });
    expect(rye.y).toBeGreaterThan(0);
    expect(rye.y + rye.h).toBeLessThan(p.height);
    // Readable on the phone: the bullet's text is a real size, not a slide scaled to a third.
    expect(rye.h).toBeGreaterThanOrEqual(24);

    // The Mac app's WebKit grows its view to the page's height to shoot it: the cards keep a
    // phone screen's height, so the measurements still match the picture.
    setScreenshotProvider(async (req) => {
      const ctx = await (await getBrowser()).newContext({
        viewport: { width: req.width, height: req.height },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(req.url, { waitUntil: 'load' });
        const full = (await page.evaluate('document.documentElement.scrollHeight')) as number;
        await page.setViewportSize({ width: req.width, height: full });
        await page.waitForTimeout(300);
        return await page.screenshot({ fullPage: true });
      } finally {
        await ctx.close();
      }
    });
    try {
      const crops: { top: number; height: number }[] = [];
      const q = await shoot(async (_png, c) => {
        crops.push(c);
        return Buffer.from([0xff, 0xd8, 0xff, 0]);
      });
      expect(crops[0]).toMatchObject({ top: p.top, height: 844 });
      expect(q.target).toEqual(p.target);
    } finally {
      setScreenshotProvider(undefined);
    }
  }, 60_000);
});
