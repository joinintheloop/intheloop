import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RELEASES_URL } from '../src/app/shared/releases.js';

describe('Check for a newer version (B10)', () => {
  it("opens GitHub's latest release, where the site's Download button gets the app", () => {
    expect(RELEASES_URL).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+\/releases\/latest$/);
    const site = readFileSync('web/index.html', 'utf8');
    expect(site).toContain(`href="${RELEASES_URL}/download/InTheLoop-arm64.dmg"`);
    // The name in that address is one the packaging script really makes.
    expect(readFileSync('scripts/package-mac.sh', 'utf8')).toContain('InTheLoop-$ARCH.dmg');
  });

  it('is offered in Settings › About, opening in the browser', () => {
    const settings = readFileSync('src/app/renderer/src/Settings.tsx', 'utf8');
    const about = settings.slice(settings.indexOf('function AboutApp()'));
    expect(about).toMatch(/href=\{RELEASES_URL\} target="_blank"/);
    expect(about).toContain('Check for a newer version');
  });
});
