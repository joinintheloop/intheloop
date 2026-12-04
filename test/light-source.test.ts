/// <reference lib="dom" />
// In the Loop for Chrome's "which file" lookup (light/extension/source.js), run as the panel runs
// it: the function's own text, in a real Chromium, on a page built by a real React 19 dev build
// with an inline source map. Nothing about React is faked; the page is bundled here with esbuild
// (which tsx brings) from components written to a temporary folder.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The extension is plain JavaScript with no types; this is the one function the test calls.
const sourceModule: string = '../light/extension/source.js';
const { findSource } = (await import(sourceModule)) as {
  findSource: (probe: string) => Promise<unknown>;
};

const work = mkdtempSync(join(tmpdir(), 'inloop-light-source-'));
let server: Server;
let browser: Browser;
let origin = '';

const HERO = `import { Fancy } from 'fancy-ui';

function Button({ children }) {
  return (
    <button className="cta" type="button">
      {children}
    </button>
  );
}

export function Hero({ title }) {
  return (
    <section className="hero">
      <h1>{title}</h1>
      <Button>Order now</Button>
      <Fancy label="Gift cards" />
      <p data-source="src/Note.tsx:7:3" className="note">Closed Mondays</p>
      <a data-source="twitter" className="share">Share</a>
    </section>
  );
}
`;
// A component from a library: its own JSX is in node_modules, so the answer is where the site
// uses it.
const LIBRARY = `export function Fancy({ label }) {
  return <span className="fancy">{label}</span>;
}
`;
const MAIN = `import { createRoot } from 'react-dom/client';
import { Hero } from './Hero.jsx';
createRoot(document.getElementById('root')).render(<Hero title="Fresh bread daily" />);
`;

beforeAll(async () => {
  mkdirSync(join(work, 'src'));
  mkdirSync(join(work, 'node_modules/fancy-ui'), { recursive: true });
  writeFileSync(join(work, 'src/Hero.jsx'), HERO);
  writeFileSync(join(work, 'src/main.jsx'), MAIN);
  writeFileSync(join(work, 'node_modules/fancy-ui/index.jsx'), LIBRARY);
  writeFileSync(
    join(work, 'node_modules/fancy-ui/package.json'),
    JSON.stringify({ name: 'fancy-ui', main: 'index.jsx' }),
  );
  await build({
    entryPoints: [join(work, 'src/main.jsx')],
    outfile: join(work, 'out/main.js'),
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    jsxDev: true,
    sourcemap: 'inline',
    define: { 'process.env.NODE_ENV': '"development"' },
    nodePaths: [resolve('node_modules')],
    logLevel: 'silent',
  });
  server = createServer((req, res) => {
    if (req.url === '/out/main.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(readFileSync(join(work, 'out/main.js')));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      '<!doctype html><div id="root"></div><div id="plain">Plain</div><script type="module" src="/out/main.js"></script>',
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server?.close();
  rmSync(work, { recursive: true, force: true });
});

type Found = {
  file: string | null;
  line: number | null;
  column: number | null;
  from: string;
  components: string[];
} | null;

async function sourceOf(page: Page, selector: string): Promise<Found> {
  await page.evaluate(
    (s) => document.querySelector(s)?.setAttribute('data-loop-probe', 'p1'),
    selector,
  );
  // As chrome.scripting sends it: the function's text, called with its arguments.
  return page.evaluate(`(${findSource.toString()})('p1')`) as Promise<Found>;
}

describe('which file an element comes from (In the Loop for Chrome)', () => {
  let page: Page;
  beforeAll(async () => {
    page = await browser.newPage();
    await page.goto(`${origin}/`);
    await page.waitForSelector('.cta');
  });

  it('finds the line of JSX that made the element, in a React 19 dev build', async () => {
    const found = await sourceOf(page, '.cta');
    expect(found).toMatchObject({ line: 5, column: 5, from: 'react' });
    expect(found?.file).toMatch(/(^|\/)src\/Hero\.jsx$/);
    expect(found?.components).toEqual(['Hero', 'Button']);
    expect(await sourceOf(page, 'h1')).toMatchObject({ line: 14, column: 7 });
    // The mark comes off the page again.
    expect(await page.locator('[data-loop-probe]').count()).toBe(0);
  });

  it("points at the site's own use of a library component, not the library", async () => {
    const found = await sourceOf(page, '.fancy');
    expect(found?.file).toMatch(/(^|\/)src\/Hero\.jsx$/);
    expect(found?.line).toBe(16);
  });

  it('reads a data-source attribute a build plugin wrote', async () => {
    expect(await sourceOf(page, '.note')).toMatchObject({
      file: 'src/Note.tsx',
      line: 7,
      from: 'attribute',
    });
  });

  it('ignores a data-source that is not a file, and asks React instead', async () => {
    const found = await sourceOf(page, '.share');
    expect(found).toMatchObject({ line: 18, from: 'react' });
    expect(found?.file).toMatch(/(^|\/)src\/Hero\.jsx$/);
  });

  it("reads Next's webpack frames, and a server component's, and skips its build chunks", async () => {
    const fake = (id: string, stack: string) =>
      page.evaluate(
        ({ i, st }) => {
          const el = document.createElement('b');
          el.id = i;
          Object.assign(el, { __reactFiber$t: { type: 'b', _debugStack: { stack: st } } });
          document.body.append(el);
        },
        { i: id, st: stack },
      );
    await fake(
      'wp',
      [
        'Error: react-stack-top-frame',
        '    at exports.jsxDEV (webpack-internal:///(app-pages-browser)/./node_modules/next/dist/compiled/react/cjs/react-jsx-dev-runtime.development.js:333:29)',
        '    at Counter (webpack-internal:///(app-pages-browser)/./app/Counter.js:14:87)',
        '    at Object.react_stack_bottom_frame (webpack-internal:///(app-pages-browser)/./node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js:28657:20)',
      ].join('\n'),
    );
    await fake(
      'rsc',
      [
        'Error: react-stack-top-frame',
        '    at Home (about://React/Prerender/webpack-internal:///(rsc)/./app/page.js?6:36:100)',
      ].join('\n'),
    );
    await fake(
      'chunk',
      [
        'Error: react-stack-top-frame',
        '    at Home (about://React/Server/file:///Users/you/site/.next/dev/server/chunks/ssr/root._.js?7:75:276)',
      ].join('\n'),
    );
    expect(await sourceOf(page, '#wp')).toMatchObject({ file: 'app/Counter.js', line: null });
    expect(await sourceOf(page, '#rsc')).toMatchObject({ file: 'app/page.js', line: null });
    expect(await sourceOf(page, '#chunk')).toBeNull();
  });

  it('says nothing for an element no framework made', async () => {
    expect(await sourceOf(page, '#plain')).toBeNull();
  });
});
