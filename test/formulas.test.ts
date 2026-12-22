import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatValue, literal, Workbook } from '../src/core/work/formulas.js';
import { parseCsv, portableCsv, renderWork, sheetCells } from '../src/core/work/render.js';
import { tmp } from './helpers.js';

const shown = (csv: string, sheets: Record<string, string> = {}) =>
  sheetCells('/x/model.csv', csv, (name) =>
    sheets[name] === undefined ? undefined : parseCsv(sheets[name]!),
  ).map((r) => r.map((c) => c.text));

describe('sheet formulas (ADR-058)', () => {
  it('reads plain cells the way a person typed them', () => {
    expect(literal('$1,200')).toEqual({ n: 1200, f: 'currency', cur: '$' });
    expect(literal('45%')).toEqual({ n: 0.45, f: 'percent' });
    expect(literal('-$3.50')).toEqual({ n: -3.5, f: 'currency', cur: '$' });
    expect(literal('1,2')).toBe('1,2');
    expect(literal('Jan')).toBe('Jan');
    expect(formatValue({ n: -1234.5, f: 'currency' })).toBe('-$1,234.50');
    expect(formatValue({ n: 0.083, f: 'percent' })).toBe('8.3%');
  });

  it('works out arithmetic, ranges and functions, keeping money as money', () => {
    const csv = [
      'Item,Jan,Feb,Mar,Total',
      // A formula with a comma is quoted, as in any CSV.
      'Members,30,"=ROUND(B2*1.08,0)","=MIN(ROUND(C2*1.08,0),35)",=SUM(B2:D2)',
      'Price,$150,=B3,=C3,',
      'Revenue,=B2*B3,=C2*C3,=D2*D3,=SUM(B4:D4)',
      'Margin,=B4/E4,"=IF(C4>B4,""up"",""down"")","=IFERROR(1/0,""n/a"")",=AVERAGE(B4:D4)',
    ].join('\n');
    expect(shown(csv)).toEqual([
      ['Item', 'Jan', 'Feb', 'Mar', 'Total'],
      ['Members', '30', '32', '35', '97'],
      ['Price', '$150', '$150', '$150', ''],
      ['Revenue', '$4,500', '$4,800', '$5,250', '$14,550'],
      ['Margin', '0.31', 'up', 'n/a', '$4,850'],
    ]);
  });

  it('takes a cell minus another sheet’s cell as a subtraction, not a hyphenated name (#305)', () => {
    const plan = 'Month,Cash\nJan,$5\nFeb,$7\n';
    const sheets = { plan, 'what-if': plan, 'q1-costs': plan };
    expect(
      shown('A,B\n9,=A2-plan!B2\n9,=A3-A2-plan!B2\n9,=A4-what-if!B3', sheets).map((r) => r[1]),
    ).toEqual(['B', '$4', '-$5', '$2']);
    // Sheets really named with a hyphen still read, even when the name starts like a cell.
    expect(shown('A,B\n9,=what-if!B2\n9,=q1-costs!B3', sheets).map((r) => r[1])).toEqual([
      'B',
      '$5',
      '$7',
    ]);
    // And a sheet that isn't there is still an error.
    expect(shown('A,B\n9,=A2-nope!B2', sheets)[1]![1]).toBe('#REF!');
  });

  it('reads assumptions from a sibling sheet by name', () => {
    const assumptions = 'Assumption,Value\nRent,"$3,400"\nGrowth,8%\n';
    expect(
      shown('Month,Rent,Next\nJan,=assumptions!B2,=B2*(1+assumptions!$B$3)', { assumptions }),
    ).toEqual([
      ['Month', 'Rent', 'Next'],
      ['Jan', '$3,400', '$3,672'],
    ]);
  });

  it('shows errors instead of guessing, and marks them', () => {
    const cells = sheetCells(
      '/x/m.csv',
      'a,b\n=1/0,=nope!A1\n=A9,=FOO(1)\n=B4,=A4\n',
      () => undefined,
    );
    expect(cells.slice(1).map((r) => r.map((c) => c.error ?? c.text))).toEqual([
      ['#DIV/0!', '#REF!'],
      ['0', '#NAME?'],
      ['#CYCLE!', '#CYCLE!'],
    ]);
    expect(new Workbook('m', [['=(1+']]).cell(0, 0).error).toBe('#ERROR!');
  });

  it('renders worked-out values with the formula kept for anyone who looks', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'assumptions.csv'), 'Name,Value\nPrice,$55\n');
    const csv = 'Item,Amount\nClass,=assumptions!B2*10\nBad,=1/0\n';
    const html = renderWork(join(dir, 'model.csv'), csv);
    expect(html).toContain('>$550</td>');
    expect(html).toContain('data-formula="=assumptions!B2*10"');
    expect(html).toMatch(/class="[^"]*err[^"]*"[^>]*>#DIV\/0!/);
    expect(html).not.toContain('>=assumptions');
  });

  it('only reads sibling sheets that are really in the same folder', () => {
    const root = tmp();
    const site = join(root, 'site');
    mkdirSync(site);
    writeFileSync(join(root, 'secret.csv'), 'k,v\npassword,hunter2\n');
    symlinkSync(join(root, 'secret.csv'), join(site, 'leak.csv'));
    const html = renderWork(join(site, 'm.csv'), 'a\n=leak!B2\n=../secret!B2\n');
    expect(html).not.toContain('hunter2');
    expect(html).toContain('#REF!');
  });

  it('exports formulas that read another sheet as their values, and keeps the rest', () => {
    const load = (n: string) => (n === 'inputs' ? parseCsv('k,v\nRent,"$3,400"\n') : undefined);
    expect(portableCsv('/x/m.csv', 'a,b\n=inputs!B2,"=SUM(A2,1)"\n', load)).toBe(
      'a,b\n$3400,"=SUM(A2,1)"\n',
    );
  });

  it('keeps blank rows, single-cell references and other currencies as a spreadsheet would (Codex review)', () => {
    // A blank row 3: the output stays in B4, and =B4 reads it.
    expect(shown('k,v\nIn,2\n,\nOut,=B2*3\nAgain,=B4\n')[4]).toEqual(['Again', '6']);
    expect(shown('a,b\nx,\n=COUNT(B2),=SUM(A2)\n')[2]).toEqual(['0', '0']);
    expect(shown('a,b\n£100,=A2*2\n')[1]).toEqual(['£100', '£200']);
  });

  it('exports a cross-sheet value at full precision, so later formulas compute the same', () => {
    const load = (n: string) => (n === 'inputs' ? parseCsv('k,v\nThird,=1/3\n') : undefined);
    const out = portableCsv('/x/m.csv', 'a,b\n=inputs!B2,=A2*3\n', load);
    expect(out.split('\n')[1]).toBe(`${1 / 3},=A2*3`);
  });

  it('gives the host the sheet as it reads on stage, values not formulas', async () => {
    const { pageText } = await import('../src/core/work/page-text.js');
    const dir = tmp();
    writeFileSync(join(dir, 'assumptions.csv'), 'k,v\nRent,"$3,400"\n');
    writeFileSync(join(dir, 'model.csv'), 'Month,Rent\nJan,=assumptions!B2*1\n');
    expect(pageText(dir, 'model.csv')).toContain('Jan, $3,400');
  });
});
