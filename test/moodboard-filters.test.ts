import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MoodPin } from '../src/app/shared/ipc.js';
import {
  applyFilter,
  filterCounts,
  filterOf,
  settleFilter,
  visibleFilters,
} from '../src/app/shared/mood-filter.js';
import { fileInbox, sortPrompt } from '../src/core/moodboard/filing.js';
import { saveToInbox } from '../src/core/moodboard/inbox.js';
import { MoodboardKeeper } from '../src/core/moodboard/keeper.js';
import { classifyLink, linkKindFor } from '../src/core/moodboard/link-kind.js';
import type { AskRequest, MoodModel } from '../src/core/moodboard/model.js';
import { addItem, backfillLinkKinds, boardDir, readItems } from '../src/core/moodboard/store.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

/** A home with a loop (crumb), its sub-loop (crumb-launch) and the account. */
async function home2(): Promise<string> {
  const home = tmp();
  await createProject('crumb', home, { title: 'Crumb and Co website' });
  await createProject('crumb-launch', home, { title: 'Launch party', parent: 'crumb' });
  return home;
}

const pin = (p: Partial<MoodPin> & Pick<MoodPin, 'id' | 'kind'>): MoodPin => ({
  addedBy: 'you',
  addedAt: '2026-10-31T00:00:00.000Z',
  ...p,
});

describe('what a link is, from its address (ADR-056 filters)', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abc', 'video'],
    ['https://youtu.be/abc', 'video'],
    ['https://m.youtube.com/shorts/abc', 'video'],
    ['https://vimeo.com/123', 'video'],
    ['https://www.instagram.com/reel/abc/', 'video'],
    ['https://example.com/videos/launch', 'video'],
    ['https://maps.apple.com/?q=Alberta+Street', 'place'],
    ['https://www.google.com/maps/place/Tartine', 'place'],
    ['https://maps.google.co.uk/?q=x', 'place'],
    ['https://maps.app.goo.gl/abc', 'place'],
    ['https://www.yelp.com/biz/tartine-bakery-san-francisco', 'place'],
    ['https://www.airbnb.com/rooms/123', 'place'],
    ['https://www.etsy.com/listing/1234/linen-bag', 'product'],
    ['https://www.amazon.co.uk/Linen-Bag/dp/B000123', 'product'],
    ['https://shop.example.com/products/linen-bag', 'product'],
    ['https://www.nytimes.com/2026/09/30/dining/sourdough.html', 'news'],
    ['https://www.bbc.co.uk/news/business-123', 'news'],
    ['https://news.example.org/today', 'news'],
    ['https://example.com/news/bakeries', 'news'],
    ['https://medium.com/@ana/why-bread', 'article'],
    ['https://breadletters.substack.com/p/why-small-bakeries-win', 'article'],
    ['https://example.com/blog/how-we-bake', 'article'],
    ['https://example.com/2024/05/how-we-bake', 'article'],
    ['https://en.wikipedia.org/wiki/Sourdough', 'article'],
  ])('%s is %s', (url, kind) => {
    expect(classifyLink(url)).toBe(kind);
  });

  it.each([
    'https://www.tartinebakery.com/',
    'https://www.instagram.com/crumbandco',
    'https://fonts.google.com/specimen/Fraunces',
    'https://www.amazon.com/',
    'https://www.bbc.co.uk/food',
    'not a url',
    '',
  ])('%s doesn’t say', (url) => {
    expect(classifyLink(url)).toBeUndefined();
  });

  it('lets the address win over what Claude said, and is a page when neither says', () => {
    expect(linkKindFor('https://www.youtube.com/watch?v=a', 'article')).toBe('video');
    expect(linkKindFor('https://example.com/menu', 'news')).toBe('news');
    expect(linkKindFor('https://example.com/menu', 'nonsense')).toBe('page');
    expect(linkKindFor('https://example.com/menu')).toBe('page');
  });
});

