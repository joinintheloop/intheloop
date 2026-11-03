import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { type OrbInput, orbView } from '../src/app/shared/orb.js';
import { LISTEN, LISTEN_START, listen, nextCheck } from '../src/app/shared/orb-listen.js';
import {
  listenSpot,
  logoF,
  perim,
  rewindFrames,
  rewindOrbit,
  turnFrames,
} from '../src/app/shared/orb-motion.js';
import { turnNote } from '../src/core/meeting/navigate.js';
import { checkDraft, type PlanDraft } from '../src/core/meeting/presenter.js';
import { cleanLabel } from '../src/core/meeting/put-back.js';
import { putBack } from '../src/core/meeting/put-back-git.js';
import { followPlan, PUT_BACK_NOTE } from '../src/core/meeting/put-back-tasks.js';
import type { Beat, MeetingScript } from '../src/core/meeting/stage.js';
import { walkOrder } from '../src/core/meeting/walk.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { commit, head, trailersOf } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { AppChannel } from '../src/service/app-channel.js';
import { tmp } from './helpers.js';

const b = (id: string, say: string, at?: string): Beat => ({ id, say, ...(at && { at }) });
const ids = (beats: Beat[]) => beats.map((x) => x.id);

describe('the spotlight walk: beats in reading order', () => {
  const page = ['emblem', 'name', 'tagline', 'order'];

  it('walks a page top to bottom when the planner jumped about', () => {
    const w = walkOrder(
      [
        b('o', 'Ordering is one tap now.', 'order'),
        b('n', 'The name is twice the size.', 'name'),
        b('t', 'This line says where you are.', 'tagline'),
      ],
      page,
    );
    expect(ids(w.beats)).toEqual(['n', 't', 'o']);
    expect(w.reordered).toBe(true);
  });

  it('keeps an intro and a closing question where they are, and sorts between them', () => {
    const w = walkOrder(
      [
        b('hi', 'Here is the new home page.'),
        b('o', 'Ordering is one tap.', 'order'),
        b('e', 'The emblem is drawn by hand.', 'emblem'),
        b('q', 'What do you think?'),
        b('t', 'The tagline is new.', 'tagline'),
        b('n', 'The name is bigger.', 'name'),
      ],
      page,
    );
    expect(ids(w.beats)).toEqual(['hi', 'e', 'o', 'q', 'n', 't']);
  });

  it('moves a beat that leans on the one before together with it', () => {
    const w = walkOrder(
      [
        b('o', 'Ordering is one tap.', 'order'),
        b('o2', 'It goes straight to checkout.', 'order'),
        b('n', 'The name is bigger.', 'name'),
        b('n2', 'And it fits on a phone.', 'tagline'),
      ],
      page,
    );
    expect(ids(w.beats)).toEqual(['n', 'n2', 'o', 'o2']);
  });

  it("keeps the planner's order when the words count, or are already in order", () => {
    const counted = [
      b('o', 'First, ordering is one tap.', 'order'),
      b('n', 'Second, the name is bigger.', 'name'),
    ];
    expect(walkOrder(counted, page)).toEqual({ beats: counted, reordered: false });
    const sorted = [b('n', 'The name.', 'name'), b('o', 'The button.', 'order')];
    expect(walkOrder(sorted, page)).toEqual({ beats: sorted, reordered: false });
    // Anchors it can't place (not on this page) are left alone.
    const unknown = [b('x', 'Elsewhere.', 'footer'), b('n', 'The name.', 'name')];
    expect(walkOrder(unknown, page).beats).toEqual(unknown);
  });

  it('is applied when a plan is saved, so the words and the orb both follow it', () => {
    const base: MeetingScript = {
      meetingId: 'mtg_x',
      kind: 'regular',
      prepStatus: 'ready',
      segments: [
        {
          id: 'opening',
          title: 'Opening',
          say: 'Hi',
          stage: { kind: 'agenda', items: ['The site'] },
        },
      ],
    } as unknown as MeetingScript;
    const draft = {
      story: 'A walk',
      segments: [
        { id: 'opening', title: 'Hello', section: 'Opening', script: 'Hello.', use: 'opening' },
        {
          id: 'home',
          title: 'The home page',
          section: 'What changed',
          stage: { kind: 'site', page: 'index.html' },
          beats: [
            { id: 'o', say: 'Ordering is one tap.', at: 'order' },
            { id: 'n', say: 'The name is bigger.', at: 'name' },
          ],
        },
      ],
    } as unknown as PlanDraft;
    const r = checkDraft(base, draft, { 'index.html': page });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const seg = r.script.segments.find((s) => s.id === 'home')!;
    expect(ids(seg.beats!)).toEqual(['n', 'o']);
    expect(seg.script).toBe('The name is bigger. Ordering is one tap.');
  });
});

