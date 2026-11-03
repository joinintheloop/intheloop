import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { docCss } from '../src/core/work/looks.js';
import { renderWork, splitSlides } from '../src/core/work/render.js';
import {
  contrast,
  defaultPalette,
  derivePalette,
  fileLook,
  isSerif,
  LOOKS,
  lookFromWords,
  parseColor,
  projectOf,
  readableOn,
  readLoopLook,
  themeCss,
  themeFor,
  themeKey,
} from '../src/core/work/theme.js';
import { tmp } from './helpers.js';

const AA = 4.5;

/** Every pair the CSS puts text on that is under AA (none, for a readable palette). */
function unreadable(p: ReturnType<typeof defaultPalette>): string[] {
  const pairs: [string, string, string][] = [
    ['ink/bg', p.ink, p.bg],
    ['ink/surface', p.ink, p.surface],
    ['ink2/bg', p.ink2, p.bg],
    ['ink3/bg', p.ink3, p.bg],
    ['ink3/surface', p.ink3, p.surface],
    ['accentInk/bg', p.accentInk, p.bg],
    ['accentInk/surface', p.accentInk, p.surface],
    ['onAccent/accent', p.onAccent, p.accent],
    ['onField/field', p.onField, p.field],
    ['ink/accentSoft', p.ink, p.accentSoft],
    ['ink/popSoft', p.ink, p.popSoft],
  ];
  return pairs.filter(([, a, b]) => contrast(a, b) < AA).map(([n]) => n);
}
const readable = (p: ReturnType<typeof defaultPalette>) => unreadable(p).length === 0;

describe('colours', () => {
  it('reads hex and plain colour words', () => {
    expect(parseColor('#C3623F')).toBe('#c3623f');
    expect(parseColor('fa0')).toBe('#ffaa00');
    expect(parseColor('warm terracotta')).toBe('#c3623f');
    expect(parseColor('deep forest green')).toBe('#24452f');
    expect(parseColor('a feeling of calm')).toBeUndefined();
  });

  it('works out WCAG contrast', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
  });

  it('deepens a colour until it reads, and gives up when it would be another colour', () => {
    const deeper = readableOn('#e8742a', ['#ffffff'])!;
    expect(contrast(deeper, '#ffffff')).toBeGreaterThanOrEqual(AA);
    expect(readableOn('#ffff00', ['#ffffff'])).toBeUndefined();
    // On a dark ground it lightens instead.
    expect(contrast(readableOn('#2f6f62', ['#141b19'])!, '#141b19')).toBeGreaterThanOrEqual(AA);
  });

  it('the default palettes pass AA everywhere text sits', () => {
    for (const look of LOOKS) expect(readable(defaultPalette(look))).toBe(true);
  });
});