describe('the filter chips', () => {
  const mixed: MoodPin[] = [
    pin({ id: 'a', kind: 'image', title: 'Bakery window' }),
    pin({ id: 'b', kind: 'image' }),
    pin({ id: 'c', kind: 'link', url: 'https://x.com/news/1', linkKind: 'news' }),
    pin({ id: 'd', kind: 'link', url: 'https://x.com/', linkKind: 'page' }),
    // An older link the backfill hasn't reached is a site, never lost.
    pin({ id: 'e', kind: 'link', url: 'https://y.com/' }),
    pin({ id: 'f', kind: 'note', text: 'Warm, never stock photos' }),
    pin({ id: 'g', kind: 'quote', text: 'Bread is kind' }),
    pin({ id: 'h', kind: 'color', color: '#a34a24', title: 'Crust' }),
    pin({ id: 'i', kind: 'file', name: 'Menu.pdf' }),
  ];

  it('counts each kind, notes and quotes together, and every pin under one chip', () => {
    const counts = filterCounts(mixed);
    expect(Object.fromEntries(counts)).toEqual({
      all: 9,
      photos: 2,
      news: 1,
      sites: 2,
      notes: 2,
      colors: 1,
      files: 1,
    });
    expect(filterOf({ kind: 'link', linkKind: 'video' })).toBe('videos');
  });

  it('shows only the chips with something under them, in order, and none for one kind', () => {
    expect(visibleFilters(mixed).map((c) => `${c.label} ${c.count}`)).toEqual([
      'All 9',
      'Photos 2',
      'News 1',
      'Sites 2',
      'Notes 2',
      'Colors 1',
      'Files 1',
    ]);
    expect(
      visibleFilters([pin({ id: 'a', kind: 'image' }), pin({ id: 'b', kind: 'image' })]),
    ).toEqual([]);
    expect(visibleFilters([])).toEqual([]);
  });

  it('filters a sub-loop’s own pins and its loop’s together, and finds by any word', () => {
    const own = [
      pin({ id: 'o1', kind: 'image', title: 'Lantern light' }),
      pin({ id: 'o2', kind: 'note', text: 'Free bread' }),
    ];
    const above = [
      pin({
        id: 'p1',
        kind: 'image',
        why: 'Warm light',
        inheritedFrom: { key: 'crumb', title: 'Crumb and Co' },
      }),
      pin({
        id: 'p2',
        kind: 'link',
        url: 'https://www.youtube.com/watch?v=x',
        linkKind: 'video',
        inheritedFrom: { key: 'crumb', title: 'Crumb and Co' },
      }),
    ];
    const all = [...own, ...above];
    expect(applyFilter(all, 'photos').map((p) => p.id)).toEqual(['o1', 'p1']);
    expect(applyFilter(all, 'videos').map((p) => p.id)).toEqual(['p2']);
    expect(applyFilter(all, 'all', 'LIGHT').map((p) => p.id)).toEqual(['o1', 'p1']);
    expect(applyFilter(all, 'photos', 'warm light').map((p) => p.id)).toEqual(['p1']);
    expect(applyFilter(all, 'all', 'youtube').map((p) => p.id)).toEqual(['p2']);
    expect(applyFilter(all, 'notes', 'lantern')).toEqual([]);
    expect(filterCounts(all).get('photos')).toBe(2);
  });

  it('falls back to All when the remembered chip is gone or unknown', () => {
    expect(settleFilter('photos', mixed)).toBe('photos');
    expect(settleFilter('videos', mixed)).toBe('all');
    expect(settleFilter('bogus', mixed)).toBe('all');
    expect(settleFilter(null, mixed)).toBe('all');
  });
});

