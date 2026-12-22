import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { copyWork, fileTitle } from '../src/core/work/copy.js';
import { tmp } from './helpers.js';

/** ADR-150: a copy has to open on a Mac, or a phone, that has never seen this folder. */
let dir: string;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const put = (rel: string, data: string | Buffer) => {
  const p = join(dir, 'site', rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
};
const uri = (type: string, data: Buffer | string) =>
  'data:' + type + ';base64,' + Buffer.from(data).toString('base64');

beforeEach(() => {
  dir = tmp('inloop-copy-');
  mkdirSync(join(dir, 'site'), { recursive: true });
});

describe('a copy of a page', () => {
  it('is one file with everything it uses inside, and nothing left behind', async () => {
    put('css/site.css', '@import "type.css"; .hero{background:url(../img/bg.png)}');
    put('css/type.css', '@font-face{font-family:A;src:url("../fonts/a.woff2")}');
    put('fonts/a.woff2', 'font');
    put('img/bg.png', PNG);
    put('img/two.png', PNG);
    put('app.js', "document.querySelector('img').src = 'img/two.png'; const s = '</script>';");
    put(
      'index.html',
      '<!doctype html><html><head><title>Bakery</title><!-- note to self: ask about hours -->' +
        '<link rel="stylesheet" href="/css/site.css"><script src="app.js" defer></script></head>' +
        '<body><img src="img/bg.png" srcset="img/bg.png 1x, img/two.png 2x">' +
        '<div style="background:url(\'img/bg.png\')"></div>' +
        '<a href="https://example.com/">Map</a><a href="#menu">Menu</a></body></html>',
    );
    const c = await copyWork(dir, 'index.html', 'Crumb & Co: bakery');
    expect(c.name).toBe('Crumb & Co bakery.html');
    expect(c.partial).toBeUndefined();
    const html = readFileSync(c.path, 'utf8');
    const png = uri('image/png', PNG);
    expect(html).toContain('url("' + uri('font/woff2', 'font') + '")');
    expect(html).toContain('<img src="' + png + '" srcset="' + png + ' 1x, ' + png + ' 2x">');
    expect(html).toContain(".src = '" + png + "'");
    // No path into this folder is left, and no private note.
    expect(html).not.toMatch(/(?:img|css|fonts)\/|app\.js|note to self/);
    // It waited for the page before, so it still does; and its text can't close the tag early.
    expect(html.indexOf('querySelector')).toBeGreaterThan(html.indexOf('<img'));
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    // Links out, and within the page, are as they were.
    expect(html).toContain('href="https://example.com/"');
    expect(html).toContain('href="#menu"');
  });

  it('brings the pages it links to, rendered ones as pages, in a zip', async () => {
    put(
      'index.html',
      '<body><a href="menu/lunch.html#soup">Lunch</a><a href="plan.md">Plan</a></body>',
    );
    put('menu/lunch.html', '<body><a href="../index.html">Home</a><img src="../bg.png"></body>');
    put('bg.png', PNG);
    put('plan.md', '# The plan\n\nOpen in March.');
    const c = await copyWork(dir, 'index.html', 'Bakery');
    expect(c.name).toBe('Bakery.zip');
    const read = (f: string) => execFileSync('unzip', ['-p', c.path, 'Bakery/' + f]).toString();
    expect(read('index.html')).toContain('href="menu/lunch.html#soup"');
    expect(read('index.html')).toContain('href="plan.md.html"');
    expect(read('menu/lunch.html')).toContain('href="../index.html"');
    expect(read('menu/lunch.html')).toContain('src="data:image/png');
    expect(read('plan.md.html')).toContain('Open in March.');
  });

  it('never reaches outside the site folder', async () => {
    writeFileSync(join(dir, 'secret.json'), '"private"');
    symlinkSync(join(dir, 'secret.json'), join(dir, 'site', 'link.json'));
    put('.env', 'KEY=1');
    put(
      'index.html',
      '<body><script>fetch("../secret.json");fetch("link.json");fetch(".env")</script>' +
        '<a href="../secret.json">x</a><img src="file:///etc/hosts"></body>',
    );
    const c = await copyWork(dir, 'index.html', 'Bakery');
    expect(c.name).toBe('Bakery.html');
    expect(readFileSync(c.path, 'utf8')).not.toContain(Buffer.from('"private"').toString('base64'));
    await expect(copyWork(dir, '../secret.json', 'x')).rejects.toThrow(/isn’t there/);
  });

  it('says when part of a page could not come', async () => {
    put('parts.js', 'export const a = 1;');
    put(
      'index.html',
      '<body><script type="module">import { a } from "./parts.js";</script></body>',
    );
    expect((await copyWork(dir, 'index.html', 'Game')).partial).toBe(true);
  });

  describe('from an unreviewed starting point', () => {
    const POLICY = '<meta http-equiv="content-security-policy" content="default-src \'none\'';
    beforeEach(() => {
      writeFileSync(join(dir, 'project.json'), JSON.stringify({ startedFrom: { tier: 'pasted' } }));
    });

    it("keeps a stranger's page off the network, before anything of its own", async () => {
      // A fake head in a script, and .htm, each got past this once (Codex review).
      const page = '<script>var a = "<head>";</script><html><head></head><body>Hi</body></html>';
      for (const f of ['index.html', 'other.htm']) {
        put(f, '<!doctype html>' + page);
        const c = await copyWork(dir, f, 'Theirs');
        expect(readFileSync(c.path, 'utf8').startsWith('<!doctype html>' + POLICY)).toBe(true);
      }
    });

    it('shows an SVG as a picture, where its scripts never run, and brings none along', async () => {
      put(
        'logo.svg',
        '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("//x.y")</script></svg>',
      );
      const c = await copyWork(dir, 'logo.svg', 'Theirs');
      expect(c.name).toMatch(/\.html$/);
      expect(readFileSync(c.path, 'utf8')).toContain('<img src="data:image/svg+xml');
      put('index.html', '<body><a href="logo.svg">Logo</a></body>');
      expect((await copyWork(dir, 'index.html', 'Theirs')).name).toBe('Theirs.html');
    });
  });

  it("drops the page's own policy, which would block what is inside it now", async () => {
    put('app.js', 'go()');
    put(
      'index.html',
      '<head><meta http-equiv="Content-Security-Policy" content="script-src \'self\'">' +
        '<script src="app.js"></script></head>',
    );
    const html = readFileSync((await copyWork(dir, 'index.html', 'X')).path, 'utf8');
    expect(html).toBe('<head><script>go()</script></head>');
  });

  it('zips a page linked by a roundabout path', async () => {
    put('index.html', '<body><a href="../site/menu.html">Menu</a></body>');
    put('menu.html', '<body>Soup</body>');
    const c = await copyWork(dir, 'index.html', 'Bakery');
    const read = (f: string) => execFileSync('unzip', ['-p', c.path, 'Bakery/' + f]).toString();
    expect(read('menu.html')).toContain('Soup');
    expect(read('index.html')).toContain('href="menu.html"');
  });

  it('leaves the last copy alone: the share menu may still be reading it', async () => {
    put('index.html', '<body>One</body>');
    const one = await copyWork(dir, 'index.html', 'Bakery');
    put('index.html', '<body>Two</body>');
    await copyWork(dir, 'index.html', 'Bakery');
    expect(readFileSync(one.path, 'utf8')).toContain('One');
  });
});

describe('a copy of anything else', () => {
  it('is a page for a deck, and the file itself for a sheet', async () => {
    put('pitch.slides.md', '# One\n\n---\n\n# Two');
    put('budget.csv', 'Item,Cost\nCake,60');
    const deck = await copyWork(dir, 'pitch.slides.md', 'Party');
    expect(deck.name).toMatch(/\.html$/);
    expect(readFileSync(deck.path, 'utf8')).toContain('<script>');
    const sheet = await copyWork(dir, 'budget.csv', 'Party');
    expect(sheet.name).toMatch(/\.csv$/);
    expect(readFileSync(sheet.path, 'utf8')).toBe('Item,Cost\nCake,60');
  });

  it('is named like a file', () => {
    expect(fileTitle('../a/b: "c"?')).toBe('a b c');
    expect(fileTitle(' ... ')).toBe('In the Loop');
    expect(fileTitle('x'.repeat(200))).toHaveLength(80);
  });
});
