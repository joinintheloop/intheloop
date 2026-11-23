import { describe, expect, it } from 'vitest';
import { stepTotal } from '../src/core/builder/builder.js';

/** B11: a small-step loop read "1 of 5 done" and stopped, since a small step does one task. */
describe('stepTotal', () => {
  it('is one task for a small step', () => {
    expect(stepTotal(5, 'small')).toBe(1);
    expect(stepTotal(0, 'small')).toBe(0);
  });
  it('is every open task for a day or a first version', () => {
    expect(stepTotal(5, 'day')).toBe(5);
    expect(stepTotal(5, 'v1')).toBe(5);
    expect(stepTotal(5)).toBe(5);
  });
});
