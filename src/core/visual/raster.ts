import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getBrowser, localHost, screenshotProvider } from '../builder/screenshot.js';

/**
 * Turns a loop's picture (an SVG, or the person's photo) into a small square JPEG for the phone
 * (ADR-080). The iPhone has no SVG renderer it can be trusted with, and a picture made here is
 * one small file it only has to show. Made with what the app already renders pages with: the Mac
 * app's offscreen WebKit when it's there, else headless Chromium, with every request blocked (the
 * picture is a data URL already). macOS's `sips` makes the JPEG.
 */

/** Stubbed in tests. `undefined`: no picture this time (the phone shows the pattern). */
export type Rasterize = (
  src: { svg?: string; jpeg?: Buffer },
  px: number,
) => Promise<Buffer | undefined>;

const run = promisify(execFile);

const page = (url: string, px: number) =>
  `<!doctype html><html><head><meta name="viewport" content="width=${px}"><style>html,body{margin:0;padding:0;background:#fff;overflow:hidden}img{display:block;width:${px}px;height:${px}px;object-fit:cover}</style></head><body><img src="${url}" alt=""></body></html>`;

/** PNG or JPEG bytes → a square JPEG `px` a side, with sips. */
async function toJpeg(bytes: Buffer, px: number): Promise<Buffer | undefined> {
  if (process.platform !== 'darwin') return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'inloop-visual-'));
  try {
    const src = join(dir, 'in.png');
    const out = join(dir, 'out.jpg');
    writeFileSync(src, bytes);
    await run(
      'sips',
      [
        '-z',
        String(px),
        String(px),
        '-s',
        'format',
        'jpeg',
        '-s',
        'formatOptions',
        '82',
        src,
        '--out',
        out,
      ],
      { timeout: 15_000 },
    );
    return readFileSync(out);
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const rasterize: Rasterize = async (src, px) => {
  const url = src.svg
    ? `data:image/svg+xml;base64,${Buffer.from(src.svg, 'utf8').toString('base64')}`
    : src.jpeg
      ? `data:image/jpeg;base64,${src.jpeg.toString('base64')}`
      : undefined;
  if (!url) return undefined;
  // Drawn a little larger than shown, so the JPEG is sharp after sips scales it.
  const draw = px * 2;
  const html = page(url, draw);
  const provider = screenshotProvider();
  let shot: Buffer;
  if (provider) {
    const server = createServer((req, res) => {
      if (!localHost(req.headers.host)) {
        res.writeHead(421).end();
        return;
      }
      if (req.url !== '/') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      shot = await provider({
        url: `http://127.0.0.1:${port}/`,
        width: draw,
        height: draw,
        fullPage: false,
        maxHeight: draw,
      });
    } finally {
      server.close();
    }
  } else {
    const b = await getBrowser();
    const context = await b.newContext({ viewport: { width: draw, height: draw } });
    try {
      // The page is inline and the picture a data URL: nothing needs the network.
      await context.route('**/*', (route) => route.abort());
      const p = await context.newPage();
      await p.setContent(html, { waitUntil: 'load' });
      shot = await p.screenshot({ clip: { x: 0, y: 0, width: draw, height: draw } });
    } finally {
      await context.close();
    }
  }
  return toJpeg(shot, px);
};
