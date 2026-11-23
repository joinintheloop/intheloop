import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { focusProject, statusLine } from '../src/app/renderer/src/home-logic.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { createProject } from '../src/core/project/scaffold.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** B5: one loop with an unreadable sessions.json used to blank Home for every loop. */
const saved = process.env.INLOOP_HOME;
let home: string;
let svc: InLoopService;

beforeAll(async () => {
  home = tmp('inloop-unreadable-');
  process.env.INLOOP_HOME = home;
  await createProject('bakery', home, { title: 'Bakery' });
  await createProject('garden', home, { title: 'Garden' });
  mkdirSync(join(home, 'garden'), { recursive: true });
  writeFileSync(join(home, 'garden', 'sessions.json'), '{ not json');
  svc = new InLoopService({ emit: () => {}, allowPromote: false, noSpeech: true });
});

afterAll(() => {
  svc.shutdown();
  if (saved === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = saved;
});

describe('Home with one unreadable loop', () => {
  it('lists every loop and marks only the broken one', async () => {
    const list = (await svc.call('projects:list', [])) as ProjectSummary[];
    const byName = Object.fromEntries(list.map((p) => [p.name, p]));
    expect(byName.bakery?.title).toBe('Bakery');
    expect(byName.bakery?.unreadable).toBeUndefined();
    expect(byName.garden?.unreadable).toBe(true);
    expect(statusLine(byName.garden as ProjectSummary).text).toBe('Couldn’t read this loop');
    // Never the hero's "Join now".
    expect(focusProject([byName.garden as ProjectSummary])).toBeUndefined();
  });
});
