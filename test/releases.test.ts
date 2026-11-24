import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RELEASES_URL } from '../src/app/shared/releases.js';

describe('Check for a newer version (B10)', () => {
  it("opens GitHub's latest release, the same page as the site's Download button", () => {
    expect(RELEASES_URL).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+\/releases\/latest$/);
    const site = readFileSync('web/index.html', 'utf8');
    expect(site).toContain(`href="${RELEASES_URL}"`);
  });

  it('is offered in Settings › About, opening in the browser', () => {
    const settings = readFileSync('src/app/renderer/src/Settings.tsx', 'utf8');
    const about = settings.slice(settings.indexOf('function AboutApp()'));
    expect(about).toMatch(/href=\{RELEASES_URL\} target="_blank"/);
    expect(about).toContain('Check for a newer version');
  });
});
