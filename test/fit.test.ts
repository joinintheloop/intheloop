import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { phoneCheckText } from '../src/core/builder/builder-tools.js';
import {
  closeBrowser,
  getBrowser,
  serveSite,
  setScreenshotProvider,
} from '../src/core/builder/screenshot.js';
import { commit, gitInit } from '../src/core/project/git.js';
import type { TraceWriter } from '../src/core/trace/writer.js';
import {
  checkFit,
  DESKTOP_VIEWPORT,
  type FitReport,
  fitCounts,
  fitSummary,
  pagesToCheck,
} from '../src/core/work/fit.js';
import { renderWork } from '../src/core/work/render.js';
import { tmp } from './helpers.js';

afterAll(() => closeBrowser());

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const bullets = (n: number) =>
  Array.from({ length: n }, (_, i) => `- Point ${i + 1}, said at some length so it wraps`).join(
    '\n',
  );
const wideTable = `| ${Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`).join(' | ')} |\n|${'---|'.repeat(12)}\n| ${Array.from({ length: 12 }, () => '1,234,567').join(' | ')} |`;

let site = '';
beforeAll(() => {
  site = join(tmp('inloop-fit-'), 'site');
  mkdirSync(site, { recursive: true });
  const files: Record<string, string> = {
    'good.html': `<!doctype html><html><head>${VIEWPORT}<style>body{font:17px system-ui;margin:0;padding:20px}button{padding:14px 20px;font-size:17px}</style></head><body><span class="eyebrow" style="font-size:12px;text-transform:uppercase;letter-spacing:.08em">Open daily</span><h1>Crumb and Co</h1><p>Fresh bread every morning, with a <a href="#x">small link</a> in the sentence.</p><button>Preorder</button></body></html>`,
    'wide.html': `<!doctype html><html><head><style>body{margin:0}</style></head><body><div class="hero" style="width:900px;font-size:20px">A hero that was laid out for a desktop</div><p style="font-size:11px">Fine print nobody can read</p><a class="tiny" href="#" style="display:inline-block;width:20px;height:20px">x</a></body></html>`,
    'clipped.html': `<!doctype html><html><head>${VIEWPORT}<style>body{margin:0;overflow-x:hidden;font-size:16px}</style></head><body><div class="row" style="width:700px">Cut off at the edge, with no sideways scroll to reach it</div><img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" width="1000" height="200" alt="banner"></body></html>`,
    'long.slides.md': `# A deck\n\nThe title\n\n---\n\n## Too much\n\n${bullets(16)}\n\n---\n\n## Just right\n\n${bullets(3)}`,
    'plan.md': `# Plan\n\n${wideTable}\n`,
    'table.html': `<!doctype html><html><head>${VIEWPORT}</head><body style="font-size:16px"><table><tr>${Array.from({ length: 12 }, () => '<td>1,234,567.00</td>').join('')}</tr></table></body></html>`,
    'budget.csv': `Item,Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec\nFlour,${Array.from({ length: 12 }, () => '1200').join(',')}\n`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(site, name), text);
});

const kinds = (r: FitReport | undefined) => (r?.issues ?? []).map((i) => i.kind);
const check = async (pages: string[], viewport?: { width: number; height: number }) =>
  checkFit({ siteDir: site, pages, ...(viewport && { viewport }) });

