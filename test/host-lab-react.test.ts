import { describe, expect, it } from 'vitest';
import { buildReaction } from '../src/core/evals/lab/react.js';

const q = "Is the pricing page ready for Friday's launch?";

describe('buildReaction', () => {
  it("uses the person's own words for a lookup or a question that needs thought", () => {
    expect(buildReaction('look', 'pricing page', q, 'One moment.')).toEqual({
      line: 'Pricing page, let me look.',
      used: 'topic',
    });
    expect(buildReaction('think', 'a logo', 'Which would you pick for a logo?', 'x').line).toBe(
      'Hmm, the logo. Let me think.',
    );
  });

  it('falls back to the fixed phrase for anything it cannot vouch for', () => {
    const f = 'One moment.';
    expect(buildReaction('heard', 'the round one', 'Go with the round one.', f).used).toBe('heard');
    expect(buildReaction('look', '', q, f).used).toBe('no-topic');
    expect(buildReaction('look', 'pricing page status', q, f).used).toBe('not-verbatim');
    expect(buildReaction('look', 'the pricing page ready for', q, f).used).toBe('too-long');
    expect(buildReaction('look', 'yes', 'yes the hours', f).used).toBe('claims');
    expect(buildReaction('look', '10 am', 'is it at 10 am', f).used).toBe('claims');
    expect(buildReaction('look', 'my site', 'how is my site', f).used).toBe('claims');
  });
});
