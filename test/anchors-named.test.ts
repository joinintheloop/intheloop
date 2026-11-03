import { describe, expect, it } from 'vitest';
import { anchorCoverage } from '../src/core/evals/runner.js';
import { anchorsIn } from '../src/core/work/anchors.js';

describe('anchorCoverage (the anchors_named eval check)', () => {
  it('counts pages, each deck slide and documents, and lists the unnamed and the names', () => {
    const deck = [
      '# The wedding {@title}',
      '---',
      '## Budget {@budget}\n- Venue {@venue}',
      '---',
      // A marker in the speaker notes is not on the slide.
      '## Guests\n- 80 people\nNote: say {@guests} here',
    ].join('\n');
    const inventory = {
      ...anchorsIn('index.html', '<h1 data-anchor="headline">Hi</h1>'),
      ...anchorsIn('plan.slides.md', deck),
      ...anchorsIn('plan.md', '# Plan {@plan}'),
    };
    const c = anchorCoverage(
      [
        { path: 'index.html', kind: 'page' },
        { path: 'rsvp.html', kind: 'page' },
        { path: 'plan.slides.md', kind: 'slides', count: 3 },
        { path: 'plan.md', kind: 'doc' },
        { path: 'budget.csv', kind: 'sheet', count: 4 },
      ],
      inventory,
    );
    expect(c.named).toBe(4);
    expect(c.total).toBe(6);
    expect(c.detail).toBe(
      'pages 1/2, slides 2/3, docs 1/1; unnamed: rsvp.html, plan.slides.md#3; names: headline, title, budget, venue, plan',
    );
  });

  it('leaves out kinds that were not made, and sheets count for nothing', () => {
    expect(anchorCoverage([{ path: 'b.csv', kind: 'sheet' }], {})).toEqual({
      named: 0,
      total: 0,
      detail: '',
    });
    expect(anchorCoverage([{ path: 'a.md', kind: 'doc' }], {}).detail).toBe(
      'docs 0/1; unnamed: a.md',
    );
  });
});