describe('turn and listen', () => {
  it('starts on your voice at once and ends after a short settle', () => {
    let s = listen(LISTEN_START, { type: 'hearing', on: true }, 1000);
    expect(s.by).toBe('voice');
    s = listen(s, { type: 'hearing', on: false }, 2000);
    expect(s.by).toBe('voice');
    expect(nextCheck(s, 2000)).toBe(LISTEN.settleMs);
    // A breath between words: still listening.
    s = listen(s, { type: 'hearing', on: true }, 2100);
    s = listen(s, { type: 'hearing', on: false }, 2300);
    expect(listen(s, { type: 'tick' }, 2300 + LISTEN.settleMs - 1).by).toBe('voice');
    expect(listen(s, { type: 'tick' }, 2300 + LISTEN.settleMs).by).toBeNull();
  });

  it('starts on typing, ends when it is sent or after a pause, and voice outranks it', () => {
    let s = listen(LISTEN_START, { type: 'draft', empty: false }, 0);
    expect(s.by).toBe('typing');
    s = listen(s, { type: 'draft', empty: false }, 1000);
    expect(nextCheck(s, 1000)).toBe(LISTEN.typingIdleMs);
    expect(listen(s, { type: 'tick' }, 1000 + LISTEN.typingIdleMs).by).toBeNull();
    expect(listen(s, { type: 'draft', empty: true }, 1200).by).toBeNull();
    // Talking while there's text in the box: voice; when you stop, back to typing if recent.
    s = listen(s, { type: 'hearing', on: true }, 1300);
    expect(s.by).toBe('voice');
    s = listen(s, { type: 'hearing', on: false }, 1500);
    expect(listen(s, { type: 'tick' }, 1500 + LISTEN.settleMs).by).toBe('typing');
  });

  it('is a scene that says who to turn to, with nothing to point at', () => {
    const at = (over: Partial<OrbInput>): OrbInput => ({
      style: 'orb',
      reducedMotion: false,
      stageWidth: 1000,
      stageKind: 'page',
      asking: false,
      presence: 'speaking',
      voice: true,
      youTalking: false,
      beat: { at: 'price', key: 'k1' },
      ...over,
    });
    expect(orbView(at({ youTalking: true, listenBy: 'typing' }))).toMatchObject({
      scene: { doing: 'listen', listen: 'typing' },
    });
    const v = orbView(at({ youTalking: true }));
    expect(v).toMatchObject({ scene: { doing: 'listen', listen: 'voice' } });
    expect(v.show === 'orb' && v.scene.aim).toBeFalsy();
  });

  it('stops where it is and takes a short step towards you, inside the stage', () => {
    const stage = { x: 0, y: 0, w: 1000, h: 600 };
    const q = listenSpot({ x: 500, y: 300 }, { x: 1100, y: 300 }, stage, 60);
    expect(q).toEqual({ x: 526, y: 300 });
    // Close to you: a smaller step.
    expect(listenSpot({ x: 500, y: 300 }, { x: 550, y: 300 }, stage, 60).x).toBe(506);
    // Never off the stage, however far you are.
    expect(listenSpot({ x: 990, y: 300 }, { x: 2000, y: 300 }, stage, 60).x).toBe(964);
    const f = turnFrames({ x: 0, y: 0 }, { x: 20, y: 0 }, 0.12, 0.6);
    expect(f[0]).toMatchObject({ offset: 0, x: 0, size: 0.12 });
    expect(f.at(-1)).toMatchObject({ offset: 1, x: 20, y: 0, size: 0.6, along: 1 });
    // It brakes: squashed early, a little past at the end, then settled.
    expect(f[1]!.along).toBeLessThan(1);
    expect(Math.max(...f.map((x) => x.x))).toBeGreaterThan(20);
  });
});

describe('put it back: the motion', () => {
  it('rewinds round once and back where it was', () => {
    const f = rewindFrames({ x: 100, y: 100 }, 14);
    expect(f[0]).toMatchObject({ x: 100, y: 100 });
    expect(f.at(-1)).toMatchObject({ offset: 1, x: 100, y: 100, along: 1 });
    // Anticlockwise: it goes left first, and up.
    expect(f[2]!.x).toBeLessThan(100);
    expect(Math.min(...f.map((x) => x.y))).toBeLessThan(80);
    const o = rewindOrbit(0, 0, 200, 100, 10, 20);
    const logo = perim(0, 0, 200, 100, 10, logoF(200, 100, 10));
    expect(o[0]![0]).toBeCloseTo(logo[0]);
    expect(o.at(-1)![1]).toBeCloseTo(logo[1]);
    // Backwards round the loop: from the top-right corner, left along the top.
    expect(o[3]![0]).toBeLessThan(logo[0]);
  });
});

