import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serveSite, shotPath } from '../src/core/builder/screenshot.js';
import { pageOf } from '../src/core/meeting/changes.js';
import { listWork } from '../src/core/work/list.js';
import { colName, kindOf, parseCsv, renderWork, splitSlides } from '../src/core/work/render.js';
import { tmp } from './helpers.js';

describe('kinds of work', () => {
  it('tells pages, decks, documents, sheets, images and PDFs apart', () => {
    expect(
      [
        'index.html',
        'pitch.slides.md',
        'plan.md',
        'budget.csv',
        'logo.png',
        'menu.pdf',
        'app.js',
      ].map(kindOf),
    ).toEqual(['page', 'slides', 'doc', 'sheet', 'image', 'pdf', undefined]);
  });
});

describe('spreadsheets', () => {
  it('parses quoted fields, doubled quotes and commas in quotes', () => {
    expect(parseCsv('Item,Cost\n"Tent, large",250\n"The ""good"" cake",80\n')).toEqual([
      ['Item', 'Cost'],
      ['Tent, large', '250'],
      ['The "good" cake', '80'],
    ]);
    expect(colName(0)).toBe('A');
    expect(colName(27)).toBe('AB');
  });

  it('renders cells with addresses to pin, numbers right-aligned, and a highlighted total', () => {
    const html = renderWork('budget.csv', 'Item,Cost\nFood,500\nTotal,500\n');
    expect(html).toContain('id="cell-B2" class="num">500');
    expect(html).toContain('<tr class="total">');
    expect(html).toContain('id="cell-A1"');
  });

  it('escapes cell text (the builder writes it, so it is untrusted)', () => {
    expect(renderWork('x.csv', 'A\n<script>alert(1)</script>\n')).toContain('&lt;script&gt;');
  });
});

describe('slide decks', () => {
  const deck =
    '# Mia’s 40th\n\nA garden party\n\n---\n\n## Budget\n\n- Food $500\n- Drinks $280\n\nNote: say the total first\n\n---\n\n## Next\n\n- Book the tent';
  it('splits slides on --- and keeps speaker notes out of view', () => {
    const s = splitSlides(deck);
    expect(s).toHaveLength(3);
    expect(s[1]!.notes).toBe('say the total first');
    expect(s[1]!.body).not.toContain('Note:');
  });

  it('renders one section per slide with ids, a title slide, and slide-to-slide navigation', () => {
    const html = renderWork('party.slides.md', deck);
    expect(html.match(/class="slide/g)).toHaveLength(3);
    expect(html).toContain('id="slide-2"');
    expect(html).toContain('class="slide title"');
    expect(html).toContain('inloop:slide-at');
  });
});

describe('documents', () => {
  it('renders Markdown with ids on every block', () => {
    const html = renderWork('plan.md', '# Plan\n\nBook the venue.\n\n- Tent\n- Chairs');
    expect(html).toContain('<title>Plan</title>');
    expect(html).toMatch(/<h1 id="para-1"/);
    expect(html).toMatch(/<li id="para-\d+">Tent/);
  });
});

describe('the Work shelf', () => {
  it('lists what a person would look at, home page first, then newest; skips page assets', () => {
    const site = join(tmp(), 'site');
    mkdirSync(join(site, 'assets'), { recursive: true });
    writeFileSync(join(site, 'index.html'), '<title>Mia’s 40th</title>');
    writeFileSync(join(site, 'budget.csv'), 'Item,Cost\nFood,500\nDrinks,280\n');
    writeFileSync(join(site, 'pitch.slides.md'), '# Pitch\n---\n## Two\n---\n## Three');
    writeFileSync(join(site, 'plan.md'), '# The plan\n');
    writeFileSync(join(site, 'assets', 'photo.png'), 'x');
    writeFileSync(join(site, 'styles.css'), 'x');
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(site, 'plan.md'), old, old);
    const items = listWork(site);
    const paths = items.map((i) => i.path);
    expect(paths[0]).toBe('index.html');
    expect(paths.at(-1)).toBe('plan.md');
    expect([...paths].sort()).toEqual(['budget.csv', 'index.html', 'pitch.slides.md', 'plan.md']);
    expect(items.find((i) => i.kind === 'slides')).toMatchObject({ title: 'Pitch', count: 3 });
    expect(items.find((i) => i.kind === 'sheet')).toMatchObject({ title: 'Budget', count: 2 });
    expect(items[0]).toMatchObject({ title: 'Mia’s 40th', kind: 'page' });
  });

  it('serves decks, documents and sheets as pages, so the stage and screenshots show them', async () => {
    const site = join(tmp(), 'site');
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, 'budget.csv'), 'Item,Cost\nFood,500\n');
    const { origin, server } = await serveSite(site);
    try {
      const r = await fetch(`${origin}/budget.csv`);
      expect(r.headers.get('content-type')).toContain('text/html');
      expect(await r.text()).toContain('id="cell-B2"');
    } finally {
      server.close();
    }
  });

  it('frames an image on its own page for screenshots, since a bare SVG never finishes one', async () => {
    const site = join(tmp(), 'site');
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, 'mark one.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(shotPath('mark one.svg')).toBe('mark one.svg?frame');
    expect(shotPath('pitch.slides.md#3')).toBe('pitch.slides.md#3');
    const { origin, server } = await serveSite(site);
    try {
      const framed = await fetch(`${origin}/mark%20one.svg?frame`);
      expect(framed.headers.get('content-type')).toContain('text/html');
      expect(await framed.text()).toContain('<img src="/mark%20one.svg"');
      const bare = await fetch(`${origin}/mark%20one.svg`);
      expect(bare.headers.get('content-type')).toBe('image/svg+xml');
    } finally {
      server.close();
    }
  });

  it('opens a change to a sheet or deck on that sheet or deck', () => {
    expect(pageOf(['site/budget.csv', 'plan.md'])).toBe('budget.csv');
    expect(pageOf(['site/styles.css', 'site/pitch.slides.md'])).toBe('pitch.slides.md');
    expect(pageOf(['site/about.html', 'site/budget.csv'])).toBe('about.html');
  });
});

