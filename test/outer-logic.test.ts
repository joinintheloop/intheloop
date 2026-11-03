import { describe, expect, it } from 'vitest';
import {
  groupItems,
  moveOptions,
  moveTo,
  nextSteps,
  pendingTotal,
  toReview,
  whereKey,
} from '../src/app/renderer/src/outer-logic.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import type { OuterProposal, OuterView } from '../src/core/outer/shared.js';

/** The Outer Loop window's logic (ADR-069), without React. */

const item = (id: string, dest: OuterProposal['dest'], more: Partial<OuterProposal> = {}) =>
  ({ id, dest, text: id, why: 'w', state: 'pending', ...more }) as OuterProposal;

const project = (name: string, more: Partial<ProjectSummary>): ProjectSummary => ({
  name,
  title: name.toUpperCase(),
  goal: '',
  openTasks: 0,
  doneTasks: 0,
  status: 'idle',
  loop: 'open',
  workCount: 0,
  changes: 0,
  openQuestions: 0,
  ...more,
});

describe('the Outer Loop review', () => {
  it('groups proposals in a fixed order and leaves out empty groups', () => {
    const groups = groupItems([item('a', 'loop'), item('b', 'about'), item('c', 'pin')]);
    expect(groups.map((g) => g.label)).toEqual([
      'About you',
      'For a moodboard',
      'New loops to start',
    ]);
  });

  it('round-trips every Move choice', () => {
    const view = {
      loops: [{ name: 'crumb', title: 'Crumb' }],
      boards: [
        { key: null, title: 'Everything you like' },
        { key: 'crumb', title: 'Crumb' },
      ],
    };
    const options = moveOptions(view);
    expect(options.map((o) => o.value)).toEqual([
      'about',
      'memory:do',
      'memory:dont',
      'pin:',
      'pin:crumb',
      'note:crumb',
      'loop',
    ]);
    expect(moveTo('pin:')).toEqual({ dest: 'pin', board: null });
    expect(moveTo('note:crumb')).toEqual({ dest: 'note', loop: 'crumb' });
    expect(moveTo('note:')).toBeUndefined();
    expect(whereKey(item('x', 'pin', { board: null }))).toBe('pin:');
    expect(whereKey(item('x', 'memory', { memoryKind: 'dont' }))).toBe('memory:dont');
  });

  it('counts what is waiting, and keeps sorting and failed dumps in review', () => {
    const d = (id: string, status: 'sorting' | 'sorted' | 'failed', pending: number) => ({
      id,
      kind: 'dump' as const,
      from: 'mac' as const,
      at: '',
      status,
      excerpt: '',
      items: [],
      pending,
    });
    const view: OuterView = {
      offers: { interview: false, dump: false },
      dumps: [d('a', 'sorting', 0), d('b', 'sorted', 2), d('c', 'sorted', 0), d('e', 'failed', 0)],
      loops: [],
      boards: [],
    };
    expect(pendingTotal(view)).toBe(2);
    expect(toReview(view).map((x) => x.id)).toEqual(['a', 'b', 'e']);
  });
});

describe('what Claude suggests next across loops', () => {
  it('reads what each loop already says, readiest first, at most four, never busy ones', () => {
    const steps = nextSteps([
      project('idle', { status: 'idle' }),
      project('busy', { status: 'building' }),
      project('new', { status: 'new' }),
      project('asks', { status: 'idle', openQuestions: 2 }),
      project('ready', { status: 'ready' }),
      project('booked', { status: 'idle', nextMeeting: '2026-11-02T10:00:00Z' }),
    ]);
    expect(steps.map((s) => s.project)).toEqual(['ready', 'asks', 'new', 'idle']);
    expect(steps[1]!.text).toBe('2 questions are waiting for your answer.');
  });
});
