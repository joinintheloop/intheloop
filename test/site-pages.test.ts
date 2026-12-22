import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROLE_INFO } from '../src/core/project/role-info.js';

// The public site's pages (web/*.html): what must stay true until launch, and the launch switch
// (ADR-116, web/README.md "Launch day").
const web = join(import.meta.dirname, '../web');
const pages = readdirSync(web).filter((f) => f.endsWith('.html'));
const read = (f: string) => readFileSync(join(web, f), 'utf8');

// A small tag walker: each start tag with its attributes and the attributes of every element
// still open around it, and the text that shows now: the Mac app is out, Chrome isn’t. Enough HTML for
// these hand-written pages (any case, any quotes, nested elements of one name).
const VOID = new Set(['meta', 'link', 'img', 'br', 'hr', 'input', 'source', 'track', 'wbr']);
type Tag = { tag: string; attrs: string; around: string[] };
function walk(html: string, onText?: (text: string, around: string[]) => void): Tag[] {
  const tags: Tag[] = [];
  const open: { tag: string; attrs: string }[] = [];
  let at = 0;
  for (const m of html.matchAll(
    /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g,
  )) {
    onText?.(
      html.slice(at, m.index),
      open.map((o) => o.attrs),
    );
    at = (m.index ?? 0) + m[0].length;
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? '';
    if (m[1]) {
      const i = open.map((o) => o.tag).lastIndexOf(tag);
      if (i >= 0) open.length = i;
      continue;
    }
    tags.push({ tag, attrs, around: open.map((o) => o.attrs) });
    if (tag === 'script' || tag === 'style') {
      const close = html.toLowerCase().indexOf(`</${tag}`, at);
      at = close < 0 ? html.length : close;
    }
    if (!VOID.has(tag) && !attrs.trimEnd().endsWith('/')) open.push({ tag, attrs });
  }
  onText?.(
    html.slice(at),
    open.map((o) => o.attrs),
  );
  return tags;
}
function attr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}
const classes = (attrs: string) => attr(attrs, 'class').split(/\s+/);
function shownText(html: string): string {
  let text = '';
  walk(html, (t, around) => {
    if (!around.some((a) => classes(a).some((c) => /^(mac-soon|chrome-out)$/.test(c)))) text += t;
  });
  return text.trim();
}

