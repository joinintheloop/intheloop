import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_SKILLS } from '../src/core/builder/builder.js';
import { addMissingSkills, createProject } from '../src/core/project/scaffold.js';
import { PACKAGE_ROOT } from '../src/core/version.js';
import { tmp } from './helpers.js';

const SKILLS = join(PACKAGE_ROOT, 'templates', 'project', '.claude', 'skills');

/** The built-in craft skills (ADR-058): our own, loaded for every build, nothing third-party. */
describe('craft skills', () => {
  it('every skill the builder loads ships in the template, and every template skill is loaded', () => {
    expect(readdirSync(SKILLS).sort()).toEqual([...PROJECT_SKILLS].sort());
    for (const name of PROJECT_SKILLS) {
      const md = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
      expect(md).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .{40,}\\n---`));
    }
  });

  it('craft skills hold the work to a bar, then to the standing feedback', () => {
    for (const name of [
      'site-quality',
      'brand-identity',
      'slide-deck',
      'financial-model',
      'written-doc',
    ]) {
      const md = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
      expect(md, name).toMatch(/## What excellent looks like/);
      expect(md, name).toMatch(/screenshot_site/);
      expect(md, name).toMatch(/standing piece of feedback/);
      // Excellent on an iPhone too, checked at 390px (the owner, Oct 31).
      expect(md, name).toMatch(/phone/i);
      expect(md, name).toMatch(/phone check/);
      // Skills stay short: goals and a bar, not a script (Anthropic's skill guidance).
      expect(md.split(/\s+/).length, name).toBeLessThan(900);
    }
  });

  it("points at Claude's own skills only when they're listed, and keeps its own checks (ADR-085)", () => {
    const read = (n: string) => readFileSync(join(SKILLS, n, 'SKILL.md'), 'utf8');
    expect(read('site-quality')).toMatch(
      /`frontend-design` skill is in your list[\s\S]*this guide wins/,
    );
    expect(read('brand-identity')).toMatch(/if Anthropic's `frontend-design` skill is listed/);
    expect(read('slide-deck')).toMatch(/If `pptx` is listed/);
    expect(read('financial-model')).toMatch(/If `dataviz` is listed/);
  });

  it('options or a pick is one judgement rule, leaned by the role, and the person wins (ADR-085)', () => {
    const builder = readFileSync(join(PACKAGE_ROOT, 'prompts', 'builder.md'), 'utf8');
    expect(builder).toMatch(/\*\*Options, or your pick\.\*\*/);
    expect(builder).toMatch(/they asked for options/);
    expect(builder).toMatch(
      /nothing in the brief, the moodboards, the standing feedback or `decisions\.md` settles it/,
    );
    expect(builder).toMatch(/name the runner-up/);
    expect(builder).toMatch(/You're the board/);
    expect(builder).toMatch(/Standing feedback about this .* beats all of it/);
    // The old fixed rule is gone from the guides.
    for (const name of ['brand-identity', 'site-quality']) {
      const md = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
      expect(md, name).toMatch(/rule in your instructions/);
    }
    expect(readFileSync(join(SKILLS, 'brand-identity', 'SKILL.md'), 'utf8')).not.toMatch(
      /- \[ \] Three genuinely different ideas/,
    );
  });

  it('gives an older project the skills it is missing, and leaves its own copies alone', async () => {
    const store = await createProject('older', tmp(), { loop: 'website' });
    const skills = join(store.dir, '.claude', 'skills');
    rmSync(join(skills, 'financial-model'), { recursive: true });
    writeFileSync(join(skills, 'site-quality', 'SKILL.md'), 'their own');
    expect(addMissingSkills(store.dir)).toEqual(['financial-model']);
    expect(existsSync(join(skills, 'financial-model', 'SKILL.md'))).toBe(true);
    expect(readFileSync(join(skills, 'site-quality', 'SKILL.md'), 'utf8')).toBe('their own');
    expect(addMissingSkills(store.dir)).toEqual([]);
  });
});