describe('the phone check (fit.ts)', () => {
  it('passes a page made for phones, inline links and a small capitals label included', async () => {
    const [r] = await check(['good.html']);
    expect(r).toMatchObject({ page: 'good.html', viewport: { width: 390, height: 844 } });
    expect(r!.issues).toEqual([]);
  }, 60_000);

  it('flags a page that is too wide, its small text and tap targets, and no viewport meta', async () => {
    const [r] = await check(['wide.html']);
    const k = kinds(r);
    expect(k).toContain('page-wide');
    expect(k).toContain('cut-off');
    expect(k).toContain('small-text');
    expect(k).toContain('no-viewport');
    const hero = r!.issues.find((i) => i.kind === 'cut-off')!;
    expect(hero.selector).toBe('div.hero');
    expect(hero.message).toMatch(/runs past the edge of a 390px phone/);
    const tap = r!.issues.find((i) => i.kind === 'tap-target')!;
    expect(tap).toMatchObject({ severity: 'warning', selector: 'a.tiny' });
    expect(r!.issues.find((i) => i.kind === 'small-text')!.message).toMatch(/11px text/);
  }, 60_000);

  it('finds content cut off even when the page hides sideways scrolling, and wide images', async () => {
    const [r] = await check(['clipped.html']);
    expect(kinds(r)).not.toContain('page-wide');
    expect(r!.issues.find((i) => i.kind === 'cut-off')?.selector).toBe('div.row');
    expect(r!.issues.find((i) => i.kind === 'image-wide')?.message).toMatch(/1000px wide/);
  }, 60_000);

  it('says which slide of a deck is taller than a phone screen, and only that one', async () => {
    const [r] = await check(['long.slides.md']);
    const tall = r!.issues.filter((i) => i.kind === 'slide-tall');
    expect(tall).toHaveLength(1);
    expect(tall[0]).toMatchObject({ selector: '#slide-2', severity: 'problem' });
    expect(tall[0]!.message).toMatch(/^Slide 2 is taller than a phone screen/);
    // The rendered deck itself is phone-ready: big text, nothing wide, no viewport complaint.
    expect(r!.issues.filter((i) => i.kind !== 'slide-tall')).toEqual([]);
    // Wide, the same slide overflows its 16:9 frame.
    const [d] = await check(['long.slides.md'], DESKTOP_VIEWPORT);
    expect(d!.issues.filter((i) => i.kind === 'slide-tall').map((i) => i.selector)).toEqual([
      '#slide-2',
    ]);
  }, 60_000);

  it('keeps wide tables in their own scroll box in documents and sheets, not in raw HTML', async () => {
    const reports = await check(['plan.md', 'budget.csv', 'table.html']);
    const by = (p: string) => reports.find((r) => r.page === p);
    expect(by('plan.md')!.issues).toEqual([]);
    expect(by('budget.csv')!.issues).toEqual([]);
    expect(kinds(by('table.html'))).toContain('page-wide');
  }, 60_000);

  it('works through the Mac app’s screenshot provider: the page posts its own issues', async () => {
    const asked: { fullPage: boolean; width: number }[] = [];
    setScreenshotProvider(async (req) => {
      asked.push({ fullPage: req.fullPage, width: req.width });
      const ctx = await (await getBrowser()).newContext({
        viewport: { width: req.width, height: req.height },
      });
      try {
        const page = await ctx.newPage();
        await page.goto(req.url, { waitUntil: 'load' });
        await page.waitForTimeout(200);
        return await page.screenshot();
      } finally {
        await ctx.close();
      }
    });
    try {
      const reports = await check(['wide.html', 'good.html']);
      expect(kinds(reports[0])).toEqual(expect.arrayContaining(['page-wide', 'no-viewport']));
      expect(reports[1]!.issues).toEqual([]);
      // Measured at the phone's own size, never grown to the page's height.
      expect(asked).toEqual([
        { fullPage: false, width: 390 },
        { fullPage: false, width: 390 },
      ]);
    } finally {
      setScreenshotProvider(undefined);
    }
  }, 60_000);

  it('skips what it cannot measure (images, PDFs, paths out of the site)', async () => {
    expect(await check(['logo.png', 'menu.pdf', '../secret.html'])).toEqual([]);
  });
});

describe('what a commit asks the check to look at', () => {
  it('the work it touched under site/, and every HTML page when a stylesheet changed', () => {
    expect(pagesToCheck(site, ['plan.md', 'site/long.slides.md', 'site/gone.html'])).toEqual([
      'long.slides.md',
    ]);
    const all = pagesToCheck(site, ['site/styles.css'].concat(['site/budget.csv']), 4);
    expect(all[0]).toBe('budget.csv');
    expect(all).toHaveLength(4);
    expect(all.slice(1).every((p) => p.endsWith('.html'))).toBe(true);
  });

  it('summarises in plain language, problems before warnings', () => {
    const reports: FitReport[] = [
      {
        page: 'index.html',
        viewport: { width: 390, height: 844 },
        issues: [
          { kind: 'tap-target', severity: 'warning', message: 'small', selector: 'a' },
          { kind: 'page-wide', severity: 'problem', message: 'too wide' },
        ],
      },
    ];
    expect(fitCounts(reports)).toEqual({ problems: 1, warnings: 1 });
    expect(fitSummary(reports).split('\n')).toEqual([
      'Phone check (390×844) on index.html: 1 problem, 1 warning.',
      '- index.html: too wide',
      '- index.html (warning): small [a]',
    ]);
    expect(fitSummary([{ ...reports[0]!, issues: [] }])).toBe(
      'Phone check (390×844): index.html fit a phone.',
    );
  });
});