describe('a palette from a moodboard', () => {
  it('takes the accent, paper and ink from a summary’s palette, and keeps text at AA', () => {
    const { palette, notes } = derivePalette(['#1d3557', '#e63946', '#f1faee', '#a8dadc'], 'paper');
    expect(palette.bg).toBe('#f1faee');
    // The red is the most colourful: it's the accent, deepened where it's text.
    expect(palette.accent.startsWith('#')).toBe(true);
    expect(contrast(palette.accentInk, palette.bg)).toBeGreaterThanOrEqual(AA);
    expect(palette.ink).toBe('#1d3557');
    expect(unreadable(palette)).toEqual([]);
    expect(notes.join(' ')).toMatch(/#e63946 was deepened/);
  });

  it('falls back to the ink for text when a colour is too light to read, and keeps it as a fill', () => {
    const { palette, notes } = derivePalette(['#ffe600', '#fafafa'], 'paper');
    expect(palette.accentInk).toBe(palette.ink);
    expect(palette.accent).toBe('#ffe600');
    expect(palette.onAccent).toBe(palette.ink);
    expect(notes.join(' ')).toMatch(/too light to read as text/);
    expect(readable(palette)).toBe(true);
  });

  it('makes a readable night palette from light colours', () => {
    const { palette } = derivePalette(['#2f6f62', '#f4f1ea', '#e0a422'], 'night');
    expect(palette.bg).not.toBe('#f4f1ea');
    expect(readable(palette)).toBe(true);
  });

  it('every look stays readable for awkward boards', () => {
    const boards = [
      ['#ff00ff', '#00ffff'],
      ['#777777'],
      ['#000000', '#ffffff'],
      ['sage', 'cream', 'terracotta'],
      ['#ffd1dc', '#fff5e1', '#b5e7a0'],
    ];
    for (const b of boards)
      for (const look of LOOKS)
        expect([b, look, unreadable(derivePalette(b, look).palette)]).toEqual([b, look, []]);
  });
});

describe('which look', () => {
  it('reads the words of a board or charter', () => {
    expect(lookFromWords('Moody, dark photography with neon')).toBe('night');
    expect(lookFromWords('Bright, playful, colourful posters')).toBe('bold');
    expect(lookFromWords('Clean and minimal, a modern tech feel')).toBe('clean');
    expect(lookFromWords('Warm, handmade, earthy ceramics')).toBe('paper');
    expect(lookFromWords('theme: clean, but warm')).toBe('clean');
    expect(lookFromWords('nothing here')).toBeUndefined();
  });

  it('a file can pick its own look on its first line', () => {
    expect(fileLook('<!-- theme: night -->\n# Deck')).toBe('night');
    expect(fileLook('# Deck\n<!-- theme: night -->')).toBeUndefined();
    expect(fileLook('<!-- theme: neon -->')).toBeUndefined();
  });

  it('defaults to In the Loop’s own look: paper, Figtree headings, Fraunces quotes, pine and amber', () => {
    const t = themeFor();
    expect(t).toMatchObject({ look: 'paper', source: 'default' });
    expect(t.display.bundled).toBe('Figtree');
    expect(t.text.bundled).toBe('Figtree');
    expect(t.quote.bundled).toBe('Fraunces');
    expect(themeFor({ charter: 'clean and minimal' }).quote.bundled).toBe('Figtree');
    const css = themeCss(t);
    expect(css).toContain('font-family:"Figtree"');
    expect(css).toContain('font-family:"Fraunces"');
    expect(css).toMatch(/--quote:"Fraunces"/);
    // Headings are SemiBold unless the loop names a serif, which keeps the lighter serif weights.
    expect(isSerif(t.display)).toBe(false);
    expect(docCss('paper')).toContain('--h-wght:600');
    const fraunces = themeFor({ charter: 'Set in Fraunces' });
    expect(isSerif(fraunces.display)).toBe(true);
    expect(docCss('paper', true)).toMatch(/--h-wght:600.*--h-wght:380/);
    expect(t.palette.accent).toBe('#2f6f62');
    expect(t.palette.pop).toBe('#e0a422');
  });

  it('takes the look and font from the nearest board, the parent only filling in', () => {
    const t = themeFor({
      boards: [
        { palette: [], style: 'clean and minimal, set in Futura' },
        { palette: [], style: 'dark moody noir cinematic neon, Fraunces' },
      ],
    });
    expect(t.look).toBe('clean');
    expect(t.display.stack).toMatch(/^Futura/);
    expect(themeFor({ boards: [{ palette: [] }, { style: 'dark and moody' }] }).look).toBe('night');
  });

  it('prefers the charter’s colours and font to the moodboard’s', () => {
    const t = themeFor({
      charter: 'Navy and coral, set in Futura. #102a43',
      boards: [{ palette: ['#c3623f', '#f3ead8'], style: 'warm and earthy' }],
    });
    expect(t.source).toBe('charter');
    expect(t.display.stack).toMatch(/^Futura/);
    expect(t.palette.ink === '#102a43' || t.palette.accent !== '#c3623f').toBe(true);
  });
});

describe('from the loop’s files', () => {
  const home = tmp('inloop-theme-');
  const loop = join(home, 'pottery');
  const sub = join(home, 'pottery-shop');
  mkdirSync(join(loop, 'moodboard'), { recursive: true });
  mkdirSync(join(loop, 'site'), { recursive: true });
  mkdirSync(join(sub, 'site'), { recursive: true });
  writeFileSync(join(loop, 'plan.md'), '# Plan\n');
  writeFileSync(
    join(loop, 'moodboard', 'summary.json'),
    JSON.stringify({
      v: 1,
      oneLine: 'Warm, handmade, earthy',
      style: 'Rough clay, linen, soft daylight',
      palette: ['#b5523b', '#f3ead8', '#2b2622', 'sage'],
      references: '',
      avoid: '',
      at: '2026-10-31T00:00:00Z',
      basis: [],
    }),
  );
  writeFileSync(join(sub, 'project.json'), JSON.stringify({ parent: 'pottery' }));
  writeFileSync(
    join(sub, 'charter.md'),
    '# Charter\n\n## What it is\nA shop page\n\n## Look and feel\nBold and playful\n\n## Budget\n(not yet)\n',
  );

  it('finds the loop a file belongs to', () => {
    expect(projectOf(join(loop, 'site', 'deck.slides.md'))).toBe(loop);
    expect(projectOf(join(loop, 'site', 'decks', 'a.slides.md'))).toBe(loop);
    expect(projectOf(join(home, 'loose', 'site', 'a.md'))).toBeUndefined();
  });

  it('reads the charter’s look and a sub-loop’s parent moodboard', () => {
    const own = readLoopLook(loop);
    expect(own.boards?.[0]?.palette).toContain('#b5523b');
    const child = readLoopLook(sub);
    expect(child.charter).toBe('Bold and playful');
    expect(child.boards?.[0]?.palette).toContain('#b5523b');
    expect(themeFor(child)).toMatchObject({ look: 'bold', source: 'charter' });
  });

  it('renders the loop’s colours into its work, and a temp copy takes the loop it is told', () => {
    const html = renderWork(join(loop, 'site', 'plan.md'), '# Plan\n\nHello');
    expect(html).toContain('--bg:#f3ead8');
    expect(html).toContain('@font-face{font-family:"Fraunces"');
    expect(html).toContain('class="look-paper"');
    const copy = renderWork(join(home, 'tmp-export', 'site', 'plan.md'), '# Plan', {
      projectDir: loop,
    });
    expect(copy).toContain('--bg:#f3ead8');
    expect(renderWork(join(home, 'tmp-export', 'site', 'plan.md'), '# Plan')).toContain(
      '--accent:#2f6f62',
    );
  });

  it('fingerprints the loop’s look, so cached pictures change with it', () => {
    const before = themeKey(loop);
    expect(themeKey(loop)).toBe(before);
    writeFileSync(join(loop, 'charter.md'), '# C\n\n## Look and feel\nDark and moody\n');
    expect(themeKey(loop)).not.toBe(before);
  });
});

describe('slide layouts', () => {
  const deck = [
    '<!-- theme: night -->',
    '# The plan {@title}',
    '',
    'For the partners',
    '---',
    '## Why now',
    '---',
    '<!-- layout: number -->',
    '## What it costs',
    '',
    '$117k {@total}',
    '',
    'Paid back in 19 months',
    '---',
    '> Honestly, I’d walk there. {@q}',
    '',
    '— A regular',
    '---',
    '## The shop',
    '',
    '![Front](front.jpg)',
    '',
    'A corner unit',
    '---',
    '## Two ways',
    '',
    '### March',
    '',
    '- Sooner',
    '',
    '### May {@may}',
    '',
    '- Calmer',
    '---',
    '<!-- layout: closing -->',
    '## Decide today',
    '',
    '- Approve it',
  ].join('\n');

  it('takes the hints out of the slide, so exports and page text never show them', () => {
    const s = splitSlides(deck);
    expect(s).toHaveLength(7);
    expect(s[2]).toMatchObject({ layout: 'big' });
    expect(s[6]).toMatchObject({ layout: 'closing' });
    expect(s.every((x) => !x.body.includes('<!--'))).toBe(true);
  });

  it('lays each slide out from its hint or its content, with ids and anchors unchanged', () => {
    const html = renderWork('d.slides.md', deck);
    const layouts = [...html.matchAll(/data-layout="([a-z]+)"/g)].map((m) => m[1]);
    expect(layouts).toEqual(['title', 'section', 'big', 'quote', 'image', 'columns', 'closing']);
    expect(html).toContain('class="look-night"');
    expect(html).toMatch(
      /<p class="big" style="--len:5" id="s3-2" data-anchor="total">\$117k<\/p>/,
    );
    expect(html).toMatch(/<blockquote id="s4-1">\s*<p id="s4-2" data-anchor="q">/);
    expect(html).toMatch(/<p class="cite" id="s4-3">A regular<\/p>/);
    expect(html).toMatch(/<figure class="photo"><p id="s5-2"><img src="front.jpg"/);
    expect(html).toMatch(
      /<div class="cols" style="--n:2"><div class="col"><h3 id="s6-2">March<\/h3>/,
    );
    expect(html).toContain('<h3 id="s6-4" data-anchor="may">May</h3>');
    expect(html).toContain('data-part="01"');
  });

  it('draws the Open O with the dot in a clean break at half past one, never on the line', () => {
    const svg = renderWork('d.slides.md', '# D\n\nSub').match(
      /<svg class="ring"[\s\S]*?<\/svg>/,
    )![0];
    const [, x1, y1, x2, y2] = /M([\d.]+) ([\d.]+)A[\d.]+ [\d.]+ 0 1 1 ([\d.]+) ([\d.]+)/
      .exec(svg)!
      .map(Number);
    const [, cx, cy, r] = /<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/.exec(svg)!.map(Number);
    // The dot is at half past one on the ring's centreline (centre 50,50, radius 45).
    expect(Math.atan2(cx! - 50, 50 - cy!) * (180 / Math.PI)).toBeCloseTo(45, 1);
    expect(Math.hypot(cx! - 50, cy! - 50)).toBeCloseTo(45, 1);
    // Both arc ends stand clear of the dot by its radius, a round cap and the clear space.
    for (const [x, y] of [
      [x1!, y1!],
      [x2!, y2!],
    ] as [number, number][])
      expect(Math.hypot(x - cx!, y - cy!)).toBeGreaterThan(r! + (0.5 / 1.3) * 2 * r!);
  });

  it('keeps a list’s starting number and sizes a long figure to fit', () => {
    const doc = renderWork('a.md', '# A\n\nText\n\n4. Review\n5. Ship\n');
    expect(doc).toContain('<ol start="4" style="counter-reset:n 3">');
    const deck = renderWork('d.slides.md', '# D\n---\n## How many\n\n1,000,000,000\n');
    expect(deck).toMatch(/<p class="big" style="--len:13"/);
  });

  it('gives a stand-alone document a cover, callouts and number columns', () => {
    const html = renderWork(
      'brief.md',
      '# Brief\n\nThe point.\n\n## Costs\n\n| Item | Cost |\n|---|---|\n| Ovens | $38,000 |\n| Total | $38,000 |\n\n> [!NOTE]\n> Agreed.\n',
    );
    expect(html).toMatch(
      /<header class="cover"><svg class="ring"[\s\S]*?<\/svg><h1 id="para-1">Brief<\/h1>\s*<p id="para-2">The point.<\/p>\s*<\/header>/,
    );
    expect(html).toContain('<td class="n">$38,000</td>');
    expect(html).toContain('<tr class="total">');
    expect(html).toMatch(
      /<blockquote id="para-\d+" class="callout"><div class="callout-label">Note<\/div><p id="para-\d+">Agreed.<\/p>/,
    );
  });
});
