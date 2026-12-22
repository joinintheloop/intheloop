import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareMeeting } from '../src/core/meeting/prepare.js';
import { repairInterrupted } from '../src/core/meeting/repair.js';
import { createProject, openProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

/** B13: a meeting left `in_progress` by a hard quit was never repaired. */
let home: string;
const HOUR = 3_600_000;

function traceLine(type: string, data: object): string {
  return JSON.stringify({ v: 1, seq: 0, ts: '', run_id: 'r', role: 'host', type, data });
}

beforeAll(async () => {
  home = tmp('inloop-repair-');
  const store = await createProject('bakery', home, { title: 'Bakery' });
  // Its first meeting was had, so the ones below are regular ones.
  store.upsertMeeting({ id: 'mtg_first', mode: 'live', status: 'held', agenda: [] });
});

describe('repairInterrupted', () => {
  it('marks a cut-off meeting held, with a transcript rebuilt from its trace', () => {
    const store = openProject('bakery', home);
    const started = new Date(Date.now() - 3 * HOUR).toISOString();
    store.upsertMeeting({
      id: 'mtg_old',
      mode: 'live',
      status: 'in_progress',
      started_at: started,
      agenda: [],
      run_id: 'run_old',
    });
    // An older record (no pid) whose trace moved just now may still be running: left alone.
    store.upsertMeeting({
      id: 'mtg_live',
      mode: 'live',
      status: 'in_progress',
      started_at: new Date().toISOString(),
      agenda: [],
      run_id: 'run_live',
    });
    mkdirSync(store.path('runs'), { recursive: true });
    const trace = store.path('runs/run_old.jsonl');
    writeFileSync(
      trace,
      `${[
        traceLine('meeting.start', {}),
        traceLine('transcript.line', { line_id: 'L0', speaker: 'host', text: 'Hi Jack.' }),
        traceLine('transcript.line', { line_id: 'L1', speaker: 'person', text: 'Hello.' }),
      ].join('\n')}\n`,
    );
    const lastMoved = new Date(Date.now() - 2 * HOUR);
    utimesSync(trace, lastMoved, lastMoved);
    writeFileSync(store.path('runs/run_live.jsonl'), `${traceLine('meeting.start', {})}\n`);

    expect(repairInterrupted(store)).toEqual(['mtg_old']);
    const byId = Object.fromEntries(store.meetings().map((m) => [m.id, m]));
    expect(byId.mtg_live?.status).toBe('in_progress');
    const old = byId.mtg_old!;
    expect(old.status).toBe('held');
    expect(Math.abs(Date.parse(old.ended_at!) - lastMoved.getTime())).toBeLessThan(1000);
    const text = readFileSync(join(store.dir, old.transcript!), 'utf8');
    expect(text).toContain('Host: Hi Jack.');
    expect(text).toContain('You: Hello.');
    // Run again: nothing left to repair.
    expect(repairInterrupted(store)).toEqual([]);
  });

  it('closes one with no trace, without a transcript', () => {
    const store = openProject('bakery', home);
    store.upsertMeeting({
      id: 'mtg_notrace',
      mode: 'live',
      status: 'in_progress',
      started_at: new Date(Date.now() - HOUR).toISOString(),
      agenda: [],
    });
    expect(repairInterrupted(store)).toEqual(['mtg_notrace']);
    const m = store.meetings().find((x) => x.id === 'mtg_notrace')!;
    expect(m.status).toBe('held');
    expect(m.transcript).toBeUndefined();
  });

  it("goes by the meeting's process when it has one, and keeps a transcript already written", () => {
    const store = openProject('bakery', home);
    const now = new Date().toISOString();
    const base = {
      mode: 'live' as const,
      status: 'in_progress' as const,
      started_at: now,
      agenda: [],
    };
    store.upsertMeeting({ ...base, id: 'mtg_running', pid: 111 });
    store.upsertMeeting({ ...base, id: 'mtg_dead', pid: 222 });
    store.write('transcripts/2026-11-22.md', '# Meeting mtg_dead\n\nHost: Bye.\n');
    expect(repairInterrupted(store, Date.now(), (pid) => pid === 111)).toEqual(['mtg_dead']);
    const byId = Object.fromEntries(store.meetings().map((m) => [m.id, m]));
    expect(byId.mtg_running?.status).toBe('in_progress');
    expect(byId.mtg_dead?.status).toBe('held');
    expect(byId.mtg_dead?.transcript).toBe('transcripts/2026-11-22.md');
    expect(byId.mtg_dead?.pid).toBeUndefined();
  });

  it('leaves a first meeting that never got to a plan still to be had', async () => {
    const store = await createProject('cut-off', home, { title: 'Cut off' });
    store.upsertMeeting({
      id: 'mtg_kickoff',
      mode: 'live',
      status: 'in_progress',
      started_at: new Date(Date.now() - HOUR).toISOString(),
      agenda: [],
    });
    expect(repairInterrupted(store)).toEqual(['mtg_kickoff']);
    // Held, so its transcript, recap and calendar link still work.
    expect(store.meetings()[0]).toMatchObject({ status: 'held', kickoff_unfinished: true });
    expect((await prepareMeeting(store, 'mtg_next')).kind).toBe('onboarding');
  });
});