/** A project with a change to put back. */
async function changed(name: string) {
  const store = await createProject(name, tmp());
  store.write('site/index.html', '<h1>Crumb</h1>\n<p>Sourdough</p>\n');
  store.write('site/style.css', 'h1 { font-size: 40px; }\n');
  await commit(store.dir, 'First site', { 'InLoop-Run': 'run_a' }, ['site']);
  store.write('site/index.html', '<h1>Crumb and Co</h1>\n<p>Sourdough</p>\n');
  store.write('site/style.css', 'h1 { font-size: 80px; }\n');
  store.write('site/menu.html', '<h1>Menu</h1>\n');
  const sha = (await commit(store.dir, 'Bigger name', { 'InLoop-Run': 'run_b' }, ['site']))!;
  return { store, sha };
}

describe('put it back: the work', () => {
  it('undoes a change as a new version, never rewriting history, and can bring it back', async () => {
    const { store, sha } = await changed('pb1');
    const site = (f: string) => {
      try {
        return readFileSync(join(store.dir, 'site', f), 'utf8');
      } catch {
        return null;
      }
    };
    const r = await putBack(
      store.dir,
      { before: `${sha}^`, after: sha, label: 'Bigger name' },
      { 'InLoop-Run': 'run_m' },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(site('index.html')).toBe('<h1>Crumb</h1>\n<p>Sourdough</p>\n');
    expect(site('style.css')).toBe('h1 { font-size: 40px; }\n');
    expect(site('menu.html')).toBeNull();
    expect(r.files.sort()).toEqual(['site/index.html', 'site/menu.html', 'site/style.css']);
    expect(await head(store.dir)).toBe(r.sha);
    expect(await trailersOf(store.dir, r.sha)).toMatchObject({
      'InLoop-Run': 'run_m',
      'InLoop-Put-Back': sha,
    });
    // The change is still in history, and putting it back can be undone.
    expect(r.undo).toMatchObject({ before: `${r.sha}^`, after: r.sha, bringBack: true });
    const again = await putBack(store.dir, r.undo);
    expect(again.ok).toBe(true);
    expect(site('index.html')).toBe('<h1>Crumb and Co</h1>\n<p>Sourdough</p>\n');
    expect(site('menu.html')).toBe('<h1>Menu</h1>\n');
    if (again.ok) expect(again.undo.bringBack).toBeUndefined();
    // Putting the same change back twice says so, rather than "built on since".
    await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'Bigger name' });
    expect(
      await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'Bigger name' }),
    ).toMatchObject({ ok: false, why: 'nothing', message: '"Bigger name" is already put back.' });
  });

  it("waits its turn behind the builder, and won't run while another process builds", async () => {
    const { store, sha } = await changed('pb5');
    const lock = join(store.dir, '.inloop', 'builder.lock');
    mkdirSync(join(store.dir, '.inloop'), { recursive: true });
    // Another live process holds the project (the parent of this test runner stands in).
    writeFileSync(lock, String(process.ppid));
    const busy = await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'Bigger name' });
    expect(busy).toMatchObject({ ok: false, why: 'busy' });
    expect(readFileSync(join(store.dir, 'site/style.css'), 'utf8')).toBe(
      'h1 { font-size: 80px; }\n',
    );
    rmSync(lock);
    expect((await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'x' })).ok).toBe(true);
  });

  it('keeps later work elsewhere in the same file', async () => {
    const { store, sha } = await changed('pb2');
    store.write(
      'site/index.html',
      '<h1>Crumb and Co</h1>\n<p>Sourdough</p>\n<footer>Hi</footer>\n',
    );
    await commit(store.dir, 'Footer', { 'InLoop-Run': 'run_c' }, ['site']);
    const r = await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'Bigger name' });
    expect(r.ok).toBe(true);
    expect(readFileSync(join(store.dir, 'site/index.html'), 'utf8')).toBe(
      '<h1>Crumb</h1>\n<p>Sourdough</p>\n<footer>Hi</footer>\n',
    );
  });

  it('refuses, touching nothing, when it was built on since, while the work is changing, or for nonsense', async () => {
    const { store, sha } = await changed('pb3');
    const at = await head(store.dir);
    store.write('site/style.css', 'h1 { font-size: 96px; }\n');
    await commit(store.dir, 'Even bigger', { 'InLoop-Run': 'run_c' }, ['site']);
    const built = await putBack(store.dir, { before: `${sha}^`, after: sha, label: 'Bigger name' });
    expect(built).toMatchObject({ ok: false, why: 'changed' });
    expect(readFileSync(join(store.dir, 'site/style.css'), 'utf8')).toBe(
      'h1 { font-size: 96px; }\n',
    );

    store.write('site/index.html', '<h1>half-written</h1>');
    expect(
      await putBack(store.dir, { before: 'HEAD^', after: 'HEAD', label: 'Even bigger' }),
    ).toMatchObject({ ok: false, why: 'busy' });
    store.write('site/index.html', '<h1>Crumb and Co</h1>\n<p>Sourdough</p>\n');

    expect(
      await putBack(store.dir, { before: '--output=/tmp/x', after: 'HEAD', label: 'x' }),
    ).toMatchObject({ ok: false, why: 'unknown' });
    expect(await head(store.dir)).not.toBe(at);
    expect(cleanLabel('  a\n b  ')).toBe('a b');
  });

  it("says when a change didn't touch the work", async () => {
    const { store } = await changed('pb4');
    store.write('notes.md', 'a note');
    await commit(store.dir, 'Notes', { 'InLoop-Run': 'run_d' });
    expect(
      await putBack(store.dir, { before: 'HEAD^', after: 'HEAD', label: 'Notes' }),
    ).toMatchObject({ ok: false, why: 'nothing' });
  });
});