describe('the public site', () => {
  it('refuses to be framed by another site and sends the basic security headers', () => {
    const headers = read('_headers');
    expect(headers).toMatch(/^\/\*$/m);
    expect(headers).toContain("frame-ancestors 'none'");
    expect(headers).toContain('X-Frame-Options: DENY');
    expect(headers).toContain('X-Content-Type-Options: nosniff');
    expect(readFileSync(join(web, '.assetsignore'), 'utf8')).not.toMatch(/^_headers$/m);
  });

  it('lets search engines in, with one address and an absolute share image per page', () => {
    expect(pages.length).toBeGreaterThan(6);
    const sitemap = read('sitemap.xml');
    for (const page of pages) {
      const html = read(page);
      // Where a form lands and what a wrong address shows: nothing to find in a search.
      if (page === 'done.html' || page === '404.html') {
        expect(html, page).toContain('<meta name="robots" content="noindex">');
        continue;
      }
      expect(html, page).not.toContain('noindex');
      const at = page === 'index.html' ? '' : page.replace('.html', '');
      const url = `https://joinintheloop.com/${at}`;
      expect(html, page).toContain(`<link rel="canonical" href="${url}">`);
      expect(html, page).toContain(`<meta property="og:url" content="${url}">`);
      expect(html, page).toContain('content="https://joinintheloop.com/assets/og.jpg"');
      expect(sitemap).toContain(`<loc>${url}</loc>`);
    }
    expect(read('robots.txt')).toContain('Allow: /');
    expect(read('robots.txt')).not.toContain('Disallow');
  });

  it('shows samples that open: unlisted, self-contained, and marked as samples', () => {
    const home = read('index.html');
    const samples = readdirSync(join(web, 'examples'));
    expect(samples.length).toBe(3);
    for (const name of samples) {
      expect(home).toContain(`<a class="sample-shot" href="examples/${name}/">`);
      expect(read('sitemap.xml')).not.toContain(name);
      const files = readdirSync(join(web, 'examples', name), { recursive: true }) as string[];
      expect(files).toContain('index.html');
      for (const f of files) {
        const at = `examples/${name}/${f}`;
        const text = read(at);
        // Nothing loads from, or posts to, anywhere else; the SVG namespace is a name, not a load.
        expect(text.replaceAll('http://www.w3.org/2000/svg', ''), at).not.toMatch(/https?:\/\//i);
        expect(text, at).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|<form[^>]*\baction=/i);
        if (!f.endsWith('.html')) continue;
        expect(text, at).toContain('<meta name="robots" content="noindex">');
        expect(text, at).toContain('Made in In the Loop, a sample.');
        // web/_headers refuses every frame, the site's own pages too: it would show blank.
        expect(text, at).not.toMatch(/<iframe\b/i);
        if (/<form\b/i.test(text)) expect(text, at).toContain('Nothing is sent.');
      }
    }
    // The owner: the picture of a meeting isn't a link; the examples are.
    const figure = home.match(/<figure class="real-meeting">[\s\S]*?<\/figure>/)?.[0];
    expect(figure).toContain('meeting-decision.jpg');
    expect(figure).not.toContain('<a ');
  });

  it('downloads the app itself, not a page of release files', () => {
    expect(read('index.html')).toContain(
      'href="https://github.com/joinintheloop/intheloop/releases/latest/download/InTheLoop-arm64.dmg"',
    );
  });

  it('has one launch switch per piece: the Mac app is out, Chrome isn’t yet', () => {
    const css = read('styles.css');
    expect(css).toContain('.mac-soon { display: none !important; }');
    expect(css).not.toContain('.mac-out { display: none');
    expect(css).toContain('.chrome-out { display: none !important; }');
  });

  it('hides every link that only works after launch behind its own piece’s switch', () => {
    // Every GitHub link (a release, the private repository, the Chrome repo, a starting point) is
    // a 404 for strangers until its piece launches, so the link itself or an element around it is
    // marked with that piece's *-out: buttons, footers and links inside a sentence alike. Same for
    // inloop:// links, which need the Mac app. The pieces launch on their own days, so a Chrome
    // link behind mac-out (or the reverse) would show early.
    let links = 0;
    for (const page of pages) {
      for (const { tag, attrs, around } of walk(read(page))) {
        const href = attr(attrs, 'href');
        if (tag !== 'a' || !/^(https:\/\/github\.com\/|inloop:)/i.test(href)) continue;
        links++;
        const piece = /github\.com\/joinintheloop\/chrome\b/i.test(href) ? 'chrome' : 'mac';
        const switched = [...around, attrs].some((a) => classes(a).includes(`${piece}-out`));
        expect(switched, `${page}: ${href} needs ${piece}-out`).toBe(true);
      }
    }
    expect(links).toBeGreaterThan(20);
  });

  it('finds links however the HTML is written, and only behind the right switch', () => {
    const hrefs = (html: string) =>
      walk(html)
        .filter((t) => t.tag === 'a')
        .map((t) => [attr(t.attrs, 'href'), t.around.some((a) => classes(a).includes('mac-out'))]);
    expect(
      hrefs(`<P CLASS='x mac-out'><a HREF = 'https://github.com/a'>a</a></P><a href=b>b</a>`),
    ).toEqual([
      ['https://github.com/a', true],
      ['b', false],
    ]);
    expect(
      hrefs('<div class="mac-out"><div>x</div><a href="https://github.com/c">c</a></div>'),
    ).toEqual([['https://github.com/c', true]]);
  });

  it('says nothing that stopped being true when the Mac app came out', () => {
    // Before launch these sat outside the switch in four places (review, 2026-12-22).
    const stale =
      /isn’t out yet\. Leave|open source at launch|goes public with|when it’s out, you can download|setup without Terminal/i;
    for (const page of pages) expect(shownText(read(page)), page).not.toMatch(stale);
    expect(shownText('<div class="mac-soon">a</div><p class="mac-out">b</p>')).toBe('b');
  });

  it('names the roles as the app does', () => {
    // The page kept names the app had dropped (2026-12-22). In the app's order, so a name can't
    // sit beside another role's line unnoticed.
    const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
    const onPage = [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]);
    const order = ['ceo', 'employee', 'intern', 'collaborator', 'board', 'manager'] as const;
    expect(onPage).toEqual(order.map((r) => ROLE_INFO[r].you.title));
    expect(order).toHaveLength(Object.keys(ROLE_INFO).length);
  });

  it('gives a locally built Mac app the same version as the package', () => {
    const repo = join(import.meta.dirname, '..');
    const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    expect(readFileSync(join(repo, 'mac/Info.plist'), 'utf8')).toContain(
      `<key>CFBundleShortVersionString</key><string>${version}</string>`,
    );
  });

  it('keeps the counts on the built page true and close to the repo', () => {
    // Each count is a floor ("over", "more than") that the repo must meet, and must not fall too
    // far behind it. A count that drifts fails here, not on the live page (review, 2026-12-04).
    const html = read('built.html');
    const repo = join(import.meta.dirname, '..');
    const claim = (re: RegExp) => Number(html.match(re)?.[1]?.replace(',', '') ?? Number.NaN);
    const files = (dir: string, re: RegExp) =>
      readdirSync(join(repo, dir)).filter((f) => re.test(f));
    const tests = (readdirSync(join(repo, 'test'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => readFileSync(join(repo, 'test', f), 'utf8'))
      .join('\n')
      .match(/\b(it|test)(\.(each|skipIf|runIf|concurrent|skip)\([^)]*\))?\(['"`]/g)?.length;
    const checks: [string, number, number, number][] = [
      ['tests', claim(/Over ([\d,]+) automated tests/), tests ?? 0, 400],
      [
        'evaluation cases',
        claim(/More than (\d+) evaluation cases/),
        files('evals/cases', /./).filter((d) =>
          existsSync(join(repo, 'evals/cases', d, 'case.json')),
        ).length,
        10,
      ],
      [
        'decision records',
        claim(/more than (\d+) written decision records/),
        files('docs/decisions', /^\d+-.*\.md$/).length,
        30,
      ],
    ];
    for (const [what, said, actual, slack] of checks) {
      // "Over" and "more than": the repo must have more than the page says.
      expect(said, `built.html: the ${what} count`).toBeLessThan(actual);
      expect(
        actual - said,
        `built.html: the ${what} count is ${actual - said} behind; raise it`,
      ).toBeLessThanOrEqual(slack);
    }
  });

  it('loads no video until its section comes near', () => {
    // Found live on 2026-12-03: with preload="metadata", phone Chromium fetched the whole 4 MB
    // video on the first screen. The page's script raises it as the section nears.
    for (const page of pages) {
      for (const m of read(page).matchAll(/<video\b[^>]*>/g)) {
        expect(m[0], page).toContain('preload="none"');
      }
    }
  });

  it('gives every waitlist form what the Worker needs: a list, an email and the hidden field', () => {
    let forms = 0;
    for (const page of pages) {
      for (const m of read(page).matchAll(/<form class="waitlist[^"]*"[^>]*>[\s\S]*?<\/form>/g)) {
        forms++;
        const form = m[0];
        expect(form, page).toMatch(/action="\/waitlist(\/leave)?"/);
        expect(form, page).toContain('type="email" name="email" required');
        expect(form, page).toContain('name="website" tabindex="-1"');
        if (!form.includes('/waitlist/leave')) {
          expect(form, page).toMatch(/name="wants" value="(computer|iphone|mac)"/);
        }
      }
    }
    expect(forms).toBe(4);
  });
});
