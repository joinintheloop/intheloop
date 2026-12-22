/**
 * Makes the sample meeting's work (ADR-147): the swim school's pages and the pictures of them, in
 * examples/sample-meeting/. Every version comes from the one template here, so the page before,
 * after and with each booking option can't drift apart. The output is committed and shipped; run
 * this again only after changing the template.
 *
 *   local-status lock -- npx tsx scripts/sample-meeting.ts
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveSite } from '../src/core/builder/screenshot.js';

const OUT = join(import.meta.dirname, '..', 'examples', 'sample-meeting');
const SITE = join(OUT, 'site');
const SHOTS = join(OUT, 'shots');
const FONTS = join(import.meta.dirname, '..', 'src/app/renderer/src/assets/fonts');

type Version = 'before' | 'index' | 'pick' | 'call';

/** A swimmer from above, heading right with a kickboard. */
const swimmer = (x: number, y: number, cap: string, suit: string, board: string) => `
      <g transform="translate(${x} ${y})">
        <path d="M-118 -13q-22 4 -36 -6M-118 13q-22 -4 -36 8M-128 0h-40" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none" opacity=".75"/>
        <path d="M-58 -9l-52 -5M-58 9l-54 6" stroke="#e9b48c" stroke-width="13" stroke-linecap="round"/>
        <rect x="-70" y="-19" width="74" height="38" rx="19" fill="${suit}"/>
        <path d="M-10 -17l46 -5M-10 17l46 5" stroke="#e9b48c" stroke-width="12" stroke-linecap="round"/>
        <rect x="28" y="-33" width="50" height="66" rx="17" fill="${board}"/>
        <rect x="36" y="-25" width="34" height="50" rx="11" fill="none" stroke="#fff" stroke-width="3" opacity=".6"/>
        <circle cx="10" r="21" fill="${cap}"/>
        <path d="M-4 -9a17 17 0 0 1 17 -5" stroke="#fff" stroke-width="4" stroke-linecap="round" fill="none" opacity=".7"/>
      </g>`;

const rope = (y: number) => `
      <line x1="-60" y1="${y}" x2="820" y2="${y}" stroke="#0f6f86" stroke-opacity=".22" stroke-width="13" transform="translate(5 9)"/>
      <line x1="-60" y1="${y}" x2="820" y2="${y}" stroke="#fff" stroke-width="12"/>
      <line x1="-60" y1="${y}" x2="820" y2="${y}" stroke="#ef6a4f" stroke-width="12" stroke-dasharray="26 26"/>`;

const pool = `<svg class="pool" viewBox="0 0 680 600" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Two children in swimming caps kicking along their lanes, seen from above">
    <defs>
      <linearGradient id="water" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7fdbe2"/><stop offset="1" stop-color="#2fa9c0"/></linearGradient>
      <pattern id="light" width="170" height="104" patternUnits="userSpaceOnUse">
        <path d="M-10 22q26 -20 52 0t52 0t52 0t52 0M-40 72q30 22 60 0t60 0t60 0t60 0M28 22q10 28 -8 50M130 24q-14 24 2 48" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".28"/>
      </pattern>
    </defs>
    <g transform="rotate(-9 340 300)">
      <rect x="-120" y="-120" width="940" height="860" fill="url(#water)"/>
      <rect x="-120" y="-120" width="940" height="860" fill="url(#light)"/>
      ${[70, 250, 430, 610].map((y) => `<rect x="-120" y="${y - 94}" width="940" height="9" fill="#12355b" opacity=".13"/>`).join('')}
      ${[70, 250, 430, 610].map(rope).join('')}
      ${swimmer(430, 160, '#f6c344', '#12355b', '#ef6a4f')}
      ${swimmer(290, 340, '#ff8f73', '#7a5bb5', '#f6c344')}
      ${swimmer(560, 520, '#ffffff', '#0f7f6e', '#ff8f73')}
    </g>
  </svg>`;

/** One, two or three waves: how far along a level is. */
const waves = (n: number) =>
  `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true">${[0, 1, 2]
    .map((i) => `<path d="M8 ${46 - i * 14}q8 -9 16 0t16 0t16 0" class="${i < n ? 'on' : 'off'}"/>`)
    .join('')}</svg>`;

