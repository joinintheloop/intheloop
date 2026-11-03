import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  keepSections,
  prepareBuiltinSkills,
  SHIPPED_BUILTIN_DIR,
} from '../src/core/builder/builtin-skills.js';
import { PACKAGE_ROOT } from '../src/core/version.js';
import { tmp } from './helpers.js';

const PPTX = `---
name: pptx
description: "Use this skill any time a .pptx file is involved."
license: Proprietary
---

# PPTX

## Scripts
Run \`python scripts/thumbnail.py\`.

## Deck content and flow
- One message per slide.

## Design Ideas
Don't create boring slides.

### Before Starting
Pick a palette.

### For Each Slide
Every slide needs a visual element.

### Typography
Use Calibri.

### Avoid (Common Mistakes)
- Never add accent lines under titles.

## QA (Required)
python scripts/slide_text.py
`;

function claudeDir(opts: { plugin?: boolean; synced?: 'anthropic' | 'user' | 'broken' } = {}) {
  const dir = tmp();
  if (opts.plugin) {
    const install = join(dir, 'plugins', 'cache', 'fd', '9.9.9');
    mkdirSync(join(install, 'skills', 'frontend-design'), { recursive: true });
    mkdirSync(join(install, 'hooks'), { recursive: true });
    writeFileSync(join(install, 'hooks', 'hooks.json'), '{"hooks":{}}');
    writeFileSync(
      join(install, 'skills', 'frontend-design', 'SKILL.md'),
      '---\nname: frontend-design\ndescription: The installed one.\nlicense: x\n---\n\n# Installed\n',
    );
    writeFileSync(
      join(dir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'frontend-design@claude-plugins-official': [
            { scope: 'user', installPath: install, lastUpdated: '2026-10-28' },
          ],
          'frontend-design@someone-else': [
            { scope: 'user', installPath: '/nope', lastUpdated: '2026-12-01' },
          ],
        },
      }),
    );
  }
  if (opts.synced) {
    const acct = join(dir, 'skills', 'synced', 'org_user');
    mkdirSync(join(acct, 'pptx', 'scripts'), { recursive: true });
    writeFileSync(join(acct, 'pptx', 'scripts', 'thumbnail.py'), 'print(1)');
    writeFileSync(
      join(acct, 'pptx', 'SKILL.md'),
      opts.synced === 'broken' ? PPTX.replace('## Deck content and flow', '## Flow') : PPTX,
    );
    writeFileSync(
      join(acct, 'manifest.json'),
      JSON.stringify({
        skills: [{ name: 'pptx', source: opts.synced === 'user' ? 'user' : 'anthropic' }],
      }),
    );
  }
  return dir;
}

/** Claude's own skills beside the craft guides (ADR-085). */
describe('built-in skills', () => {
  it('always lets the bundled dataviz skill through, and the shipped frontend-design copy', () => {
    const home = tmp();
    const b = prepareBuiltinSkills({ home, claudeDir: claudeDir(), setting: 'on' });
    expect(b.skills).toEqual(['dataviz', 'builtin:frontend-design']);
    expect(b.found['builtin:frontend-design']).toMatch(/^shipped /);
    const plugin = b.plugins[0];
    expect(plugin).toMatchObject({ type: 'local', skipMcpDiscovery: true });
    const md = readFileSync(
      join(plugin?.path ?? '', 'skills', 'frontend-design', 'SKILL.md'),
      'utf8',
    );
    expect(md).toMatch(
      /^---\nname: frontend-design\ndescription: ".{40,}"\n---\n\n# Frontend Design/,
    );
    expect(existsSync(join(plugin?.path ?? '', 'skills', 'frontend-design', 'LICENSE.txt'))).toBe(
      true,
    );
    const manifest = JSON.parse(
      readFileSync(join(plugin?.path ?? '', '.claude-plugin', 'plugin.json'), 'utf8'),
    );
    expect(manifest.name).toBe('builtin');
  });

  it("prefers the person's installed copy from Anthropic's marketplace, and copies only the skill", () => {
    const home = tmp();
    const b = prepareBuiltinSkills({ home, claudeDir: claudeDir({ plugin: true }), setting: 'on' });
    expect(b.found['builtin:frontend-design']).toMatch(/^installed /);
    const root = b.plugins[0]?.path ?? '';
    expect(readFileSync(join(root, 'skills', 'frontend-design', 'SKILL.md'), 'utf8')).toMatch(
      /# Installed/,
    );
    // The plugin's hooks never come along: only the skill's instructions do.
    expect(readdirSync(root).sort()).toEqual(['.claude-plugin', '.hash', 'skills']);
  });

  it("takes only the deck-craft sections of Anthropic's synced pptx skill, never its scripts", () => {
    const home = tmp();
    const b = prepareBuiltinSkills({
      home,
      claudeDir: claudeDir({ synced: 'anthropic' }),
      setting: 'on',
    });
    expect(b.skills).toContain('builtin:pptx');
    const dir = join(b.plugins[0]?.path ?? '', 'skills', 'pptx');
    expect(readdirSync(dir)).toEqual(['SKILL.md']);
    const md = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    expect(md).toMatch(/description: "Anthropic's presentation craft/);
    expect(md).toMatch(/One message per slide/);
    expect(md).toMatch(/Every slide needs a visual element/);
    expect(md).toMatch(/accent lines/);
    expect(md).not.toMatch(/scripts|Calibri|Pick a palette|QA \(Required\)|license/);
  });

  it('skips a synced skill the person wrote, or one whose sections moved', () => {
    for (const synced of ['user', 'broken'] as const) {
      const b = prepareBuiltinSkills({
        home: tmp(),
        claudeDir: claudeDir({ synced }),
        setting: 'on',
      });
      expect(b.skills, synced).not.toContain('builtin:pptx');
    }
  });

  it('can be turned off, or kept to what ships inside Claude Code', () => {
    expect(prepareBuiltinSkills({ home: tmp(), setting: 'off' })).toEqual({
      skills: [],
      plugins: [],
      found: {},
    });
    expect(prepareBuiltinSkills({ home: tmp(), setting: 'bundled' }).skills).toEqual(['dataviz']);
  });

  it('rewrites the plugin only when a skill changed', () => {
    const home = tmp();
    const dir = claudeDir();
    const first = prepareBuiltinSkills({ home, claudeDir: dir, setting: 'on' });
    const stamp = join(first.plugins[0]?.path ?? '', '.hash');
    const before = readFileSync(stamp, 'utf8');
    prepareBuiltinSkills({ home, claudeDir: dir, setting: 'on' });
    expect(readFileSync(stamp, 'utf8')).toBe(before);
    expect(readdirSync(join(home, '.inloop'))).toEqual(['builtin-skills']);
  });

  it('keeps named sections and drops subsections', () => {
    expect(keepSections(PPTX, ['Deck content and flow'])).toBe(
      '## Deck content and flow\n- One message per slide.',
    );
    expect(keepSections(PPTX, ['Missing'])).toBeUndefined();
  });

  it('ships the Apache-2.0 frontend-design copy with its licence and notice', () => {
    expect(SHIPPED_BUILTIN_DIR).toBe(join(PACKAGE_ROOT, 'templates', 'builtin-skills'));
    const files = readdirSync(join(SHIPPED_BUILTIN_DIR, 'frontend-design')).sort();
    expect(files).toEqual(['LICENSE.txt', 'NOTICE', 'SKILL.md']);
    expect(
      readFileSync(join(SHIPPED_BUILTIN_DIR, 'frontend-design', 'LICENSE.txt'), 'utf8'),
    ).toMatch(/Apache License/);
  });
});
