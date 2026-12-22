import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { repairInterrupted } from '../src/core/meeting/repair.js';
import {
  askedToWait,
  CUT_OFF_PHASE,
  planCutOffNotes,
  planFirstVersion,
  saveCutOffWork,
} from '../src/core/meeting/unfinished.js';
import { discardChanges } from '../src/core/project/git.js';
import { allTasks } from '../src/core/project/plan.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { ProjectStore } from '../src/core/project/store.js';
import { InLoopService, sameWall, waitingText } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** #302: what was agreed before a meeting stopped is built, not left for someone to notice. */
let store: ProjectStore;

beforeEach(async () => {
  store = await createProject('bakery', tmp('inloop-cutoff-'));
  store.upsertMeeting({ id: 'mtg_first', mode: 'live', status: 'held', agenda: [] });
});

describe('a meeting that stopped part way', () => {
  it('turns notes no task covers into tasks, in their words, once', () => {
    const planned = store.addFeedback({ text: 'Bigger prices', meetingId: 'mtg_a' });
    store.updatePlan(
      [{ op: 'add_task', phase: 'Menu', text: 'Larger prices', feedback_ids: [planned.id] }],
      'x',
    );
    const loose = store.addFeedback({ text: 'Use the green from the sign', meetingId: 'mtg_a' });
    store.addFeedback({ text: 'From another meeting', meetingId: 'mtg_b' });
    const old = store.addFeedback({ text: 'Blue', meetingId: 'mtg_a' });
    const changed = store.addFeedback({ text: 'No, red', meetingId: 'mtg_a', replaces: [old.id] });

    expect(planCutOffNotes(store, 'mtg_a')).toHaveLength(2);
    const phase = store.readPlan().phases.find((p) => p.title === CUT_OFF_PHASE)!;
    expect(phase.tasks.map((t) => [t.text, t.attrs.fb])).toEqual([
      ['Use the green from the sign', loose.id],
      ['No, red', changed.id],
    ]);
    expect(planCutOffNotes(store, 'mtg_a')).toEqual([]);
  });

  it('commits them, so pausing a build can never discard them', async () => {
    store.addFeedback({ text: 'Use the green from the sign', meetingId: 'mtg_a' });
    expect(await saveCutOffWork(store, 'mtg_a')).toBe(true);
    await discardChanges(store.dir, ['plan.md', 'feedback.md']);
    expect(allTasks(store.readPlan()).map((t) => t.text)).toContain('Use the green from the sign');
    // Nothing new: no build is owed.
    expect(await saveCutOffWork(store, 'mtg_a')).toBe(false);
  });

  it('leaves a first meeting that is still to be had alone', async () => {
    const fresh = await createProject('fresh', tmp('inloop-cutoff-'));
    fresh.addFeedback({ text: 'Something green', meetingId: 'mtg_k' });
    expect(await saveCutOffWork(fresh, 'mtg_k')).toBe(false);
    expect(allTasks(fresh.readPlan()).map((t) => t.text)).not.toContain('Something green');
  });
});

describe('a first meeting that ended before the plan', () => {
  const bare = async () => {
    const s = await createProject('bare', tmp('inloop-cutoff-'));
    s.write('plan.md', '# Plan: Bare\n\n## Goal\n_Not set yet._\n');
    return s;
  };

  it('builds a first version from the charter when nothing else was written down', async () => {
    const s = await bare();
    s.saveCharter({ what: 'A website for a sauna on a raft.' });
    expect(planFirstVersion(s, 'mtg_k')).toHaveLength(1);
    expect(allTasks(s.readPlan())[0]?.text).toContain('A website for a sauna on a raft.');
    // Once: a plan is there now.
    expect(planFirstVersion(s, 'mtg_k')).toEqual([]);
  });

  it('uses what they asked for when it was noted down', async () => {
    const s = await bare();
    s.saveCharter({ what: 'A website.' });
    s.addFeedback({ text: 'Four skies', meetingId: 'mtg_k' });
    planFirstVersion(s, 'mtg_k');
    expect(allTasks(s.readPlan()).map((t) => t.text)).toEqual(['Four skies']);
  });

  it('hears someone who does not want work started yet', () => {
    for (const s of [
      "Don't start building yet, I'm only talking it through.",
      'Please hold off until Monday.',
      'I’m just thinking out loud. Bye.',
      'Do not make anything yet',
    ])
      expect(askedToWait(s), s).toBe(true);
    for (const s of [
      'Four skies, please. See you tomorrow!',
      'Start with the raft.',
      "Don't make it beige.",
      'It should not look like a spa.',
    ])
      expect(askedToWait(s), s).toBe(false);
  });

  it('makes nothing up when it was never said what the thing is', async () => {
    expect(planFirstVersion(await bare(), 'mtg_k')).toEqual([]);
  });
});

describe('a force-quit, looked at when the app starts', () => {
  const quitDuring = (id: string) =>
    store.upsertMeeting({
      id,
      mode: 'live',
      status: 'in_progress',
      agenda: [],
      started_at: new Date(Date.now() - 24 * 3_600_000).toISOString(),
    });
  const start = async () => {
    const service = new InLoopService({ emit: () => undefined, allowPromote: false });
    service.repairInterrupted();
    // It waits for the notes to be saved, then says which builds it picked up.
    const spy = vi
      .spyOn(service as unknown as { buildInBackground: () => void }, 'buildInBackground')
      .mockImplementation(() => undefined);
    await service.resumeBuilds();
    return spy.mock.calls.length;
  };
  afterEach(() => vi.unstubAllEnvs());

  it('builds what was agreed, and tries again if saving it was cut off too', async () => {
    vi.stubEnv('INLOOP_HOME', dirname(store.dir));
    quitDuring('mtg_a');
    store.addFeedback({ text: 'Bigger prices', meetingId: 'mtg_a' });
    // The start before this one closed the meeting and saved the notes, then quit.
    expect(repairInterrupted(store)).toEqual(['mtg_a']);
    await saveCutOffWork(store, 'mtg_a');
    expect(store.meetings().find((m) => m.id === 'mtg_a')?.notes_unsaved).toBe(true);

    expect(await start()).toBe(1);
    expect(store.meetings().find((m) => m.id === 'mtg_a')?.notes_unsaved).toBeUndefined();
  });
});

describe('the build it owes', () => {
  it('waits when it would stop on the same thing, and says why', () => {
    expect(sameWall("rate_limit: You've hit your usage limit.")).toBe(true);
    expect(sameWall('credit balance is too low')).toBe(true);
    expect(sameWall('Claude stopped answering.')).toBe(false);
    expect(waitingText('rate_limit: usage limit')).toMatch(/What you agreed is saved/);
    expect(waitingText('rate_limit: usage limit', Date.now() + 3_600_000)).toMatch(
      /Claude starts on it .* when the limit resets/,
    );
  });
});
