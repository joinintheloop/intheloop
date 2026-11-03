import { describe, expect, it } from 'vitest';
import {
  guessLoop,
  minutesLine,
  moodIdeas,
  planGlance,
  upcoming,
} from '../src/app/renderer/src/landing-logic.js';
import type { CalendarEvent, LoopDetail } from '../src/app/shared/ipc.js';

const t = (id: string, status: string) => ({ id, text: `task ${id}`, status });

describe('a loop page: the plan at a glance', () => {
  const plan: LoopDetail['plan'] = {
    phases: [
      { title: 'First draft', tasks: [t('a', 'done'), t('b', 'done'), t('x', 'dropped')] },
      { title: 'Preorders', tasks: [t('c', 'todo'), t('d', 'doing'), t('e', 'blocked')] },
    ],
  };

  it('counts done out of the tasks that count, leaving dropped ones out', () => {
    const g = planGlance(plan);
    expect([g.done, g.total]).toEqual([2, 5]);
  });

  it('puts the task in hand apart, and lists the rest in plan order with its phase', () => {
    const g = planGlance(plan);
    expect(g.doing?.id).toBe('d');
    expect(g.phase).toBe('Preorders');
    expect(g.next.map((x) => x.id)).toEqual(['c', 'e']);
  });

  it('shows the last finished first', () => {
    expect(planGlance(plan).recent.map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('takes the next open task’s phase when nothing is in hand', () => {
    const g = planGlance({ phases: [{ title: 'Only', tasks: [t('a', 'done'), t('b', 'todo')] }] });
    expect(g.doing).toBeUndefined();
    expect(g.phase).toBe('Only');
  });

  it('is empty for a loop with no plan yet', () => {
    expect(planGlance({ phases: [] })).toEqual({ done: 0, total: 0, next: [], recent: [] });
  });
});

describe('a loop page: meetings', () => {
  const NOW = Date.parse('2026-11-01T09:00:00Z');
  const ev = (project: string, kind: CalendarEvent['kind'], start: string, end: string) => ({
    project,
    title: project,
    kind,
    start,
    end,
  });

  it('lists this loop’s booked meetings from now, soonest first, the one going on included', () => {
    const events: CalendarEvent[] = [
      ev('crumb', 'meeting', '2026-11-03T10:00:00Z', '2026-11-03T10:25:00Z'),
      ev('crumb', 'meeting', '2026-11-01T08:50:00Z', '2026-11-01T09:15:00Z'),
      ev('crumb', 'held', '2026-10-31T10:00:00Z', '2026-10-31T10:25:00Z'),
      ev('crumb', 'build', '2026-11-01T11:00:00Z', '2026-11-01T12:00:00Z'),
      ev('wedding', 'meeting', '2026-11-02T10:00:00Z', '2026-11-02T10:25:00Z'),
      ev('crumb', 'meeting', '2026-10-30T10:00:00Z', '2026-10-30T10:25:00Z'),
    ];
    expect(upcoming(events, 'crumb', NOW).map((e) => e.start)).toEqual([
      '2026-11-01T08:50:00Z',
      '2026-11-03T10:00:00Z',
    ]);
  });

  it('says how long, what was decided and what was built after, leaving out what is none', () => {
    expect(
      minutesLine({ id: 'm', endedAt: '', minutes: 25, decisions: ['a', 'b'], built: ['x'] }),
    ).toBe('25 minutes · 2 decisions · 1 change after');
    expect(minutesLine({ id: 'm', endedAt: '', minutes: 0, decisions: [], built: [] })).toBe('');
  });
});

describe('a loop page: what to pin on an empty moodboard', () => {
  it('goes by the loop type, else what the goal sounds like, else the general three', () => {
    expect(moodIdeas('event', 'A one-page site for a bakery')[0]).toBe(
      'Venues, tables or flowers you love',
    );
    expect(moodIdeas('open', 'A 10k plan that fits around school drop-offs.')[0]).toBe(
      'A picture of where you want to get to',
    );
    expect(moodIdeas(undefined, 'A one-page site for a sourdough bakery')[0]).toBe(
      'Sites you like the look of',
    );
    expect(moodIdeas(undefined, '', 'Garden party')[0]).toBe('Venues, tables or flowers you love');
    expect(moodIdeas('someones-own-loop', 'Sort out the attic')[0]).toBe(
      'A photo of something with the feel you want',
    );
  });
  it('matches whole words only', () => {
    expect(guessLoop('brandy tasting notes sitemap')).toBeUndefined();
    expect(guessLoop('Brand refresh')).toBe('brand');
  });
});
