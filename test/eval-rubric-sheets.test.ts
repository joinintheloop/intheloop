/** Rubric checks that judge work spread over several files (#305). */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { closeBrowser, screenshotSite } from '../src/core/builder/screenshot.js';
import { checkLabel, loadCase } from '../src/core/evals/case.js';
import { graderContent } from '../src/core/evals/grader.js';
import { rubricPages } from '../src/core/evals/runner.js';
import { CASES_DIR } from '../src/core/evals/suite.js';
import { tmp } from './helpers.js';

afterAll(() => closeBrowser());

function project(files: Record<string, string>): string {
  const dir = tmp();
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, 'site', path, '..'), { recursive: true });
    writeFileSync(join(dir, 'site', path), text);
  }
  return dir;
}

const pages = (files: Record<string, string>, check: { page?: string; work?: string }) =>
  rubricPages(join(project(files), 'site'), check);

const sheet = 'Month,Rent\nJanuary,100\n';

describe('the pages a rubric is judged on', () => {
  it('is the one page, or the home page, without `work`', () => {
    expect(pages({}, {})).toEqual({ pages: ['index.html'] });
    expect(pages({}, { page: 'mobile.html' })).toEqual({ pages: ['mobile.html'] });
  });

  it('is every matching file with `work`, the main page first, then by name', () => {
    const files = {
      'summary.csv': sheet,
      'model.csv': sheet,
      'costs.csv': sheet,
      'notes.md': '# Notes',
      'data/revenue.csv': sheet,
    };
    expect(pages(files, { page: 'model.csv', work: '\\.csv$' })).toEqual({
      pages: ['model.csv', 'costs.csv', 'data/revenue.csv', 'summary.csv'],
    });
  });

  it('says so when the main page or every match is missing, instead of judging a blank shot', () => {
    expect(pages({ 'costs.csv': sheet }, { page: 'model.csv', work: '\\.csv$' }).problem).toMatch(
      /model\.csv/,
    );
    expect(pages({}, { work: '\\.csv$' }).problem).toMatch(/nothing in site/);
  });

  it('refuses more files than the judge can take, rather than leaving some out unsaid', () => {
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`s${i}.csv`, sheet]));
    expect(pages(many, { work: '\\.csv$' }).problem).toMatch(/13 files/);
  });
});

describe('what the judge is sent', () => {
  it('names each picture just before it when there are several', () => {
    const content = graderContent({
      images: [
        { page: 'model.csv', base64: 'AAA' },
        { page: 'costs.csv', base64: 'BBB' },
      ],
      rubric: 'R',
      context: 'C',
    });
    expect(content.map((b) => (b.type === 'text' ? b.text.split('\n')[0] : b.type))).toEqual([
      'model.csv:',
      'image',
      'costs.csv:',
      'image',
      expect.stringContaining('2 screenshots'),
    ]);
  });

  it('leaves the single-screenshot prompt as it was, so other cases stay comparable', () => {
    const content = graderContent({
      images: [{ page: 'index.html', base64: 'AAA' }],
      rubric: 'R',
      context: 'C',
    });
    expect(content).toHaveLength(2);
    expect(content[1]).toEqual({
      type: 'text',
      text: 'You are grading one screenshot of a website for an automated eval. Be strict and literal: grade only what is visible. Reason through each rubric point first, then give the verdict that follows from it.\n\nContext: C\n\nRubric (all points must hold to pass):\nR',
    });
  });
});

describe('a sheet shot whole', () => {
  const size = (base64: string) => {
    const png = Buffer.from(base64, 'base64');
    return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  };
  const shoot = async (csv: string, whole: boolean) => {
    const projectDir = project({ 'model.csv': csv });
    const [shot] = await screenshotSite({
      projectDir,
      page: 'model.csv',
      viewports: ['desktop'],
      outDir: join(projectDir, 'shots'),
      label: 's',
      ...(whole && { whole }),
    });
    return size(shot!.base64);
  };

  it('grows past the box a long or wide sheet scrolls in', async () => {
    const long = `Item,Value\n${Array.from({ length: 40 }, (_, i) => `Row ${i},${i}`).join('\n')}`;
    const wide = `${Array.from({ length: 24 }, (_, i) => `Column ${i}`).join(',')}\n${Array(24).fill('1200').join(',')}`;
    const asShown = await shoot(long, false);
    const wholeLong = await shoot(long, true);
    expect(asShown.height).toBeLessThan(900);
    expect(wholeLong.height).toBeGreaterThan(40 * 40);
    expect(wholeLong.width).toBe(1280);
    expect((await shoot(wide, true)).width).toBeGreaterThan(2000);
    // Too big to show whole is said, not cut off and graded anyway.
    const endless = `Item,Value\n${Array.from({ length: 200 }, (_, i) => `Row ${i},${i}`).join('\n')}`;
    await expect(shoot(endless, true)).rejects.toThrow(/too big to show whole/);
  }, 60_000);
});

describe('builder-model-v1', () => {
  it('shows the judge every sheet, main sheet first', () => {
    const rubric = loadCase(join(CASES_DIR, 'builder-model-v1')).checks.find(
      (c) => c.type === 'rubric',
    );
    expect(rubric).toMatchObject({ page: 'model.csv', work: '\\.csv$' });
  });

  it('labels a check over several files apart from the same check on one', () => {
    const one = { type: 'rubric', viewport: 'desktop', page: 'model.csv', rubric: 'R' } as const;
    expect(checkLabel({ ...one, work: '\\.csv$' })).not.toBe(checkLabel(one));
  });
});