const level = (n: number, id: string, name: string, can: string, get: string) => `
      <article class="p-${id} level" data-anchor="${id}">
        ${waves(n)}
        <h3>${name}</h3>
        <p class="can">${can}</p>
        <p class="get">${get}</p>
      </article>`;

const levelsNow = `
  <section class="levels" id="levels" aria-labelledby="levels-title">
    <div class="p-levels levels-head" data-anchor="levels">
      <h2 id="levels-title">Start with what your child can do</h2>
      <p>Pick the line that sounds like them. We check on the first day and move them if we need to.</p>
    </div>
    <div class="cards">${level(1, 'splash', 'Splash', 'Loves the bath, not sure about the pool.', 'They leave happy to put their face in.')}${level(2, 'float', 'Float', 'Puts their face in and blows bubbles.', 'They leave floating on their own.')}${level(3, 'swim', 'Swim', 'Can cross the pool with a kickboard.', 'They leave swimming a width.')}
    </div>
  </section>`;

const levelsBefore = `
  <section class="levels" id="levels">
    <div class="levels-head"><h2>Our classes</h2><p>Level 1, Level 2 and Level 3 run every weekday afternoon. See the front desk for placement.</p></div>
  </section>`;

const booking: Record<Version, string> = {
  before: '',
  index: `
      <h2 id="book-title">Book a first lesson</h2>
      <p class="lead">Call the front desk, weekdays 9 to 5.</p>
      <p class="phone">555 0142</p>`,
  pick: `
      <h2 id="book-title">Book a first lesson</h2>
      <p class="lead">Pick a time. It’s 30 minutes, and you can stay and watch.</p>
      <div class="p-times times" data-anchor="times" role="group" aria-label="First lesson times">
        <button type="button" aria-pressed="false"><b>Tue</b><span>4:00 pm</span><i>3 places</i></button>
        <button type="button" aria-pressed="false"><b>Wed</b><span>4:30 pm</span><i>1 place</i></button>
        <button type="button" aria-pressed="false"><b>Sat</b><span>9:15 am</span><i>5 places</i></button>
      </div>
      <p class="p-phone small" data-anchor="phone">Rather talk? 555 0142, weekdays 9 to 5.</p>
      <p class="said" role="status"></p>`,
  call: `
      <h2 id="book-title">Ask us to call</h2>
      <p class="lead">Leave a name and a number. We’ll find a time together.</p>
      <div class="p-form form" data-anchor="form">
        <label>Your name<input type="text" autocomplete="off" placeholder="Sam"></label>
        <label>Your number<input type="text" autocomplete="off" placeholder="555 0100"></label>
        <button type="button" class="send">Ask for a call</button>
      </div>
      <p class="p-promise small" data-anchor="promise">We call back the next weekday, before noon.</p>
      <p class="said" role="status"></p>`,
};

