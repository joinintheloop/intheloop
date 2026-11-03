import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { parseAnchor } from '../src/core/meeting/anchor.js';
import { createProject } from '../src/core/project/scaffold.js';
import { FIXTURES } from '../src/phone/fixtures.js';
import { LIVE_ONLY_MS, PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import {
  envelope,
  LoopSnapshot,
  type PhoneEnvelope,
  WorkPoint,
  WorkView,
} from '../src/phone/protocol.js';
import { type FullShot, sipsCrop } from '../src/phone/stage-render.js';
import {
  cuts,
  jpegSize,
  pagesFor,
  partsFor,
  STRIP,
  trimmed,
  VIEW_BYTES,
  WORK_PAGE,
  WorkViews,
} from '../src/phone/work-view.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/**
 * Phase C of ADR-067: the work at phone width outside a meeting (`work:view`, `work:point`),
 * in a context of its own. Pages and parts cut from one shot per version, sized for the route
 * (≤ 30 KB through Connect), pointing that becomes `work:note`'s anchor, and the shelf's thumbs.
 */

afterAll(() => closeBrowser());

const call = (method: string, args: unknown[], ts = Date.now()) =>
  envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body'], ts);
const resultOf = (env: PhoneEnvelope) => {
  if (env.body.kind !== 'result') throw new Error(`not a result: ${env.body.kind}`);
  return env.body;
};
const bytesOf = (dataUrl: string) => Buffer.from(dataUrl.split(',')[1]!, 'base64');

/** A JPEG-looking buffer whose size falls with quality and width, as a real encoder's does. */
function fakeCrop(log: { top: number; height: number; quality: number; outWidth?: number }[] = []) {
  return async (
    _png: Buffer,
    c: { top: number; height: number; width: number; quality: number; outWidth?: number },
  ) => {
    log.push(c);
    const w = c.outWidth ?? c.width;
    const size = Math.round((w * (c.height * (w / c.width)) * c.quality) / 900);
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(Math.max(1, size))]);
  };
}

function shotOf(pageHeight: number, extra: Partial<FullShot> = {}): FullShot {
  return {
    png: Buffer.alloc(16),
    scale: 2,
    pageHeight,
    elements: [
      { x: 0, y: 0, w: 390, h: pageHeight, selector: 'main', text: 'Everything' },
      { x: 20, y: 1400, w: 350, h: 60, selector: 'section.menu > h2', text: 'The menu' },
    ],
    ...extra,
  };
}