describe('presenting new work in a meeting', () => {
  it('shows a new deck live on stage, and a page change as a before/after', async () => {
    const { createProject } = await import('../src/core/project/scaffold.js');
    const { commit, head } = await import('../src/core/project/git.js');
    const { prepareMeeting } = await import('../src/core/meeting/prepare.js');
    const store = await createProject('present1', tmp(), { kind: 'event' });
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await head(store.dir))!,
    });
    store.write('site/family.slides.md', '# Mia’s 40th\n---\n## Budget');
    await commit(store.dir, 'A deck for the family', { 'InLoop-Run': 'run_b' }, ['site']);
    store.write('site/index.html', '<h1>Party</h1>');
    await commit(store.dir, 'A home page', { 'InLoop-Run': 'run_b' }, ['site']);
    const script = await prepareMeeting(store, 'mtg_b');
    const changes = script.segments.filter((s) => s.id.startsWith('change-'));
    expect(changes.map((s) => s.stage.kind)).toEqual(['site', 'before_after']);
    expect(changes[0]!.stage).toMatchObject({ kind: 'site', page: 'family.slides.md' });
  });
});

describe('review fixes (Codex, PR 36)', () => {
  it('renders a very large sheet without overflowing the call stack', () => {
    const csv = `A,B\n${'1,2\n'.repeat(150_000)}`;
    expect(() => renderWork('big.csv', csv)).not.toThrow();
  });

  it('lists work without following symlinks out of site/ or failing on a broken one', async () => {
    const { symlinkSync } = await import('node:fs');
    const root = tmp();
    const site = join(root, 'site');
    mkdirSync(site, { recursive: true });
    writeFileSync(join(root, 'secret.md'), '# Secret');
    writeFileSync(join(site, 'plan.md'), '# Plan');
    symlinkSync(join(root, 'secret.md'), join(site, 'leak.md'));
    symlinkSync(join(root, 'missing.md'), join(site, 'broken.md'));
    expect(listWork(site).map((i) => i.path)).toEqual(['plan.md']);
  });

  it('keeps a deck slide on a pin', async () => {
    const { parseAnchor } = await import('../src/core/meeting/anchor.js');
    expect(
      parseAnchor(JSON.stringify({ pinned: true, page: 'pitch.slides.md#3', selector: '#s3-1' }))
        ?.page,
    ).toBe('pitch.slides.md#3');
  });
});