describe('put it back: the plan', () => {
  it('reopens the task the change finished, tells the host, and closes it again on bring back', async () => {
    const store = await createProject('pbt', tmp());
    store.write(
      'plan.md',
      [
        '# Plan: Crumb',
        '',
        '## Goal',
        'A site.',
        '',
        '## Phase 1: First draft',
        '- [x] task_name1: Bigger name',
        '- [x] task_other: Footer',
        '- [ ] task_next1: Menu',
        '',
      ].join('\n'),
    );
    store.write('site/index.html', '<h1>Crumb</h1>\n');
    await commit(store.dir, 'First', { 'InLoop-Run': 'run_a', 'InLoop-Task': 'task_other' }, [
      'site',
    ]);
    store.write('site/index.html', '<h1>Crumb and Co</h1>\n');
    const sha = (await commit(
      store.dir,
      'Bigger name',
      { 'InLoop-Run': 'run_b', 'InLoop-Task': 'task_name1' },
      ['site'],
    ))!;
    const change = { before: `${sha}^`, after: sha, label: 'Bigger name' };
    const r = await putBack(store.dir, change);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const after = await followPlan(store, change, change.before);
    expect(after.tasks).toEqual(['task_name1']);
    expect(after.note).toBe(
      'The plan has "Bigger name" (task_name1) open again, waiting on the person: ask how they\'d like it before it\'s built again.',
    );
    const status = (id: string) => store.readPlan().phases[0]!.tasks.find((t) => t.id === id)!;
    expect(status('task_name1')).toMatchObject({
      status: 'blocked',
      attrs: { note: PUT_BACK_NOTE },
    });
    // Nothing else moves.
    expect(status('task_other').status).toBe('done');
    expect(status('task_next1').status).toBe('todo');
    // Bringing it back carries the task on the change, and marks it done again.
    const undo = { ...r.undo, tasks: after.tasks };
    const again = await putBack(store.dir, undo);
    expect(again.ok).toBe(true);
    const back = await followPlan(store, undo, undo.before);
    expect(back.note).toBe('The plan has "Bigger name" (task_name1) done again.');
    expect(status('task_name1').status).toBe('done');
    expect(status('task_name1').attrs.note).toBeUndefined();
    // A task blocked for another reason stays blocked.
    store.setTaskStatus('task_name1', 'blocked', 'waiting on q_1');
    expect((await followPlan(store, undo, undo.before)).changed).toEqual([]);
    expect(status('task_name1').status).toBe('blocked');
  });

  it('tells the host in the click’s own turn', () => {
    expect(
      turnNote({
        putBack: {
          label: 'Bigger name',
          sha: 'abc1234',
          note: 'The plan has "X" (task_x) open again.',
        },
      }),
    ).toMatch(/undid "Bigger name".*The plan has "X" \(task_x\) open again\./s);
  });
});

