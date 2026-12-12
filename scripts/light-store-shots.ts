// The Chrome Web Store pictures for In the Loop for Chrome (light/STORE.md, Pictures): each is
// the page on the left and the side panel on the right of a 1280×800 window, as Chrome shows
// them, at 1280×800 for the store and at 2x (2560×1600) for the README, the site and posts. Plus
// the 440×280 promo tile. Built from the shots `light-smoke.ts --store` leaves in
// scratch/lightshots-store/ (page 889 wide, panel 390, both at 2x), so nothing is scaled down
// but the whole picture. Free; writes docs/design/chrome-store/.
//
//   npx tsx scripts/light-smoke.ts --store && npx tsx scripts/light-store-shots.ts
//
// --clip joins the two recordings `light-smoke.ts --clip` leaves in scratch/lightclip/ into one
// 1280×800 video of point, say, change (needs ffmpeg), with a poster picture of its last frame:
// light/media/point-say-change.{mp4,jpg} for the README (and the standalone repository), copied
// to web/assets/chrome/ for the site's hero.
//
//   npx tsx scripts/light-smoke.ts --clip && npx tsx scripts/light-store-shots.ts --clip

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'docs/design/chrome-store');
mkdirSync(out, { recursive: true });

// The window: the page, a 1px rule, the panel.
const PAGE_WIDTH = 889;
const RULE = '#c9c5bd';

if (process.argv.includes('--clip')) {
  const dir = join(root, 'scratch/lightclip');
  const list = join(dir, 'videos.json');
  if (!existsSync(list)) {
    console.error('No recordings: run npx tsx scripts/light-smoke.ts --clip first.');
    process.exit(1);
  }
  const { page, panel } = JSON.parse(readFileSync(list, 'utf8')) as {
    page: string;
    panel: string;
  };
  const length = (file: string) =>
    Number(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        file,
      ])
        .toString()
        .trim(),
    );
  // Both recordings stop when the browser closes, but they don't start in order (the page's
  // first frame waits for its first paint), so line them up by their ends and keep the shorter.
  // Then time it to the 30 seconds the clip is for: a little faster than a person, still easy to
  // follow.
  const span = Math.min(length(page), length(panel));
  const SECONDS = 30;
  const media = join(root, 'light/media');
  mkdirSync(media, { recursive: true });
  const clip = join(media, 'point-say-change.mp4');
  const poster = join(media, 'point-say-change.jpg');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-sseof',
      `-${span.toFixed(3)}`,
      '-i',
      page,
      '-sseof',
      `-${span.toFixed(3)}`,
      '-i',
      panel,
      '-filter_complex',
      // Playwright records at an even width (888 of the page's 889), so the rule is 2 px here, and
      // pads the narrower panel into the page's frame size; keep its own 390 px.
      '[0:v]crop=888:800:0:0,setsar=1[p];' +
        // Its frames come 768 or 800 tall (the window's title bar), so keep the 768 every frame
        // has and fill the rest with the panel's own background.
        '[1:v]crop=390:768:0:0,pad=390:800:0:0:color=#f3f0e8,setsar=1[s];' +
        `color=c=${RULE}:s=2x800:r=25[r];` +
        `[p][r][s]hstack=inputs=3:shortest=1,setpts=PTS*${(SECONDS / span).toFixed(4)},fps=30,format=yuv420p[v]`,
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '20',
      '-movflags',
      '+faststart',
      '-an',
      clip,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-sseof',
    '-0.5',
    '-i',
    clip,
    '-frames:v',
    '1',
    '-q:v',
    '3',
    poster,
  ]);
  for (const file of [clip, poster]) {
    copyFileSync(file, join(root, 'web/assets/chrome', file.slice(media.length + 1)));
  }
  console.log(
    `wrote light/media/point-say-change.mp4 (${length(clip).toFixed(1)} s) and its poster, and copied both to web/assets/chrome/`,
  );
  process.exit(0);
}

const shots = join(root, 'scratch/lightshots-store');

