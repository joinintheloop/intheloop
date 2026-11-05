import { describe, expect, it } from 'vitest';
import { onTheirClock } from '../src/core/meeting/their-clock.js';

describe('onTheirClock', () => {
  it('keeps the date and time the person said, whatever offset the host guessed', () => {
    for (const when of [
      '2026-11-10T08:00:00-08:00',
      '2026-11-10T08:00:00+05:00',
      '2026-11-10T08:00:00Z',
      '2026-11-10T08:00:00',
      '2026-11-10T08:00-06:00',
    ]) {
      const d = new Date(onTheirClock(when));
      expect([d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]).toEqual([11, 10, 8, 0]);
    }
  });

  it('gives a full date-time with the local offset', () => {
    expect(onTheirClock('2026-11-10T08:30:15-08:00')).toMatch(
      /^2026-11-10T08:30:15[+-]\d{2}:\d{2}$/,
    );
  });

  it('moves a time inside a daylight-saving gap forward, on the offset it lands in', () => {
    const at = onTheirClock('2027-03-14T02:30:00');
    expect(new Date(at).getTime()).toBe(new Date(2027, 2, 14, 2, 30).getTime());
  });

  it('leaves a format it cannot read alone', () => {
    expect(onTheirClock('Nov 10 2026 8:00 AM')).toBe('Nov 10 2026 8:00 AM');
  });
});
