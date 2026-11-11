import { describe, expect, it } from 'vitest';
import { heroFor, statusLine } from '../src/app/renderer/src/home-logic.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { BuildLedger } from '../src/service/build-ledger.js';
import { tmp } from './helpers.js';

// Between meetings, off the happy path: the app was quit mid-build, the build stopped early,
// Claude is waiting on answers, a booking went by. Home says what's true and what to do.
const base = {
  name: 'crumb',
  title: 'Crumb',
  goal: '',
  status: 'waiting',
  changes: 0,
  openTasks: 3,
  openQuestions: 0,
} as unknown as ProjectSummary;

describe('the build ledger', () => {
  it('remembers across a restart which builds were cut off, and which stopped and why', () => {
    const home = tmp();
    const a = new BuildLedger(home);
    a.set('crumb', 'building');
    a.set('garden', 'failed', 'The build stopped after 2 changes.');
    a.set('wedding', 'done');
    a.set('learn', 'paused', 'Paused for your meeting after 1 change.');
    // A new service, as after ⌘Q and reopening.
    const b = new BuildLedger(home);
    expect(b.interrupted().sort()).toEqual(['crumb', 'learn']);
    expect(b.last('garden')).toEqual({
      status: 'failed',
      text: 'The build stopped after 2 changes.',
    });
    expect(b.last('wedding')).toBeUndefined();
  });
});

describe('Home, off the happy path', () => {
  it('says the build stopped, with Try again, instead of waiting quietly', () => {
    const p = {
      ...base,
      lastBuild: { status: 'failed', text: 'The build stopped after 2 changes.' },
    } as ProjectSummary;
    const hero = heroFor(p);
    expect(hero.chip.text).toBe('Build stopped');
    expect(hero.retry).toBe(true);
    expect(hero.story).toMatch(/stopped after 2 changes/);
  });

  it('says Claude is waiting on answers, not that everything is done', () => {
    const hero = heroFor({ ...base, status: 'idle', openTasks: 0, openQuestions: 2 });
    expect(hero.chip.text).toBe('Waiting on you');
    expect(hero.story).toMatch(/2 questions for you/);
  });

  it('never promises a build that is not coming', () => {
    expect(statusLine(base).text).toBe('More planned');
    expect(heroFor(base).story).not.toMatch(/builds while/);
  });

  it('calls a booking that went by missed, and offers to meet now', () => {
    const now = Date.parse('2026-11-10T18:00:00Z');
    const hero = heroFor(
      { ...base, status: 'ready', changes: 2, nextMeeting: '2026-11-09T15:00:00Z' },
      now,
    );
    expect(hero.missed).toBe(true);
    expect(hero.join).toBe('Meet now');
    const soon = heroFor(
      { ...base, status: 'ready', changes: 2, nextMeeting: '2026-11-10T17:50:00Z' },
      now,
    );
    expect(soon.missed).toBeUndefined();
  });
});