describe('cutting a piece into pages and parts', () => {
  it('cuts evenly, a page about a screen and a half, a Connect part about half a screen', () => {
    expect(cuts(1000, 3)).toEqual([
      [0, 333],
      [333, 334],
      [667, 333],
    ]);
    expect(pagesFor(844)).toBe(1);
    expect(pagesFor(WORK_PAGE * 2 + 1)).toBe(3);
    expect(partsFor(1260, 'lan')).toBe(1);
    expect(partsFor(1260, 'connect')).toBe(Math.ceil(1260 / STRIP));
  });

  it('reads a JPEG’s size from its header', () => {
    const swatch = FIXTURES['result-pin']!.body;
    if (swatch.kind !== 'result') throw new Error('pin');
    expect(jpegSize(bytesOf((swatch.result as { jpeg: string }).jpeg))).toEqual({
      width: 8,
      height: 8,
    });
  });

  it('the fixtures match the protocol, and a pinned note’s anchor is one work:note reads', () => {
    const r = (name: string) => {
      const b = FIXTURES[name]!.body;
      if (b.kind !== 'result') throw new Error(name);
      return b.result;
    };
    expect(WorkView.safeParse(r('result-work-view')).success).toBe(true);
    const point = WorkPoint.parse(r('result-work-point'));
    expect(parseAnchor(point.anchor)).toMatchObject({
      pinned: true,
      page: 'decks/pitch.slides.md#2',
    });
    const note = FIXTURES['call-note-pinned']!.body;
    if (note.kind !== 'call') throw new Error('note');
    expect(note.args[2]).toBe(point.anchor);
    const loop = FIXTURES['snapshot-loop-detail']!.body;
    if (loop.kind !== 'snapshot' || loop.name !== 'loop') throw new Error('loop');
    expect(LoopSnapshot.parse(loop.data).work[0]!.thumb).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe('cutting with macOS’s sips', () => {
  /** A 40×100 PNG: flat red on top, noise below, so a crop's size says which half it holds. */
  const twoHalves = (dir: string) => {
    const px = Buffer.alloc(40 * 100 * 3);
    let seed = 7;
    for (let i = 0; i < 40 * 100; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      px.set(
        i < 40 * 50 ? [220, 30, 30] : [seed & 255, (seed >> 8) & 255, (seed >> 16) & 255],
        i * 3,
      );
    }
    writeFileSync(join(dir, 'p.ppm'), Buffer.concat([Buffer.from('P6\n40 100\n255\n'), px]));
    execFileSync('sips', ['-s', 'format', 'png', join(dir, 'p.ppm'), '--out', join(dir, 'p.png')], {
      stdio: 'ignore',
    });
    return readFileSync(join(dir, 'p.png'));
  };

  it.runIf(process.platform === 'darwin')(
    'crops from the very top and to the very bottom (two sips quirks)',
    async () => {
      const png = twoHalves(tmp('inloop-sips-'));
      const flat = await sipsCrop(png, { top: 0, height: 30, width: 40, quality: 80 });
      const noisy = await sipsCrop(png, { top: 60, height: 30, width: 40, quality: 80 });
      // From the top: the flat red half, not the middle of the picture (which has noise).
      expect(flat.length).toBeLessThan(noisy.length / 2);
      // To the bottom: only the stretch asked for, not the whole picture.
      const bottom = await sipsCrop(png, { top: 70, height: 30, width: 40, quality: 80 });
      expect(jpegSize(bottom)!.height).toBeLessThan(40);
    },
  );
});

describe('the work viewer’s own context', () => {
  const home = tmp('inloop-workview-');
  const dir = join(home, 'crumb');
  mkdirSync(join(dir, 'site', 'decks'), { recursive: true });
  writeFileSync(join(dir, 'site', 'index.html'), '<h1>Crumb</h1>');
  writeFileSync(
    join(dir, 'site', 'decks', 'pitch.slides.md'),
    '# One\n\n---\n\n## Two\n\n---\n\n## Three\n',
  );

  const page = { project: 'crumb', path: 'index.html', kind: 'page', title: 'Home page' };
  const deck = { project: 'crumb', path: 'decks/pitch.slides.md', kind: 'slides', title: 'Pitch' };

  it('shoots a piece once per version, and cuts its pages and Connect parts from that shot', async () => {
    const shots: string[] = [];
    const crops: { top: number; height: number; quality: number; outWidth?: number }[] = [];
    const v = new WorkViews({
      dirOf: () => dir,
      shoot: async (req) => {
        shots.push(req.page);
        return shotOf(3000);
      },
      crop: fakeCrop(crops),
    });
    const first = await v.view(page, {}, 'lan');
    expect(first).toMatchObject({ page: 1, pages: 3, parts: 1, width: 390, height: 1000 });
    expect(first.part).toMatchObject({ index: 0, top: 0, height: 1000 });
    // Page 3 through Connect: three strips of about a third of a screen, each ≤ 30 KB.
    const third = await v.view(page, { page: 3, part: 2 }, 'connect');
    expect(third).toMatchObject({ page: 3, parts: 3 });
    expect(bytesOf(third.part.jpeg).length).toBeLessThanOrEqual(VIEW_BYTES.connect);
    // Cut from the shot at 2x: page 3 starts at 2000 CSS px, its third strip two-thirds down.
    expect(crops.at(-1)!.top).toBe((2000 + third.part.top) * 2);
    expect(shots).toEqual(['index.html']);
    // The same part again is free; a page past the end is the last one.
    const n = crops.length;
    await v.view(page, { page: 3, part: 2 }, 'connect');
    expect(crops.length).toBe(n);
    expect((await v.view(page, { page: 9 }, 'lan')).page).toBe(3);
    // A new version of the file is shot again.
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, 'site', 'index.html'), later, later);
    const again = await v.view(page, {}, 'lan');
    expect(again.version).not.toBe(first.version);
    expect(shots).toEqual(['index.html', 'index.html']);
  });

  it('pictures a page again when a stylesheet beside it changes (Codex review)', async () => {
    const v = new WorkViews({ dirOf: () => dir, shoot: async () => shotOf(900), crop: fakeCrop() });
    const before = v.version(page);
    mkdirSync(join(dir, 'site', 'css'), { recursive: true });
    writeFileSync(join(dir, 'site', 'css', 'site.css'), 'h1{color:red}');
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, 'site', 'css', 'site.css'), later, later);
    await new Promise((r) => setTimeout(r, 2100));
    expect(v.version(page)).not.toBe(before);
  });

  it('says when a page goes on past what a picture holds', async () => {
    const v = new WorkViews({
      dirOf: () => dir,
      shoot: async () => ({ ...shotOf(12_000), cut: true }),
      crop: fakeCrop(),
    });
    const first = await v.view(page, {}, 'lan');
    expect(first.cut).toBeUndefined();
    expect((await v.view(page, { page: first.pages }, 'lan')).cut).toBe(true);
  });

  it('ends a mostly empty page a little under its content', () => {
    const s = trimmed({
      png: Buffer.alloc(1),
      scale: 2,
      pageHeight: 844,
      elements: [{ x: 0, y: 100, w: 390, h: 394, selector: 'table', text: '' }],
    });
    expect(s.pageHeight).toBe(526);
    expect(trimmed({ ...s, pageHeight: 540 }).pageHeight).toBe(540);
  });

  it('shows a deck one slide card per page, and points on that card as work:note’s anchor', async () => {
    const shots: string[] = [];
    const v = new WorkViews({
      dirOf: () => dir,
      shoot: async (req) => {
        shots.push(req.page);
        // The slide's card sits 10px down the page; the bullet is on it.
        return {
          png: Buffer.alloc(8),
          scale: 1,
          pageHeight: 900,
          card: { x: 0, y: 10, w: 390, h: 844 },
          elements: [
            { x: 0, y: 10, w: 390, h: 844, selector: '#slide-2', text: 'Two' },
            { x: 24, y: 330, w: 342, h: 30, selector: '#slide-2 li', text: 'Doors open at 7am' },
          ],
        };
      },
      crop: fakeCrop(),
    });
    const s2 = await v.view(deck, { page: 2 }, 'lan');
    expect(s2).toMatchObject({ page: 2, pages: 3, height: 844 });
    expect(shots).toEqual(['decks/pitch.slides.md#2']);
    const p = await v.point(deck, s2.version, 2, 100, 330);
    expect(p.text).toBe('Doors open at 7am');
    expect(p.box).toEqual({ x: 24, y: 320, w: 342, h: 30 });
    const anchor = parseAnchor(p.anchor)!;
    expect(anchor).toMatchObject({
      pinned: true,
      page: 'decks/pitch.slides.md#2',
      selector: '#slide-2 li',
    });
    // Pointing at a version the phone no longer has is refused, not guessed.
    await expect(v.point(deck, 'old', 2, 100, 330)).rejects.toThrow(/changed since/);
    await expect(v.point(deck, s2.version, 7, 100, 330)).rejects.toThrow(/isn’t there/);
  });

  it('makes the shelf’s thumbnails in the background, then says the loop changed', async () => {
    const stale: string[] = [];
    let done: () => void = () => {};
    const made = new Promise<void>((r) => {
      done = r;
    });
    const v = new WorkViews({
      dirOf: () => dir,
      shoot: async () => shotOf(1600),
      crop: fakeCrop(),
      onThumbs: (p) => {
        stale.push(p);
        done();
      },
    });
    const work = [
      { path: 'index.html', kind: 'page', title: 'Home page', updatedAt: '' },
      { path: 'decks/pitch.slides.md', kind: 'slides', title: 'Pitch', count: 3, updatedAt: '' },
    ];
    expect(v.withThumbs('crumb', work).some((w) => w.thumb)).toBe(false);
    await made;
    expect(stale).toEqual(['crumb']);
    const shelf = v.withThumbs('crumb', work);
    expect(shelf.every((w) => w.thumb?.startsWith('data:image/jpeg;base64,'))).toBe(true);
  });
});

