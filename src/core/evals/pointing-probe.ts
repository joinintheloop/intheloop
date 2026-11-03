import { existsSync } from 'node:fs';
import { serveSite } from '../builder/screenshot.js';
import type { TraceEvent } from '../trace/events.js';
import { kindOf } from '../work/render.js';

/** The stage's size in the app, roughly: the page the orb points into. */
const STAGE = { width: 1280, height: 800 };

/**
 * Runs in the page, so it's a plain JS string like the orb's own client: a bundler's helpers
 * (tsx names functions with `__name`) don't exist there, and a function passed in failed silently.
 */
const FIND_ON_SCREEN = `(name) => {
  const visible = (el) => {
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return false;
    return getComputedStyle(el).visibility !== 'hidden';
  };
  const el = [...document.querySelectorAll('[data-anchor="' + name + '"]')].find(visible);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  const b = el.getBoundingClientRect();
  return b.bottom > 4 && b.right > 4 && b.top < innerHeight - 4 && b.left < innerWidth - 4;
}`;

/**
 * Whether each anchor the orb pointed at shows on screen, measured the way the orb's eyes in the
 * page do (`preview/orb.ts`): the first `[data-anchor]` with that name that has a size and isn't
 * hidden, scrolled into view, inside the viewport. For a deck, on its slide. It reads the site as
 * it is now, so for an old meeting it can differ from what the person saw (ADR-043).
 *
 * Returns `page|at` → on screen. Nothing at all when the browser can't start.
 */
export async function probeAnchors(
  siteDir: string,
  pairs: { page: string; at: string }[],
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (!pairs.length || !existsSync(siteDir)) return out;
  let chromium: typeof import('playwright').chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    return out;
  }
  const { origin, server } = await serveSite(siteDir);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch();
    const byPage = new Map<string, string[]>();
    for (const p of pairs) byPage.set(p.page, [...(byPage.get(p.page) ?? []), p.at]);
    for (const [page, names] of byPage) {
      const [file, slide] = page.split('#') as [string, string | undefined];
      const context = await browser.newContext({ viewport: STAGE });
      // Builder-written pages: nothing leaves the local site, as for screenshots (Codex review).
      await context.route('**/*', (route) =>
        route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
      );
      const tab = await context.newPage();
      try {
        await tab.goto(`${origin}/${file}${kindOf(file) === 'slides' && slide ? `#${slide}` : ''}`);
        await tab.waitForTimeout(150);
        for (const at of [...new Set(names)]) {
          const on = (await tab.evaluate(`(${FIND_ON_SCREEN})(${JSON.stringify(at)})`)) === true;
          out.set(`${page}|${at}`, on);
        }
      } catch {
        // A page that won't load: its anchors stay unchecked.
      } finally {
        await context.close();
      }
    }
  } catch {
    // No browser: nothing checked, and the scorecard says so.
  } finally {
    await browser?.close();
    server.close();
  }
  return out;
}

/** The anchors a meeting's heard beats pointed at, for the probe. */
export function pointedAnchors(events: TraceEvent[]): { page: string; at: string }[] {
  const out: { page: string; at: string }[] = [];
  for (const e of events) {
    if (e.type !== 'beats.heard') continue;
    const d = e.data as {
      page?: string;
      beats: { at?: string; heard: boolean; found?: boolean }[];
    };
    if (!d.page) continue;
    for (const b of d.beats) if (b.at && b.heard && b.found) out.push({ page: d.page, at: b.at });
  }
  return out;
}
