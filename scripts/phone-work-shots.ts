/**
 * Renders the demo bakery's work at phone width with the real work viewer (ADR-067 phase C) for
 * the phone's fixtures: `ios/Fixtures/demo/work/` gets each piece's pages as JPEGs and an
 * `index.json` (sizes, versions, and what a tap can land on), and the demo Crumb loop's shelf
 * gets thumbnails. The fixture Mac answers `work:view` and `work:point` from these.
 *
 *   npx tsx scripts/phone-work-shots.ts
 *
 * macOS only (sips cuts the pictures). The temp site it renders from is removed after.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { PHONE_WIDTH, shootFull, sipsCrop } from '../src/phone/stage-render.js';
import { cuts, pagesFor, trimmed } from '../src/phone/work-view.js';

const root = join(import.meta.dirname, '..');
const out = join(root, 'ios', 'Fixtures', 'demo', 'work');
const tmp = mkdtempSync(join(tmpdir(), 'inloop-work-shots-'));
const site = join(tmp, 'site');

const MENU = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Menu</title><style>
:root{--flour:#fbf6ee;--crust:#8a4b24;--ink:#2b211b;--soft:#6f6157}
body{margin:0;font:17px/1.5 -apple-system,Arial,sans-serif;color:var(--ink);background:var(--flour)}
header{padding:28px 24px;background:linear-gradient(160deg,#f3e2c7,#e9c99c)}
h1{margin:0;font:700 34px Georgia,serif;color:var(--crust)}main{padding:8px 20px 40px}
h2{font:700 21px Georgia,serif;margin:26px 0 8px}ul{list-style:none;margin:0;padding:0}
li{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px dashed #e2d3bd}
li span{color:var(--soft);white-space:nowrap}p{color:var(--soft)}
</style></head><body><header><h1>The menu</h1><p>Baked before dawn, gone by two.</p></header><main>
<h2>Breads</h2><ul><li>Country sourdough<span>£5.50</span></li><li>Seeded rye<span>£6.00</span></li><li>Spelt and honey<span>£5.80</span></li><li>Olive fougasse<span>£4.20</span></li></ul>
<h2>Pastries</h2><ul><li>Cardamom buns<span>£3.20</span></li><li>Almond croissant<span>£3.60</span></li><li>Pain au chocolat<span>£3.10</span></li><li>Morning bun<span>£3.40</span></li></ul>
<h2>Cookies and cake</h2><ul><li>Brown butter cookies<span>£2.40</span></li><li>Olive oil cake, slice<span>£3.80</span></li><li>Ginger loaf, slice<span>£3.20</span></li></ul>
<h2>To drink</h2><ul><li>Filter coffee<span>£2.60</span></li><li>Flat white<span>£3.20</span></li><li>Chai<span>£3.20</span></li></ul>
<p>Everything is baked here on Mill Street. Ask about allergens at the counter.</p></main></body></html>`;

const PITCH = `# Crumb and Co

Sourdough for Mill Street, baked at dawn

---

## Why a bakery here {@why}

- 3,000 people walk past the corner every morning {@walk}
- The nearest real bread is a bus ride away
- Coffee shops on the street sell out of pastries by nine

---

## What we bake

- Country loaf, 40 a morning {@country}
- Seeded rye, 25
- Cardamom buns and almond croissants

---

## Preorders

- Order by Thursday 6 pm, collect Saturday from 8 {@preorder}
- Half of Saturday's bread is sold before we open
- No waste: we bake to the orders

---

## The numbers

- £1,850 a week at full Saturday
- Flour, butter and energy: 31%
- Break-even in month seven

---

## What we need

- £18,000 for the second oven
- A three-year lease on the corner unit
- Your help spreading the word {@ask}
`;

const BUDGET = `Item,Month 1,Month 2,Month 3,Total
Flour,420,460,510,=SUM(B2:D2)
Butter,260,280,300,=SUM(B3:D3)
Energy,310,300,290,=SUM(B4:D4)
Packaging,90,95,105,=SUM(B5:D5)
Rent,1200,1200,1200,=SUM(B6:D6)
Wages,2100,2300,2500,=SUM(B7:D7)
Marketing,150,120,100,=SUM(B8:D8)
Equipment,600,0,0,=SUM(B9:D9)
Insurance,85,85,85,=SUM(B10:D10)
Total,=SUM(B2:B10),=SUM(C2:C10),=SUM(D2:D10),=SUM(E2:E10)
`;

const STORY = `# Our story

Crumb and Co started in a home kitchen on Mill Street, with one starter called Doris and a bread
oven that took forty minutes to heat.

## Why sourdough

Slow bread tastes better and keeps longer. Our loaves rise for eighteen hours, and the only
things in them are flour, water and salt.

## The people

Mia bakes from four. Sam runs the counter and the preorders. On Saturdays Mia's dad does the
coffee, badly, and everyone loves him for it.

## What's next

A second oven, so Saturday's bread lasts past ten, and a bench outside for the dogs.
`;

interface Piece {
  path: string;
  kind: string;
  title: string;
  count?: number;
}
const PIECES: Piece[] = [
  { path: 'index.html', kind: 'page', title: 'Home page' },
  { path: 'menu.html', kind: 'page', title: 'Menu' },
  { path: 'decks/pitch.slides.md', kind: 'slides', title: 'Pitch', count: 6 },
  { path: 'budget.csv', kind: 'sheet', title: 'Budget', count: 10 },
  { path: 'docs/story.md', kind: 'doc', title: 'Our story' },
];

async function main() {
  mkdirSync(join(site, 'decks'), { recursive: true });
  mkdirSync(join(site, 'docs'), { recursive: true });
  copyFileSync(join(root, 'src', 'phone', 'demo-site', 'index.html'), join(site, 'index.html'));
  writeFileSync(join(site, 'menu.html'), MENU);
  writeFileSync(join(site, 'decks', 'pitch.slides.md'), PITCH);
  writeFileSync(join(site, 'budget.csv'), BUDGET);
  writeFileSync(join(site, 'docs', 'story.md'), STORY);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const index: Record<string, unknown> = {};
  const thumbs: Record<string, string> = {};
  for (const p of PIECES) {
    const safe = p.path.replace(/[^a-z0-9]+/gi, '-');
    const pages: unknown[] = [];
    const shots =
      p.kind === 'slides'
        ? await Promise.all(
            Array.from({ length: p.count! }, (_, i) =>
              shootFull({ siteDir: site, page: `${p.path}#${i + 1}` }),
            ),
          )
        : [trimmed(await shootFull({ siteDir: site, page: p.path }))];
    const windows =
      p.kind === 'slides'
        ? shots.map((s) => {
            const top = Math.max(0, s.card?.y ?? 0);
            return {
              shot: s,
              top,
              height: Math.min(s.card?.h ?? s.pageHeight, s.pageHeight - top),
            };
          })
        : cuts(shots[0]!.pageHeight, pagesFor(shots[0]!.pageHeight)).map(([top, height]) => ({
            shot: shots[0]!,
            top,
            height,
          }));
    for (const [i, w] of windows.entries()) {
      const s = w.shot.scale;
      const jpeg = await sipsCrop(w.shot.png, {
        top: Math.round(w.top * s),
        height: Math.round(w.height * s),
        width: Math.round(PHONE_WIDTH * s),
        quality: 62,
      });
      const file = `${safe}-${i + 1}.jpg`;
      writeFileSync(join(out, file), jpeg);
      const elements = w.shot.elements
        .filter((e) => e.y + e.h > w.top && e.y < w.top + w.height)
        .slice(0, 120)
        .map((e) => ({ ...e, y: e.y - w.top }));
      pages.push({ height: w.height, file, elements });
      if (i === 0) {
        const t = await sipsCrop(w.shot.png, {
          top: Math.round(w.top * s),
          height: Math.round(Math.min(w.height, 488) * s),
          width: Math.round(PHONE_WIDTH * s),
          quality: 55,
          outWidth: 240,
        });
        thumbs[p.path] = `data:image/jpeg;base64,${t.toString('base64')}`;
      }
    }
    index[p.path] = { kind: p.kind, title: p.title, version: `demo-${safe}`, pages };
    console.log(`${p.path}: ${pages.length} pages`);
  }
  writeFileSync(join(out, 'index.json'), `${JSON.stringify({ pieces: index }, null, 1)}\n`);

  // The demo loop's shelf gets its thumbnails.
  const loopFile = join(root, 'ios', 'Fixtures', 'demo', 'loop-crumb.json');
  const loop = JSON.parse(readFileSync(loopFile, 'utf8'));
  for (const w of loop.body.data.work) if (thumbs[w.path]) w.thumb = thumbs[w.path];
  writeFileSync(loopFile, `${JSON.stringify(loop, null, 2)}\n`);
}

main()
  .finally(async () => {
    await closeBrowser();
    rmSync(tmp, { recursive: true, force: true });
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
