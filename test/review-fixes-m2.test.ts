/** Regression tests for the Codex review of Milestone 2. */
import { describe, expect, it } from 'vitest';
import { checkLabel } from '../src/core/evals/case.js';
import { renderedText } from '../src/core/evals/runner.js';

describe('rendered site text', () => {
  it('decodes entities and drops tags so invented facts cannot hide', () => {
    const t = renderedText(
      '<p>1234&nbsp;NE <b>Alberta</b> St &#36;12 &#x24;9 &amp; more</p><style>.a{}</style>',
    );
    expect(t).toContain('1234 NE Alberta St $12 $9 & more');
    expect(/\b\d{1,5}\s+(NE\s+)?Alberta/i.test(renderedText('<p>1 Alberta Street</p>'))).toBe(true);
  });
});

describe('check labels', () => {
  it('are unique per assertion', () => {
    const a = checkLabel({ type: 'task_matching', pattern: 'hours', min: 1 });
    const b = checkLabel({ type: 'task_matching', pattern: 'hours', min: 2 });
    const c = checkLabel({ type: 'decision_matching', pattern: 'x', line: 'L1' });
    const d = checkLabel({ type: 'decision_matching', pattern: 'x', line: 'L2' });
    const r1 = checkLabel({
      type: 'rubric',
      viewport: 'desktop',
      rubric: `${'same prefix '.repeat(10)}one`,
    });
    const r2 = checkLabel({
      type: 'rubric',
      viewport: 'desktop',
      rubric: `${'same prefix '.repeat(10)}two`,
    });
    expect(new Set([a, b, c, d, r1, r2]).size).toBe(6);
  });
});
