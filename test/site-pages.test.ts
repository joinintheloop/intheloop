import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The public site's pages (web/*.html): what must stay true until launch, and the launch switch
// (ADR-116, web/README.md "Launch day").
const web = join(import.meta.dirname, '../web');
const pages = readdirSync(web).filter((f) => f.endsWith('.html'));
const read = (f: string) => readFileSync(join(web, f), 'utf8');

describe('the public site', () => {
  it('keeps every page out of search engines until launch', () => {
    expect(pages.length).toBeGreaterThan(6);
    for (const page of pages) {
      expect(read(page), page).toContain('<meta name="robots" content="noindex">');
    }
    expect(read('robots.txt')).toContain('Disallow: /');
  });

  it('has one launch switch per piece, both still before launch', () => {
    const css = read('styles.css');
    expect(css).toContain('.mac-out { display: none !important; }');
    expect(css).toContain('.chrome-out { display: none !important; }');
  });

  it('hides every link that only works after launch behind that switch', () => {
    // A link to a release, a repository or the Chrome repo sits in an element marked *-out, or in
    // running text that the flip PR changes (#202). Buttons and footer links must be switched.
    for (const page of pages) {
      const html = read(page);
      for (const m of html.matchAll(
        /<a class="(btn|quiet)[^"]*"[^>]*href="https:\/\/github\.com[^"]*"/g,
      )) {
        const before = html.slice(Math.max(0, (m.index ?? 0) - 400), m.index);
        // Marked itself, or inside a block opened with a *-out class that hasn't closed yet.
        const opened = Math.max(before.lastIndexOf('mac-out'), before.lastIndexOf('chrome-out'));
        const closed = Math.max(before.lastIndexOf('</div>'), before.lastIndexOf('</p>'));
        const switched = /(mac|chrome)-out/.test(m[0]) || opened > closed;
        expect(switched, `${page}: ${m[0]}`).toBe(true);
      }
      for (const m of html.matchAll(/<p class="links">.*<\/p>/g)) {
        for (const a of m[0].matchAll(/<a [^>]*href="https:\/\/github\.com[^"]*"[^>]*>/g)) {
          expect(a[0], page).toMatch(/class="(mac|chrome)-out"/);
        }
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
