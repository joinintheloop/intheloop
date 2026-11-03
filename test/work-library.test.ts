import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serveSite } from '../src/core/builder/screenshot.js';
import {
  isNewSince,
  plainText,
  queryWords,
  snippetOf,
  workLibrary,
  workText,
} from '../src/core/work/library.js';
import { listWork } from '../src/core/work/list.js';
import { isPlaceholder } from '../src/core/work/placeholder.js';
import { CAPABILITIES, PhoneHub, type PhoneService, phoneWorkLibrary } from '../src/phone/hub.js';
import { envelope, PHONE_METHODS, WorkLibrary } from '../src/phone/protocol.js';
import { tmp } from './helpers.js';

const TEMPLATE = readFileSync(
  join(import.meta.dirname, '..', 'templates', 'project', 'site', 'index.html'),
  'utf8',
);
/** What every project made before the marker has, byte for byte. */
const OLD = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>New project</title>
    <style>
      body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; color: #444; }
    </style>
  </head>
  <body>
    <p>Nothing here yet. We'll build it together.</p>
  </body>
</html>
`;

describe('the placeholder page', () => {
  it('is recognised by its marker, and the old one word for word', () => {
    expect(isPlaceholder(TEMPLATE)).toBe(true);
    expect(isPlaceholder(OLD)).toBe(true);
    expect(isPlaceholder(OLD.replace(/\n\s*/g, '\n'))).toBe(true);
  });

  it("isn't confused with real work, even work that says nothing's here", () => {
    expect(isPlaceholder('<h1>Crumb and Co</h1>')).toBe(false);
    expect(isPlaceholder(OLD.replace('New project', 'Bake sale'))).toBe(false);
    expect(isPlaceholder('<p>Nothing here yet. We’ll build it together.</p>')).toBe(false);
  });

  it('is left off the shelf, so a new loop lists nothing', () => {
    const site = join(tmp(), 'site');
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, 'index.html'), TEMPLATE);
    expect(listWork(site)).toEqual([]);
    writeFileSync(join(site, 'index.html'), OLD);
    expect(listWork(site)).toEqual([]);
    writeFileSync(join(site, 'plan.md'), '# The plan\n');
    expect(listWork(site).map((i) => i.path)).toEqual(['plan.md']);
    writeFileSync(join(site, 'index.html'), '<title>Crumb</title><h1>Crumb</h1>');
    expect(listWork(site).map((i) => i.path)).toEqual(['index.html', 'plan.md']);
  });

  it('has no external assets and no plain white page', () => {
    expect(TEMPLATE).not.toMatch(/(src|href)=["']https?:/);
    expect(TEMPLATE).not.toMatch(/@import|url\(/);
    expect(TEMPLATE).toMatch(/background:/);
  });

  // The owner's phone meeting (Nov 1) opened on the old placeholder: a white "Nothing here yet".
  it('is served as the loop’s cover, old or new, and real pages as they are', async () => {
    const dir = join(tmp(), 'sewing');
    mkdirSync(join(dir, 'site'), { recursive: true });
    writeFileSync(
      join(dir, 'plan.md'),
      '# Plan: Stitches on thrifted denim\n\n## Goal\n_Not set yet._\n\n## Phase 1: First\n- [ ] task_aaaaaa: A test patch <b>first</b>\n',
    );
    writeFileSync(
      join(dir, 'project.json'),
      JSON.stringify({ description: 'Embroidery on jackets' }),
    );
    const get = async (body: string) => {
      writeFileSync(join(dir, 'site', 'index.html'), body);
      const { origin, server } = await serveSite(join(dir, 'site'));
      try {
        return await (await fetch(`${origin}/index.html`)).text();
      } finally {
        server.close();
      }
    };
    for (const page of [OLD, TEMPLATE]) {
      const html = await get(page);
      expect(html).not.toContain('Nothing here yet');
      expect(html).toContain('<h1>Stitches on thrifted denim</h1>');
      expect(html).toContain('Embroidery on jackets');
      // Escaped, never markup from the plan.
      expect(html).toContain('A test patch &lt;b&gt;first&lt;/b&gt;');
      expect(html).toContain('<svg');
      expect(html).not.toMatch(/(src|href)=["']https?:/);
      expect(isPlaceholder(html)).toBe(true);
    }
    expect(await get('<title>Crumb</title><h1>Crumb</h1>')).toBe(
      '<title>Crumb</title><h1>Crumb</h1>',
    );
  });
});

function loops() {
  const root = tmp();
  const make = (name: string, files: Record<string, string>, age: Record<string, number> = {}) => {
    const dir = join(root, name);
    mkdirSync(join(dir, 'site', 'decks'), { recursive: true });
    for (const [p, body] of Object.entries(files)) {
      writeFileSync(join(dir, 'site', p), body);
      const t = new Date(Date.parse('2026-10-31T12:00:00Z') - (age[p] ?? 0) * 3_600_000);
      utimesSync(join(dir, 'site', p), t, t);
    }
    return dir;
  };
  return [
    {
      name: 'crumb',
      title: 'Crumb and Co',
      lastMeeting: '2026-10-31T06:00:00.000Z',
      dir: make(
        'crumb',
        {
          'index.html': '<title>Crumb and Co</title><h1>Sourdough every morning</h1>',
          'decks/pitch.slides.md': '# Investor pitch\n---\n## Margins {@margin}\nGross margin 62%',
          'logo.svg': '<svg/>',
          'budget.csv': 'Item,Cost\nFlour,"1,200"\nOven,8000\n',
        },
        { 'index.html': 20, 'decks/pitch.slides.md': 1, 'logo.svg': 2, 'budget.csv': 30 },
      ),
    },
    {
      name: 'party',
      title: 'Mia’s 40th',
      dir: make('party', { 'plan.md': '# Party plan\nThe cake comes from Crumb at 4pm.' }),
    },
    { name: 'fresh', title: 'Learn something', dir: make('fresh', { 'index.html': OLD }) },
  ];
}

describe('the work library', () => {
  it('lists every loop’s work, newest first, new since the last meeting marked', () => {
    const r = workLibrary(loops());
    expect(r.items.map((i) => `${i.project}/${i.path}`)).toEqual([
      'party/plan.md',
      'crumb/decks/pitch.slides.md',
      'crumb/logo.svg',
      'crumb/index.html',
      'crumb/budget.csv',
    ]);
    const by = Object.fromEntries(r.items.map((i) => [i.path, i]));
    expect(by['decks/pitch.slides.md']).toMatchObject({
      isNew: true,
      title: 'Investor pitch',
      count: 2,
      projectTitle: 'Crumb and Co',
    });
    expect(by['index.html']?.isNew).toBe(false);
    // No meeting yet: everything is new.
    expect(by['plan.md']?.isNew).toBe(true);
    expect(r.total).toBe(5);
  });

  it('finds work by title, kind, loop and the words inside', () => {
    const all = loops();
    const find = (query: string, project?: string) =>
      workLibrary(all, { query, ...(project && { project }) }).items.map((i) => i.path);
    expect(find('pitch')).toEqual(['decks/pitch.slides.md']);
    expect(find('powerpoint')).toEqual(['decks/pitch.slides.md']);
    expect(find('logo')).toEqual(['logo.svg']);
    expect(find('spreadsheet')).toEqual(['budget.csv']);
    expect(find('mia')).toEqual(['plan.md']);
    // Inside: a deck's slide, a page's text, a sheet's cells; with the words around it.
    const margin = workLibrary(all, { query: 'margin 62' }).items;
    expect(margin.map((i) => i.path)).toEqual(['decks/pitch.slides.md']);
    expect(margin[0]?.snippet).toContain('Gross margin 62%');
    expect(find('sourdough')).toEqual(['index.html']);
    expect(find('oven')).toEqual(['budget.csv']);
    // Every word must match somewhere; a loop narrows it.
    expect(find('crumb')).toEqual([
      'index.html',
      'decks/pitch.slides.md',
      'logo.svg',
      'budget.csv',
      'plan.md',
    ]);
    expect(find('crumb', 'party')).toEqual(['plan.md']);
    expect(find('pitch nothing')).toEqual([]);
    expect(workLibrary(all, { kinds: ['slides', 'image'] }).items.map((i) => i.kind)).toEqual([
      'slides',
      'image',
    ]);
    expect(workLibrary(all, { limit: 2 })).toMatchObject({ total: 5 });
    expect(workLibrary(all, { limit: 2 }).items).toHaveLength(2);
  });

  it('ranks a title match above a match inside', () => {
    const r = workLibrary(loops(), { query: 'crumb' }).items;
    expect(r[0]?.path).toBe('index.html');
    expect(r.at(-1)).toMatchObject({
      path: 'plan.md',
      snippet: expect.stringContaining('Crumb at 4pm'),
    });
  });

  it('reads text once per version', () => {
    const dir = tmp();
    const f = join(dir, 'a.md');
    writeFileSync(f, '# One\nalpha');
    expect(workText(f, 'doc')).toContain('alpha');
    writeFileSync(f, '# One\nbeta, longer now');
    expect(workText(f, 'doc')).toContain('beta');
    expect(workText(f, 'image')).toBe('');
    expect(workText(join(dir, 'gone.md'), 'doc')).toBe('');
  });

  it('folds the query and makes snippets on word edges', () => {
    expect(queryWords('  Café  "Pitch," ')).toEqual(['cafe', 'pitch']);
    expect(queryWords('a b c d e f g h i j')).toHaveLength(8);
    expect(plainText('# Title {@hero}\n---\n**Bold** [link](http://x)', 'slides')).toBe(
      'Title Bold link',
    );
    const long = `${'word '.repeat(40)}needle ${'more '.repeat(40)}`;
    const s = snippetOf(long, 'needle') ?? '';
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('needle');
    expect(isNewSince('2026-10-02', '2026-10-01')).toBe(true);
    expect(isNewSince('2026-09-30', '2026-10-01')).toBe(false);
    expect(isNewSince('2026-09-30', undefined)).toBe(true);
  });
});

describe('the library on the phone (ADR-084)', () => {
  it('answers work:library through the hub, sized for a phone and for Connect', async () => {
    const asked: unknown[][] = [];
    const big = Array.from({ length: 70 }, (_, n) => ({
      path: `p${n}.md`,
      kind: 'doc',
      title: 'T'.repeat(400),
      updatedAt: '2026-10-31T12:00:00.000Z',
      project: 'crumb',
      projectTitle: 'Crumb and Co',
      isNew: n < 3,
      snippet: 'x'.repeat(900),
      text: 'never sent',
    }));
    const service: PhoneService = {
      call: async (method, args) => {
        asked.push([method, ...args]);
        return { items: big, total: 70 };
      },
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: async () => {
        throw new Error('unused');
      },
    };
    const hub = new PhoneHub({ service });
    const r = await hub.handle(
      envelope('phone', { kind: 'call', method: 'work:library', args: [{ query: 'pitch' }] }),
    );
    if (r.body.kind !== 'result') throw new Error('not a result');
    expect(r.body.ok).toBe(true);
    const lib = WorkLibrary.parse(r.body.result);
    expect(lib.items).toHaveLength(40);
    expect(lib.total).toBe(70);
    expect(lib.items[0]?.title).toHaveLength(200);
    expect(lib.items[0]?.snippet).toHaveLength(240);
    expect(lib.items[0]).not.toHaveProperty('text');
    expect(JSON.stringify(lib).length).toBeLessThan(60_000);
    expect(asked).toEqual([['work:library', { query: 'pitch' }]]);
    expect(CAPABILITIES).toContain('work-search');
    expect(PHONE_METHODS).toContain('work:library');
    hub.close();
  });

  it('keeps an empty or odd answer readable', () => {
    expect(phoneWorkLibrary(undefined)).toEqual({ items: [], total: 0 });
    expect(phoneWorkLibrary({ items: [{ path: 1 }], total: 'x' })).toEqual({ items: [], total: 0 });
  });
});