function page(v: Version): string {
  const old = v === 'before';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor Swim School</title>
<link rel="stylesheet" href="site.css">
</head>
<body class="v-${v}">
<header class="top">
  <a class="brand" href="#top"><span class="badge" aria-hidden="true">H</span>Harbor Swim School</a>
  <nav aria-label="Main"><a href="#levels">Levels</a><a href="#book">First lesson</a></nav>
</header>
<main id="top">
  <section class="hero">
    <div class="words">
      ${
        old
          ? `<h1>Welcome to Harbor Swim School</h1>
      <p class="sub">We have been teaching swimming in the harbor for many years. Our friendly team offers a range of classes for all ages and abilities throughout the year.</p>
      <p class="more"><a href="#levels">Read more about our classes</a></p>`
          : `<h1 class="p-headline" data-anchor="headline">Small classes, warm water, and kids who leave loving it.</h1>
      <p class="p-sub sub" data-anchor="sub">First lessons for ages 4 to 9. Four children to a teacher, in water that’s 90 degrees.</p>
      <p class="more"><a class="go" data-anchor="button" href="#book">Book a first lesson</a></p>`
      }
    </div>
    <div class="p-picture picture" data-anchor="picture">${pool}</div>
  </section>${old ? levelsBefore : levelsNow}${
    old
      ? ''
      : `
  <section class="book" id="book" aria-labelledby="book-title">
    <div class="p-booking book-card" data-anchor="booking">${booking[v]}
    </div>
  </section>`
  }
</main>
<footer><p>Harbor Swim School is made up. It’s the sample that comes with In the Loop.</p></footer>
<script src="site.js"></script>
</body>
</html>
`;
}

const css = `/* Made by scripts/sample-meeting.ts. */
@font-face { font-family: Fraunces; src: url(fonts/Fraunces.woff2) format('woff2'); font-weight: 100 900; }
@font-face { font-family: Figtree; src: url(fonts/Figtree.woff2) format('woff2'); font-weight: 300 900; }
:root { color-scheme: light; --navy: #12355b; --ink: #1d3c58; --soft: #52708a; --sun: #f6c344; --coral: #ef6a4f; --aqua: #d6f1f3; --paper: #f7fcfc; }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 18px/1.5 Figtree, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
h1, h2, h3, p { margin: 0; }
h1, h2, h3 { font-family: Fraunces, Georgia, serif; color: var(--navy); font-weight: 600; letter-spacing: -0.02em; text-wrap: balance; }
.top { position: absolute; z-index: 1; inset: 0 0 auto; display: flex; align-items: center; justify-content: space-between; padding: 26px 5vw; }
.brand { display: flex; align-items: center; gap: 12px; font: 600 21px/1 Fraunces, Georgia, serif; color: var(--navy); text-decoration: none; }
.badge { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%; background: var(--sun); font-size: 20px; }
nav { display: flex; gap: 8px; }
nav a { padding: 9px 16px; border-radius: 99px; background: rgb(255 255 255 / 0.88); color: var(--navy); font-size: 16px; font-weight: 600; text-decoration: none; }
.hero { display: grid; grid-template-columns: 1.02fr 1fr; min-height: 620px; background: linear-gradient(160deg, #eefafa, var(--aqua)); }
.words { align-self: center; padding: 110px 4vw 70px 5vw; }
h1 { font-size: clamp(38px, 4.7vw, 66px); line-height: 1.04; }
.sub { max-width: 29em; margin-top: 22px; font-size: 20px; }
.more { margin-top: 32px; }
.go { display: inline-block; padding: 17px 28px; border-radius: 99px; background: var(--navy); color: #fff; font-size: 19px; font-weight: 600; text-decoration: none; }
.go:hover { background: #0c2743; }
.picture { position: relative; overflow: hidden; border-radius: 0 0 0 120px; }
.pool { position: absolute; inset: 0; width: 100%; height: 100%; }
.levels { padding: 84px 5vw 76px; }
.levels-head { max-width: 720px; }
.levels h2, .book h2 { font-size: clamp(31px, 3.3vw, 46px); line-height: 1.1; }
.levels-head p { margin-top: 12px; font-size: 19px; color: var(--soft); }
.cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; margin-top: 36px; }
.level { padding: 28px 28px 32px; border-radius: 26px; background: #fff; box-shadow: 0 0 0 1px rgb(18 53 91 / 0.08), 0 18px 34px -26px rgb(18 53 91 / 0.45); }
.mark { width: 58px; height: 58px; margin-left: -4px; }
.mark path { fill: none; stroke-width: 6; stroke-linecap: round; }
.mark .on { stroke: #2fa9c0; }
.mark .off { stroke: #dcebee; }
.level h3 { margin-top: 10px; font-size: 29px; }
.can { margin-top: 10px; font-weight: 600; color: var(--navy); }
.get { margin-top: 8px; color: var(--soft); }
.book { padding: 0 5vw 84px; }
.book-card { padding: 54px clamp(28px, 5vw, 64px); border-radius: 34px; background: var(--navy); color: #dcebf5; }
.book h2 { color: #fff; }
.lead { margin-top: 10px; font-size: 20px; }
.phone { margin-top: 18px; font: 600 40px/1 Fraunces, Georgia, serif; color: var(--sun); }
.times { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; max-width: 760px; margin-top: 28px; }
.times button { display: grid; gap: 3px; padding: 20px 22px; border: 0; border-radius: 20px; background: #fff; color: var(--navy); font: inherit; text-align: left; cursor: pointer; }
.times b { font: 600 25px/1.1 Fraunces, Georgia, serif; }
.times span { font-size: 19px; font-weight: 600; }
.times i { font-size: 16px; font-style: normal; color: var(--soft); }
.times button:hover { background: #eefafa; }
.times button[aria-pressed='true'] { background: var(--sun); }
.times button[aria-pressed='true'] i { color: var(--navy); }
.form { display: grid; grid-template-columns: 1fr 1fr auto; gap: 16px; align-items: end; max-width: 860px; margin-top: 28px; }
.form label { display: grid; gap: 7px; font-size: 16px; font-weight: 600; color: #fff; }
.form input { width: 100%; padding: 15px 18px; border: 0; border-radius: 15px; background: #fff; color: var(--navy); font: 500 18px/1.2 Figtree, sans-serif; }
.send { padding: 16px 24px; border: 0; border-radius: 99px; background: var(--sun); color: var(--navy); font: 600 18px/1.2 Figtree, sans-serif; cursor: pointer; }
.small { margin-top: 22px; font-size: 17px; }
.said { min-height: 1.5em; margin-top: 8px; font-size: 17px; font-weight: 600; color: var(--sun); }
:focus-visible { outline: 3px solid var(--coral); outline-offset: 3px; }
footer { padding: 26px 5vw 34px; font-size: 15px; color: var(--soft); }
.v-before .hero { background: #e9eef0; }
.v-before h1 { font: 500 44px/1.15 Figtree, sans-serif; letter-spacing: -0.01em; }
.v-before .sub { font-size: 18px; }
.v-before .more a { color: var(--navy); }
.v-before .picture { margin: 120px 5vw 60px 0; border-radius: 10px; filter: saturate(0.55); }
@media (max-width: 720px) {
  .hero, .cards, .times, .form { grid-template-columns: 1fr; }
  .words { padding: 104px 6vw 34px; }
  .picture { min-height: 300px; border-radius: 60px 0 0; }
  nav { display: none; }
}
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
`;

const js = `// Made by scripts/sample-meeting.ts. The booking works, and sends nothing anywhere.
const said = document.querySelector('.said');
const times = [...document.querySelectorAll('.times button')];
for (const b of times) {
  b.addEventListener('click', () => {
    for (const x of times) x.setAttribute('aria-pressed', String(x === b));
    said.textContent = 'Held: ' + b.querySelector('b').textContent + ' at ' + b.querySelector('span').textContent + '. (A sample, so nothing was booked.)';
  });
}
document.querySelector('.send')?.addEventListener('click', () => {
  said.textContent = 'Thanks, we’ll call. (A sample, so nothing was sent.)';
});
`;

mkdirSync(join(SITE, 'fonts'), { recursive: true });
mkdirSync(SHOTS, { recursive: true });
for (const f of ['Fraunces', 'Figtree']) {
  copyFileSync(join(FONTS, `${f}.woff2`), join(SITE, 'fonts', `${f}.woff2`));
  copyFileSync(join(FONTS, `OFL-${f}.txt`), join(SITE, 'fonts', `OFL-${f}.txt`));
}
writeFileSync(join(SITE, 'site.css'), css);
writeFileSync(join(SITE, 'site.js'), js);
for (const v of ['index', 'pick', 'call'] as const) writeFileSync(join(SITE, `${v}.html`), page(v));

// The pictures: the page before is only ever seen as one, so it's made in a temp folder.
const tmp = mkdtempSync(join(tmpdir(), 'inloop-sample-'));
const browser = await chromium.launch();
try {
  mkdirSync(join(tmp, 'fonts'));
  for (const f of ['fonts/Fraunces.woff2', 'fonts/Figtree.woff2', 'site.css', 'site.js'])
    copyFileSync(join(SITE, f), join(tmp, f));
  writeFileSync(join(tmp, 'before.html'), page('before'));
  writeFileSync(join(tmp, 'index.html'), page('index'));
  const { origin, server } = await serveSite(tmp);
  const tab = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
  });
  const shot = async (url: string, name: string, at?: string) => {
    await tab.goto(`${origin}/${url}`);
    await tab.evaluate(() => document.fonts.ready.then(() => undefined));
    if (at)
      await tab.evaluate((sel) => {
        document.documentElement.style.scrollBehavior = 'auto';
        document.querySelector(sel)?.scrollIntoView({ block: 'start' });
      }, at);
    await tab.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 84 });
  };
  await shot('before.html', 'before');
  await shot('index.html', 'after');
  await shot('index.html', 'levels', '#levels');
  server.close();
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`sample meeting made in ${OUT}`);