describe('put it back: the meeting', () => {
  const preview = { start: async () => '', url: (p = 'index.html') => `http://x/${p}` };

  it('offers the before/after on stage, does it on a click, and tells the host', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      preview as unknown as LivePreview,
      undefined,
      async () => ({}),
    );
    const done: unknown[] = [];
    ch.onPutBack(async (change, via) => {
      done.push([change.label, via]);
      const r = {
        ok: true as const,
        sha: 'abc1234def',
        files: ['site/index.html'],
        undo: { before: 'abc1234def^', after: 'abc1234def', label: change.label, bringBack: true },
      };
      ch.putBackDone(change, r, 'index.html');
      return r;
    });
    expect(await ch.putBack({ before: 'a^', after: 'a' })).toMatchObject({ ok: false });
    await ch.show({
      kind: 'before_after',
      before: 'e4f5a6b^',
      after: 'e4f5a6b',
      caption: 'Bigger name',
    });
    expect(ch.putBackOffer).toMatchObject({
      before: 'e4f5a6b^',
      after: 'e4f5a6b',
      label: 'Bigger name',
    });
    expect(events).toContainEqual({
      type: 'put-back-offer',
      change: { before: 'e4f5a6b^', after: 'e4f5a6b', page: 'index.html', label: 'Bigger name' },
    });
    // Only what's offered: a stale chip can't put back something else.
    expect(await ch.putBack({ before: 'HEAD^', after: 'HEAD' })).toMatchObject({ ok: false });
    expect(done).toEqual([]);

    const r = await ch.putBack({ before: 'e4f5a6b^', after: 'e4f5a6b' });
    expect(r.ok).toBe(true);
    expect(done).toEqual([['Bigger name', 'click']]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'put-back', label: 'Bigger name', sha: 'abc1234def' }),
    );
    // The page as it was goes up, and the chip now brings it back.
    await new Promise((res) => setTimeout(res, 0));
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'stage', item: { kind: 'site', page: 'index.html' } }),
    );
    expect(ch.putBackOffer).toMatchObject({ bringBack: true });
    // The host hears it with a turn of its own.
    const turn = await ch.nextTurn();
    expect(turn).toMatchObject({
      text: '(clicked Put it back: Bigger name)',
      putBack: { label: 'Bigger name', sha: 'abc1234def' },
    });
    expect(turnNote(turn!)).toMatch(/undid "Bigger name".*abc1234/);
  });

  it('offers a change shown on its live page, as it does a before/after (ADR-044)', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview as unknown as LivePreview, undefined);
    await ch.show(
      { kind: 'site', page: 'index.html', caption: 'Hours up top', change: 'e4f5a6b' },
      'change-hours',
    );
    expect(ch.putBackOffer).toEqual({
      before: 'e4f5a6b^',
      after: 'e4f5a6b',
      page: 'index.html',
      label: 'Hours up top',
    });
    expect(events).toContainEqual({ type: 'put-back-offer', change: ch.putBackOffer });
    // A plain page after it isn't that change any more.
    await ch.show({ kind: 'site', page: 'menu.html' });
    expect(ch.putBackOffer).toBeNull();
    // A sha that isn't one offers nothing.
    await ch.show({ kind: 'site', page: 'index.html', change: 'HEAD' });
    expect(ch.putBackOffer).toBeNull();
  });

  it('skips a question that was open, so the host hears the put-back', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      preview as unknown as LivePreview,
      undefined,
      async () => ({}),
    );
    ch.onPutBack(async (change) => {
      const r = {
        ok: true as const,
        sha: 'abc1234',
        files: [],
        undo: { before: 'abc1234^', after: 'abc1234', label: change.label, bringBack: true },
      };
      ch.putBackDone(change, r, 'index.html');
      return r;
    });
    await ch.show({ kind: 'before_after', before: 'b^', after: 'b', caption: 'Green button' });
    const asked = ch.choose('Keep it?', [
      { id: 'A', label: 'Yes' },
      { id: 'B', label: 'No' },
    ]);
    await ch.putBack({ before: 'b^', after: 'b' });
    expect(await asked).toMatchObject({ ok: false });
    expect(events).toContainEqual(expect.objectContaining({ type: 'answered', text: '' }));
  });

  it('offers a live edit until something else is on stage', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview as unknown as LivePreview, undefined);
    ch.offerPutBack({ before: 'a1^', after: 'a1', page: 'index.html', label: 'Make it green' });
    // The page itself keeps it…
    await ch.show({ kind: 'site', page: 'index.html' });
    expect(ch.putBackOffer?.label).toBe('Make it green');
    // …something else on stage doesn't.
    await ch.show({ kind: 'agenda', items: ['Next'] });
    expect(ch.putBackOffer).toBeNull();
    expect(events.at(-1)).toEqual({ type: 'put-back-offer', change: null });
  });
});