describe('link kinds on the board', () => {
  it('are set when a link is pinned, and kept when it moves', async () => {
    const home = await home2();
    const yt = addItem('crumb', { kind: 'link', url: 'https://youtu.be/x', addedBy: 'you' }, home);
    const site = addItem(
      'crumb',
      { kind: 'link', url: 'https://tartine.com/', addedBy: 'you' },
      home,
    );
    const said = addItem(
      'crumb',
      { kind: 'link', url: 'https://tartine.com/menu', linkKind: 'product', addedBy: 'you' },
      home,
    );
    const note = addItem('crumb', { kind: 'note', text: 'x', addedBy: 'you' }, home);
    expect([yt.linkKind, site.linkKind, said.linkKind, note.linkKind]).toEqual([
      'video',
      'page',
      'product',
      undefined,
    ]);
  });

  it('are filled in for older links when the board opens, once, with no model call', async () => {
    const home = await home2();
    const file = join(boardDir('crumb', home), 'items.json');
    addItem('crumb', { kind: 'note', text: 'keep me', addedBy: 'you' }, home);
    // A board written before links had kinds.
    const old = JSON.parse(readFileSync(file, 'utf8'));
    old.items.push(
      {
        id: 'old1',
        kind: 'link',
        url: 'https://www.nytimes.com/2026/01/01/x.html',
        addedBy: 'you',
        addedAt: 'x',
      },
      { id: 'old2', kind: 'link', url: 'https://tartine.com/', addedBy: 'you', addedAt: 'x' },
    );
    writeFileSync(file, JSON.stringify(old));
    let asked = 0;
    const keeper = new MoodboardKeeper({
      onChange: () => {},
      home: () => home,
      model: () =>
        (async () => {
          asked++;
          return { json: {}, costUsd: 0 };
        }) as MoodModel,
    });
    const v = keeper.view('crumb');
    expect(v.pins.find((p) => p.id === 'old1')?.linkKind).toBe('news');
    expect(v.pins.find((p) => p.id === 'old2')?.linkKind).toBe('page');
    expect(
      readItems('crumb', home)
        .filter((i) => i.linkKind)
        .map((i) => i.id),
    ).toEqual(['old1', 'old2']);
    // Nothing left to fill: the file isn't written again.
    const before = statSync(file).mtimeMs;
    expect(backfillLinkKinds('crumb', home)).toBe(0);
    keeper.view('crumb');
    expect(statSync(file).mtimeMs).toBe(before);
    expect(asked).toBe(0);
  });

  it('a sub-loop’s board carries its loop’s pins, tagged, and fills their kinds too', async () => {
    const home = await home2();
    addItem('crumb-launch', { kind: 'note', text: 'Free bread', addedBy: 'you' }, home);
    const file = join(boardDir('crumb', home), 'items.json');
    mkdirSync(boardDir('crumb', home), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        items: [
          { id: 'up1', kind: 'link', url: 'https://vimeo.com/1', addedBy: 'you', addedAt: 'x' },
        ],
      }),
    );
    addItem(null, { kind: 'color', color: '#a34a24', addedBy: 'you' }, home);
    const keeper = new MoodboardKeeper({ onChange: () => {}, home: () => home });
    const sub = keeper.view('crumb-launch');
    expect(sub.pins.map((p) => p.kind)).toEqual(['note']);
    expect(sub.fromAbove).toEqual([
      expect.objectContaining({
        id: 'up1',
        linkKind: 'video',
        inheritedFrom: { key: 'crumb', title: 'Crumb and Co website' },
      }),
    ]);
    // The account's pins stay on the account's board; a loop's board has nothing from above.
    expect(keeper.view('crumb').fromAbove).toBeUndefined();
    expect(keeper.view(null).fromAbove).toBeUndefined();
  });
});

describe('the filer says what a link is in the sort it already makes', () => {
  it('asks only about links whose address doesn’t say, and the address wins', async () => {
    const home = await home2();
    const vague = saveToInbox(
      {
        from: 'share',
        kind: 'link',
        url: 'https://bakerylife.example/why-we-rise',
        title: 'Why we rise',
      },
      home,
    );
    const yt = saveToInbox(
      { from: 'share', kind: 'link', url: 'https://www.youtube.com/watch?v=a', title: 'Shaping' },
      home,
    );
    const note = saveToInbox({ from: 'phone', kind: 'text', text: 'warm' }, home);
    const asked: AskRequest[] = [];
    const model: MoodModel = async (req) => {
      asked.push(req);
      return {
        json: {
          placements: [
            { id: vague.id, board: 'crumb', reason: 'about the bakery', linkKind: 'article' },
            { id: yt.id, board: 'crumb', reason: 'shaping bread', linkKind: 'article' },
            { id: note.id, board: 'account', reason: 'general taste', linkKind: 'news' },
          ],
        },
        costUsd: 0,
      };
    };
    await fileInbox({ home, model });
    expect(asked).toHaveLength(1);
    const prompt = asked[0]!.text;
    expect(prompt).toMatch(new RegExp(`${vague.id}:[^\\n]*also say what it is`));
    expect(prompt).not.toMatch(new RegExp(`${yt.id}:[^\\n]*also say what it is`));
    const props = (
      asked[0]!.schema as {
        properties: {
          placements: { items: { properties: Record<string, unknown>; required: string[] } };
        };
      }
    ).properties.placements.items;
    expect(props.properties.linkKind).toBeDefined();
    expect(props.required).not.toContain('linkKind');
    const crumb = readItems('crumb', home);
    expect(crumb.find((i) => i.id === vague.id)?.linkKind).toBe('article');
    expect(crumb.find((i) => i.id === yt.id)?.linkKind).toBe('video');
    expect(readItems(null, home).find((i) => i.id === note.id)?.linkKind).toBeUndefined();
  });

  it('leaves the instruction out when no link needs it', () => {
    const p = sortPrompt(
      [{ v: 1, id: 'a', savedAt: 'x', from: 'phone', target: null, kind: 'text', text: 'hi' }],
      [],
      [],
      new Map(),
    );
    expect(p).not.toContain('linkKind');
  });
});
