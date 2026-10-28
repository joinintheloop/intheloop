import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser } from 'playwright';
import { checkPath } from '../guards/paths.js';

/**
 * Screenshots run in the app process (headless Chromium via Playwright), not in the builder's
 * shell, which it doesn't have. That keeps Playwright out of every project and makes every
 * screenshot a traced tool call.
 */

export const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const;
export type ViewportName = keyof typeof VIEWPORTS;

export interface Shot {
  viewport: ViewportName;
  path: string;
  base64: string;
}

let browser: Promise<Browser> | undefined;
async function getBrowser(): Promise<Browser> {
  if (!browser) {
    browser = import('playwright').then(({ chromium }) => chromium.launch({ headless: true }));
  }
  return browser;
}

export async function closeBrowser(): Promise<void> {
  if (browser) await (await browser).close();
  browser = undefined;
}

export async function screenshotSite(opts: {
  projectDir: string;
  page?: string;
  selector?: string;
  viewports?: ViewportName[];
  outDir: string;
  label: string;
}): Promise<Shot[]> {
  const page = opts.page ?? 'index.html';
  const verdict = checkPath(opts.projectDir, join('site', page), 'read');
  if (!verdict.ok) throw new Error(verdict.reason);
  mkdirSync(opts.outDir, { recursive: true });

  const b = await getBrowser();
  const shots: Shot[] = [];
  for (const viewport of opts.viewports ?? ['mobile', 'desktop']) {
    const context = await b.newContext({ viewport: VIEWPORTS[viewport] });
    // The site is static and local. Any network request is either a mistake or a dependency the
    // site-quality skill forbids, so block it and keep screenshots deterministic.
    await context.route(/^https?:/, (route) => route.abort());
    const p = await context.newPage();
    await p.goto(pathToFileURL(verdict.canonical).href, { waitUntil: 'load' });
    const path = join(opts.outDir, `${opts.label}-${viewport}.png`);
    const target = opts.selector ? p.locator(opts.selector).first() : undefined;
    const buffer = target
      ? await target.screenshot({ path, timeout: 5000 })
      : await p.screenshot({ path, fullPage: true });
    shots.push({ viewport, path, base64: buffer.toString('base64') });
    await context.close();
  }
  return shots;
}
