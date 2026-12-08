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
// The frames Next's dev endpoint was asked about, and whether it answers at all (it doesn't on
// plain dev servers, which is most of this file).
let nextAnswers = false;
const nextAsked: {
  path: string;
  frames: { file: string; line1: number }[];
  isServer: boolean;
}[] = [];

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
    if (
      /^(\/docs)?\/__nextjs_original-stack-frames$/.test(req.url || '') &&
      req.method === 'POST' &&
      nextAnswers
    ) {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const asked = { ...JSON.parse(body), path: req.url };
        nextAsked.push(asked);
        // A dev server still compiling: slower than the lookup waits.
        if (asked.frames.some((frame: { file: string }) => /slow/.test(frame.file))) {
          setTimeout(() => res.end('[]'), 2500);
          return;
        }
        // As Next answers: each frame's original, relative to the project; its own chunks and
        // node_modules come back ignored.
        const answers = asked.frames.map((frame: { file: string; line1: number }) => {
          if (/node_modules|missing/.test(frame.file)) {
            return { status: 'rejected', reason: 'no map' };
          }
          const file = /Counter/.test(frame.file) ? 'app/Counter.js' : 'app/page.js';
          return {
            status: 'fulfilled',
            value: {
              originalStackFrame: {
                file,
                line1: frame.line1 - 17,
                column1: 11,
                methodName: 'Home',
                arguments: [],
                ignored: false,
              },
              originalCodeFrame: null,
            },
          };
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answers));
      });
      return;
    }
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

  it("asks Next's dev server for the file and line of a server component, under both bundlers", async () => {
    nextAnswers = true;
    try {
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
      // As Next 16.5 gives them for the h1 of a fresh create-next-app page.
      const top = `    at fakeJSXCallSite (${origin}/_next/static/chunks/node_modules_next_dist_compiled_react-server-dom-turbopack_1._.js:2110:21)`;
      await fake(
        'turbo',
        [
          'Error: react-stack-top-frame',
          top,
          '    at Home (about://React/Prerender/file:///Users/you/site/.next/dev/server/chunks/ssr/%5Broot-of-the-server%5D__1k73._.js?6:34:276)',
        ].join('\n'),
      );
      await fake(
        'webpack',
        [
          'Error: react-stack-top-frame',
          '    at fakeJSXCallSite (webpack-internal:///(app-pages-browser)/./node_modules/next/dist/compiled/react-server-dom-webpack/cjs/react-server-dom-webpack-client.browser.development.js:3692:19)',
          '    at Home (about://React/Prerender/webpack-internal:///(rsc)/./app/page.js?6:34:100)',
        ].join('\n'),
      );
      await fake(
        'client',
        [
          'Error: react-stack-top-frame',
          '    at Counter (webpack-internal:///(app-pages-browser)/./app/Counter.js:31:87)',
        ].join('\n'),
      );
      await fake(
        'unmapped',
        [
          'Error: react-stack-top-frame',
          '    at Home (about://React/Server/webpack-internal:///(rsc)/./app/missing.js:34:100)',
        ].join('\n'),
      );
      const want = { file: 'app/page.js', line: 17, column: 11, from: 'react' };
      expect(await sourceOf(page, '#turbo')).toMatchObject(want);
      expect(await sourceOf(page, '#webpack')).toMatchObject(want);
      expect(await sourceOf(page, '#client')).toMatchObject({ file: 'app/Counter.js', line: 14 });
      // No answer for the frame: the module, without a line, as before.
      expect(await sourceOf(page, '#unmapped')).toMatchObject({
        file: 'app/missing.js',
        line: null,
      });
      const turbo = nextAsked.find((a) => /\.next/.test(a.frames[0]?.file ?? ''));
      expect(turbo).toMatchObject({ isServer: true });
      // Only Next's frames are sent: the page's own chunk goes through its source map instead.
      expect(turbo?.frames).toHaveLength(1);
      const client = nextAsked.find((a) => /Counter/.test(a.frames[0]?.file ?? ''));
      expect(client).toMatchObject({ isServer: false });

      // React 19.0's prefix for a server frame.
      await fake(
        'rsc19',
        [
          'Error: react-stack-top-frame',
          '    at Home (rsc://React/Server/webpack-internal:///(rsc)/./app/page.js:34:100)',
        ].join('\n'),
      );
      expect(await sourceOf(page, '#rsc19')).toMatchObject(want);
      expect(nextAsked.at(-1)).toMatchObject({ isServer: true });

      // A slow answer costs the line, not the file: the panel gives the whole lookup 3 seconds.
      await fake(
        'slow',
        [
          'Error: react-stack-top-frame',
          '    at Home (about://React/Server/webpack-internal:///(rsc)/./app/slow.js:34:100)',
        ].join('\n'),
      );
      const started = Date.now();
      expect(await sourceOf(page, '#slow')).toMatchObject({ file: 'app/slow.js', line: null });
      expect(Date.now() - started).toBeLessThan(2000);

      // With a basePath, the endpoint is under it, as the scripts are.
      await page.evaluate(() => {
        const script = document.createElement('script');
        script.id = 'base';
        script.type = 'text/plain';
        script.src = '/docs/_next/static/chunks/main.js';
        document.head.append(script);
      });
      expect(await sourceOf(page, '#turbo')).toMatchObject(want);
      expect(nextAsked.at(-1)?.path).toBe('/docs/__nextjs_original-stack-frames');
      await page.evaluate(() => document.getElementById('base')?.remove());
    } finally {
      nextAnswers = false;
    }
  });

  it("names the site's components, not the framework's, on the Components line", async () => {
    await page.evaluate(() => {
      const stack = [
        'Error: react-stack-top-frame',
        '    at Home (webpack-internal:///(app-pages-browser)/./app/page.js:4:7)',
      ].join('\n');
      const ctx = { $$typeof: Symbol.for('react.context'), displayName: 'LayoutRouterContext' };
      const named = (name: string) => Object.assign(() => null, { displayName: name });
      // A default Next app page: <body> from the root layout, the router's own components, then
      // the page's <h1>. Layout and page are server components, so only _debugInfo names them.
      // (React puts a server component's _debugInfo on the element it returns; body and h1 stand
      // in for those here.)
      const body = { type: 'body', _debugInfo: [{ name: 'RootLayout', env: 'Server' }] };
      const h1Under = (names: string[], id: string) => {
        const chain = names.reduce((up: object, name) => ({ type: named(name), return: up }), {
          type: named('OuterLayoutRouter'),
          return: body,
        });
        const h1 = {
          type: 'h1',
          return: { type: ctx, return: chain },
          _debugInfo: [{ time: 1 }, { name: 'Home', env: 'Server' }],
        };
        const el = document.createElement('b');
        el.id = id;
        Object.assign(el, { __reactFiber$t: { ...h1, _debugStack: { stack } } });
        return el;
      };
      // Next 15.5 and Next 16.5, outermost first: their router names differ between versions.
      const next15 = h1Under(
        [
          'ScrollAndFocusHandler',
          'InnerScrollAndFocusHandler',
          'ErrorBoundary',
          'RedirectErrorBoundary',
          'InnerLayoutRouter',
          'SegmentViewNode',
        ],
        'next15-h1',
      );
      const next16 = h1Under(
        [
          'SegmentStateProvider',
          'RenderFromTemplateContext',
          'ScrollHandler',
          'InnerScrollHandler',
          'ErrorBoundary',
          'ErrorBoundaryHandler',
          'LoadingBoundary',
          'HTTPAccessFallbackBoundary',
          'HTTPAccessFallbackErrorBoundary',
          'RedirectBoundary',
          'RedirectErrorBoundary',
          'InnerLayoutRouter',
        ],
        'next16-h1',
      );
      // React Router 7: the route's own component under its wrappers, whose names the published
      // build numbers (DataRoutes2, WithComponentProps2).
      const router = { type: named('RouterProvider2') };
      const routes = { type: named('DataRoutes2'), return: router };
      const route = { type: named('RenderedRoute'), return: routes };
      const wrap = { type: named('WithComponentProps2'), return: route };
      const dash = { type: named('Dashboard'), return: wrap };
      const rr = document.createElement('b');
      rr.id = 'rr-h1';
      Object.assign(rr, { __reactFiber$t: { type: 'h1', return: dash, _debugStack: { stack } } });
      document.body.append(next15, next16, rr);
    });
    expect((await sourceOf(page, '#next15-h1'))?.components).toEqual(['RootLayout', 'Home']);
    expect((await sourceOf(page, '#next16-h1'))?.components).toEqual(['RootLayout', 'Home']);
    expect((await sourceOf(page, '#rr-h1'))?.components).toEqual(['Dashboard']);
  });

  it('says nothing for an element no framework made', async () => {
    expect(await sourceOf(page, '#plain')).toBeNull();
  });
});
