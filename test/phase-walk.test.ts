import { describe, expect, it } from 'vitest';
import { initialFacts, type MeetingFacts, pathTo } from '../src/core/meeting/phase.js';

const facts = (o: Partial<MeetingFacts> = {}): MeetingFacts => ({ ...initialFacts('r1'), ...o });

describe('pathTo', () => {
  it('takes the direct step when it is allowed', () => {
    expect(pathTo('review', 'close', facts({ agendaShown: true, planUpdated: true }))).toEqual({
      ok: true,
      path: ['close'],
    });
  });

  it('walks through the phases between when each step holds', () => {
    expect(pathTo('opening', 'close', facts({ agendaShown: true, planUpdated: true }))).toEqual({
      ok: true,
      path: ['review', 'close'],
    });
    const done = facts({
      agendaShown: true,
      planUpdated: true,
      confirmation: { confirmed: true, planRevision: 'r1' },
      scheduled: true,
    });
    expect(pathTo('close', 'ended', done)).toEqual({ ok: true, path: ['schedule', 'ended'] });
  });

  it("never skips what a step requires, and says what's missing first", () => {
    const r = pathTo('opening', 'close', facts({ agendaShown: true }));
    expect(r).toEqual({
      ok: false,
      missing: ['update the plan with what was agreed (update_plan)'],
    });
    const s = pathTo(
      'close',
      'ended',
      facts({ agendaShown: true, planUpdated: true, scheduled: true }),
    );
    expect(s.ok).toBe(false);
    expect(!s.ok && s.missing[0]).toMatch(
      /^to reach ended, first schedule: read the next steps back/,
    );
    expect(pathTo('opening', 'review', facts()).ok).toBe(false);
  });

  it('still refuses what the graph never allows', () => {
    expect(pathTo('review', 'opening', facts({ agendaShown: true })).ok).toBe(false);
    expect(pathTo('ended', 'close', facts()).ok).toBe(false);
    expect(pathTo('close', 'close', facts()).ok).toBe(false);
  });
});