describe('decks on a phone (ADR-061)', () => {
  it('one markup for both layouts: the phone query, card height and slide ids', () => {
    const html = renderWork('d.slides.md', '# A\n---\n## B\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('@media (max-width:700px),(max-aspect-ratio:4/5)');
    expect(html).toContain('--card-h');
    expect(html).toContain('id="slide-2"');
    expect(html).toMatch(/<div class="table-wrap"><table id="s2-2"/);
  });

  it('opens on the slide in the hash, follows the card in view, and keeps it across a resize', async () => {
    const { origin, server } = await serveSite(site);
    const ctx = await (await getBrowser()).newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await ctx.newPage();
      await page.goto(`${origin}/long.slides.md#3`);
      await page.waitForTimeout(100);
      const at = () =>
        page.evaluate(() => ({
          hash: location.hash,
          on: document.querySelector('.slide.on')?.id,
          y: Math.round(scrollY),
          top: Math.round(
            (document.querySelector('.slide.on') as HTMLElement).getBoundingClientRect().top +
              scrollY,
          ),
          cardH: getComputedStyle(document.documentElement).getPropertyValue('--card-h'),
        }));
      let a = await at();
      expect(a).toMatchObject({ hash: '#3', on: 'slide-3', cardH: '844px' });
      expect(a.y).toBe(a.top);
      // The person scrolls up to the first card: the deck says so.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForTimeout(150);
      expect(await at()).toMatchObject({ hash: '#1', on: 'slide-1' });
      // The app's Next.
      await page.evaluate(() => postMessage({ type: 'inloop:slide', go: 'next' }, '*'));
      await page.waitForTimeout(900);
      a = await at();
      expect(a).toMatchObject({ hash: '#2', on: 'slide-2' });
      expect(Math.abs(a.y - a.top)).toBeLessThan(3);
      // A tall window (the Mac's full-page shot) doesn't stretch the cards.
      await page.setViewportSize({ width: 390, height: 4000 });
      await page.waitForTimeout(100);
      expect((await at()).cardH).toBe('844px');
      // Wide again: one 16:9 slide, the same one.
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(100);
      const shown = await page.evaluate(() =>
        [...document.querySelectorAll('.slide')].map((x) => getComputedStyle(x).display),
      );
      expect(shown).toEqual(['none', 'flex', 'none']);
    } finally {
      await ctx.close();
      server.close();
    }
  }, 60_000);
});

describe('the builder gets the check back (commit_task)', () => {
  it('checks the pages a commit touched and says what to fix, traced as work.fit', async () => {
    const dir = tmp('inloop-fit-commit-');
    await gitInit(dir);
    mkdirSync(join(dir, 'site'));
    writeFileSync(join(dir, 'site', 'index.html'), '<p style="width:800px">Too wide</p>');
    writeFileSync(join(dir, 'site', 'notes.txt'), 'not a page');
    const sha = (await commit(dir, 'Add a page', {}, ['site']))!;
    const emit = vi.fn();
    const trace = { emit } as unknown as TraceWriter;
    const said = await phoneCheckText({ dir, sha, trace });
    expect(said).toMatch(/^Phone check \(390×844\) on index\.html: \d problems?/);
    expect(said).toMatch(/scrolls sideways/);
    expect(said).toMatch(/no <meta name="viewport"/);
    expect(emit).toHaveBeenCalledWith(
      'work.fit',
      expect.objectContaining({ sha, pages: ['index.html'], problems: expect.any(Number) }),
    );
  }, 60_000);

  it('never fails the commit: a check that breaks or is slow says so in a line', async () => {
    const trace = { emit: vi.fn() } as unknown as TraceWriter;
    const broken = await phoneCheckText({
      dir: '/nowhere',
      sha: 'abc1234',
      trace,
      check: async () => {
        throw new Error('no browser');
      },
    });
    expect(broken).toBe("Phone check: couldn't run (no browser).");
    const slow = await phoneCheckText({
      dir: '/nowhere',
      sha: 'abc1234',
      trace,
      timeoutMs: 20,
      check: () => new Promise(() => {}),
    });
    expect(slow).toMatch(/took too long/);
    const paused = new AbortController();
    const quiet = phoneCheckText({
      dir: '/nowhere',
      sha: 'abc1234',
      trace,
      signal: paused.signal,
      check: () => new Promise(() => {}),
    });
    paused.abort();
    expect(await quiet).toBe('');
    expect(
      await phoneCheckText({ dir: '/nowhere', sha: 'abc', trace, check: async () => [] }),
    ).toBe('');
  });
});

describe('sheets on a phone', () => {
  it('freezes the first column only when it is short enough not to cover the rest (Codex review)', async () => {
    writeFileSync(
      join(site, 'links.csv'),
      `Link,Clicks,Sales\nhttps://example.com/a/very/long/path/that/never/breaks/anywhere/at/all,12,3\n`,
    );
    const { origin, server } = await serveSite(site);
    const ctx = await (await getBrowser()).newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await ctx.newPage();
      await page.goto(`${origin}/links.csv`);
      const position = () =>
        page.evaluate(() => getComputedStyle(document.querySelector('#cell-A2')!).position);
      // Too long to freeze: it scrolls with the rest instead of covering them.
      expect(await position()).toBe('static');
      await page.goto(`${origin}/budget.csv`);
      expect(await position()).toBe('sticky');
    } finally {
      await ctx.close();
      server.close();
    }
  }, 60_000);
});