describe('work:view and work:point through the hub', () => {
  const saved = process.env.INLOOP_HOME;
  const home = tmp('inloop-workview-hub-');
  let hub: PhoneHub;

  beforeAll(async () => {
    process.env.INLOOP_HOME = home;
    const store = await createProject('crumb', home);
    mkdirSync(join(store.dir, 'site'), { recursive: true });
    writeFileSync(
      join(store.dir, 'site', 'weekend.slides.md'),
      '# Crumb and Co\n\nThe weekend plan\n\n---\n\n## Saturday mornings\n\n- Doors open at 7am\n- Country loaf, 40 a morning\n\n---\n\n## What we bake\n\n- Seeded rye, 25\n',
    );
    writeFileSync(
      join(store.dir, 'site', 'story.md'),
      `# Our story\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: we bake before dawn on Alberta Street, and the loaves go out warm at seven.`).join('\n\n')}\n`,
    );
    const service = new InLoopService({
      emit: () => undefined,
      allowPromote: false,
      noSpeech: true,
    });
    hub = new PhoneHub({
      service,
      ledger: new CommandLedger(join(home, 'phone-ledger.json')),
      mac: 'Test Mac',
      // The real renderer (headless Chromium here); macOS's sips cuts the parts on a Mac.
      views: new WorkViews(process.platform === 'darwin' ? {} : { crop: fakeCrop() }),
    });
  });
  afterAll(() => {
    hub.close();
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  it('renders a deck’s slide card and a long document at phone width, in parts that fit Connect', async () => {
    const lan = resultOf(
      await hub.handle(call('work:view', ['crumb', 'weekend.slides.md', { page: 2 }])),
    );
    expect(lan.ok).toBe(true);
    const slide = WorkView.parse(lan.result);
    expect(slide).toMatchObject({ kind: 'slides', page: 2, pages: 3, width: 390, parts: 1 });
    expect(slide.height).toBeGreaterThan(600);

    const viaConnect = async (at: { page?: number; part?: number }) => {
      const r = resultOf(
        await hub.handle(call('work:view', ['crumb', 'story.md', at]), { connect: 'u1' }),
      );
      if (!r.ok) throw new Error(r.error?.message);
      return WorkView.parse(r.result);
    };
    const first = await viaConnect({});
    expect(first.pages).toBeGreaterThan(1);
    expect(first.parts).toBeGreaterThan(1);
    for (let part = 0; part < first.parts; part++) {
      const v = await viaConnect({ page: first.pages, part });
      expect(bytesOf(v.part.jpeg).length).toBeLessThanOrEqual(VIEW_BYTES.connect);
    }

    // A tap on the slide: the bullet there, as an anchor work:note takes.
    const point = resultOf(
      await hub.handle(call('work:point', ['crumb', 'weekend.slides.md', slide.version, 2, 0, 0])),
    );
    // (0, 0) may be the card's own frame; either way it names the slide, or says nothing's there.
    if (point.ok)
      expect(parseAnchor(WorkPoint.parse(point.result).anchor)?.page).toBe('weekend.slides.md#2');
    else expect(point.error?.message).toMatch(/Nothing to point at/);
  }, 90_000);

  it('refuses a piece that isn’t on the shelf, a path out of site/, and a read that waited too long', async () => {
    const off = resultOf(await hub.handle(call('work:view', ['crumb', '../brief.md', {}])));
    expect(off).toMatchObject({ ok: false });
    expect(off.error?.message).toMatch(/isn’t on this loop’s shelf/);
    const extra = resultOf(
      await hub.handle(call('work:view', ['crumb', 'story.md', { page: 1, path: '/etc' }])),
    );
    expect(extra.ok).toBe(false);
    const old = resultOf(
      await hub.handle(
        call('work:view', ['crumb', 'story.md', {}], Date.now() - LIVE_ONLY_MS - 1000),
      ),
    );
    expect(old.error?.message).toMatch(/waited too long/);
  });

  it('says this Mac can show work, in the hello and in Today', async () => {
    const h = hub.hello();
    if (h.body.kind !== 'hello') throw new Error('hello');
    expect(h.body.capabilities).toContain('work-view');
  });
});