// [file name, page shot, panel shot], in the order STORE.md lists them.
const pictures: [string, string, string][] = [
  ['1-point-and-say', '3-note.png', '3-note-panel.png'],
  ['2-pins', '4-pinned.png', '5-ready-to-send.png'],
  ['3-reply-before-after-undo', '8-reply-page.png', '8-reply.png'],
  ['4-permission', '7-permission-page.png', '7-permission.png'],
  ['5-empty', '1-no-session-page.png', '1-no-session.png'],
];

const missing = pictures.flatMap(([, a, b]) => [a, b]).filter((f) => !existsSync(join(shots, f)));
if (missing.length) {
  console.error(`Missing ${missing.join(', ')}: run npx tsx scripts/light-smoke.ts --store first.`);
  process.exit(1);
}

const uri = (file: string, type = 'image/png') =>
  `data:${type};base64,${readFileSync(file).toString('base64')}`;
const fonts = join(root, 'web/fonts');

const browser = await chromium.launch();
try {
  for (const scale of [1, 2]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: scale,
    });
    for (const [name, site, panel] of pictures) {
      await page.setContent(`<!doctype html>
        <body style="margin:0;display:flex;width:1280px;height:800px;overflow:hidden">
          <img src="${uri(join(shots, site))}" style="width:${PAGE_WIDTH}px;height:800px;display:block">
          <div style="width:1px;background:${RULE}"></div>
          <img src="${uri(join(shots, panel))}" style="width:390px;height:800px;display:block">
        </body>`);
      await page.waitForFunction(() => [...document.images].every((i) => i.complete));
      const file = `${name}${scale === 2 ? '@2x' : ''}.jpg`;
      await page.screenshot({ path: join(out, file), type: 'jpeg', quality: 88 });
      console.log(`wrote docs/design/chrome-store/${file}`);
    }
    await page.close();
  }

  // The small promo tile: the Open O on the deep green, and the line. The store takes it at
  // exactly 440×280, so it's drawn at that size.
  const tile = await browser.newPage({ viewport: { width: 440, height: 280 } });
  await tile.setContent(`<!doctype html>
    <style>
      @font-face { font-family: Fraunces; src: url(${uri(join(fonts, 'Fraunces.woff2'), 'font/woff2')}); font-weight: 100 900; }
      @font-face { font-family: Fraunces; font-style: italic; src: url(${uri(join(fonts, 'Fraunces-Italic.woff2'), 'font/woff2')}); font-weight: 100 900; }
      @font-face { font-family: Figtree; src: url(${uri(join(fonts, 'Figtree.woff2'), 'font/woff2')}); font-weight: 300 900; }
      body { margin: 0; width: 440px; height: 280px; overflow: hidden; background: #1d4a41;
        color: #f3f7f4; display: flex; flex-direction: column; justify-content: center;
        padding: 0 40px; box-sizing: border-box; }
      .mark { display: flex; align-items: center; gap: 12px; margin-bottom: 22px;
        font: 600 17px Figtree, sans-serif; letter-spacing: 0.01em; color: #cfe0da; }
      h1 { margin: 0; font: 500 46px/1.04 Fraunces, serif; letter-spacing: -0.02em; }
      em { color: #e8b03a; }
    </style>
    <div class="mark">
      <svg width="34" height="34" viewBox="0 0 100 100"><path d="M84 50.3A34 34 0 1 1 49.7 16" fill="none" stroke="#f3f7f4" stroke-width="16" stroke-linecap="round"/><circle cx="74.1" cy="25.9" r="10.4" fill="#e0a422"/></svg>
      In the Loop for Chrome
    </div>
    <h1>Point at it.<br><em>Say it.</em></h1>`);
  await tile.evaluate(() => document.fonts.ready);
  await tile.screenshot({ path: join(out, 'tile-440x280.png') });
  console.log('wrote docs/design/chrome-store/tile-440x280.png');
} finally {
  await browser.close();
}
