import { existsSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { changesSince, pageOf, shotAt, stageShots } from '../src/core/meeting/changes.js';
import { prepareMeeting } from '../src/core/meeting/prepare.js';
import { changedFiles, commit, head } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

afterAll(() => closeBrowser());

/** A project with one held meeting, a live edit during it, its meeting commit, then two builds. */
async function history(name: string) {
  const store = await createProject(name, tmp());
  const base = (await head(store.dir))!;
  store.upsertMeeting({ id: 'mtg_a', mode: 'live', status: 'held', agenda: [], base_commit: base });
  store.write('site/index.html', '<h1>Live edit</h1>');
  await commit(store.dir, 'Live edit during the meeting', { 'InLoop-Run': 'run_live' }, ['site']);
  store.write('notes.txt', 'meeting');
  await commit(store.dir, 'Meeting', { 'InLoop-Meeting': 'mtg_a', 'InLoop-Run': 'run_host' });
  store.write('site/index.html', '<h1 style="font-size:80px">Crumb</h1>');
  await commit(store.dir, 'Bigger name', { 'InLoop-Run': 'run_b' }, ['site']);
  const afterName = (await head(store.dir))!;
  store.write('site/menu.html', '<h1>Menu</h1>');
  await commit(store.dir, 'Add a menu page', { 'InLoop-Run': 'run_b' }, ['site']);
  return { store, afterName };
}

describe('what changed since last time', () => {
  it('lists builder commits after the last meeting, not its live edits or its own commit', async () => {
    const { store } = await history('chg1');
    const changes = await changesSince(store.dir, store.lastHeldMeeting()!);
    expect(changes.map((c) => c.subject)).toEqual(['Bigger name', 'Add a menu page']);
    expect(changes.map((c) => c.page)).toEqual(['index.html', 'menu.html']);
  });

  it('opens the meeting on an overview, with a before/after per change', async () => {
    const { store } = await history('chg2');
    const script = await prepareMeeting(store, 'mtg_b');
    const opening = script.segments[0]!;
    expect(opening.stage.kind).toBe('changes');
    const reviews = script.segments.filter((s) => s.id.startsWith('change-'));
    expect(reviews).toHaveLength(2);
    expect(reviews[0]!.stage).toMatchObject({ kind: 'before_after', page: 'index.html' });
    // No meeting commit masquerading as a change (this happened with M4's script).
    expect(script.segments.map((s) => s.title)).not.toContain('Meeting');
  });

  it('picks the page a commit touched, else the home page', () => {
    expect(pageOf(['plan.md', 'site/styles.css'])).toBe('index.html');
    expect(pageOf(['site/styles.css', 'site/menu/index.html'])).toBe('menu/index.html');
  });

  it('refuses shas that git could read as options', async () => {
    const { store } = await history('chg3');
    await expect(changedFiles(store.dir, '--output=/tmp/x')).rejects.toThrow(/not a commit sha/);
    await expect(shotAt(store.dir, '--all', 'index.html')).rejects.toThrow(/not a revision/);
    await expect(shotAt(store.dir, 'HEAD', '../../etc/passwd.html')).rejects.toThrow(/not a page/);
  });

  it('screenshots the site as it was at each commit, and a new page has no before', async () => {
    const { store, afterName } = await history('chg4');
    const shots = await stageShots(store.dir, {
      kind: 'before_after',
      page: 'index.html',
      before: `${afterName}^`,
      after: afterName,
    });
    expect(shots.before && existsSync(shots.before)).toBe(true);
    expect(shots.after && existsSync(shots.after)).toBe(true);
    expect(shots.before).not.toBe(shots.after);
    // Cached by sha: asking again returns the same file without rendering.
    expect(await shotAt(store.dir, afterName, 'index.html')).toBe(shots.after);

    const menu = await stageShots(store.dir, {
      kind: 'before_after',
      page: 'menu.html',
      before: 'HEAD^',
      after: 'HEAD',
    });
    expect(menu.before).toBeUndefined();
    expect(menu.after).toBeDefined();
    // Two requests at once share one render, and pages whose names flatten alike don't collide.
    store.write('site/a/b.html', '<h1>B</h1>');
    store.write('site/a_b.html', '<h1>A_B</h1>');
    await commit(store.dir, 'Two pages', { 'InLoop-Run': 'run_c' }, ['site']);
    const [x, y] = await Promise.all([
      shotAt(store.dir, 'HEAD', 'a/b.html'),
      shotAt(store.dir, 'HEAD', 'a/b.html'),
    ]);
    expect(x).toBe(y);
    expect(await shotAt(store.dir, 'HEAD', 'a_b.html')).not.toBe(x);
  }, 60_000);
});
