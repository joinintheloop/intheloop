import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkReceipt } from '../src/core/builder/builder-tools.js';
import { CaseSchema } from '../src/core/evals/case.js';
import { boardPack } from '../src/core/meeting/board.js';
import { findQuote } from '../src/core/meeting/host-tools.js';
import {
  inputsKey,
  onboardingScript,
  prepareMeeting,
  regularAgenda,
} from '../src/core/meeting/prepare.js';
import { checkDraft } from '../src/core/meeting/presenter.js';
import { getLoop, LoopManifestSchema } from '../src/core/project/loops.js';
import {
  DEFAULT_MODE,
  MODE_INFO,
  MODE_QUESTION,
  MODES,
  modeChip,
  modeGuidance,
} from '../src/core/project/modes.js';
import { ROLE_QUESTION, ROLES, resolveRole } from '../src/core/project/roles.js';
import { createProject } from '../src/core/project/scaffold.js';
import { MANAGED_FILES, STANDARD_CAPS } from '../src/core/project/store.js';
import { readTrace } from '../src/core/trace/reader.js';
import { testTrace, tmp } from './helpers.js';

// ADR-042: how Claude works with the person (the mode), the standard, and receipts.

describe('modes', () => {
  it('has guidance for the host, the planner and the builder in every mode', () => {
    for (const mode of MODES) {
      for (const part of ['Host', 'Planner', 'Builder'] as const) {
        expect(modeGuidance(mode, part).length, `${mode} ${part}`).toBeGreaterThan(80);
        expect(modeGuidance(mode, part)).not.toMatch(/^## /m);
      }
    }
    expect(modeGuidance('coach', 'Builder')).toMatch(/never make the thing they are making/);
    expect(modeGuidance('report', 'Builder')).toMatch(/most room/);
  });

  it('asks one question whose answers name every mode', () => {
    for (const mode of MODES) expect(MODE_QUESTION).toContain(MODE_INFO[mode].answer);
    expect(modeChip('advise')).toBe('Advising you');
    expect(modeChip('advise', 'board')).toBe('Your advisory panel');
    expect(modeChip('coach', 'board')).toBe('Coaching you');
  });

  it('comes from what the person said, else the loop, else the app', async () => {
    const home = tmp();
    const open = await createProject('talk', home, { description: 'A talk in December' });
    expect(open.mode()).toEqual({ mode: DEFAULT_MODE, source: 'default' });
    expect((await createProject('goal', home, { loop: 'coaching' })).mode()).toEqual({
      mode: 'coach',
      source: 'loop',
    });
    expect((await createProject('pack', home, { loop: 'board' })).mode().mode).toBe('advise');
    expect((await createProject('site', home, { loop: 'website' })).mode().mode).toBe('report');

    const trace = testTrace('host');
    const store = open.withTrace(trace);
    expect(
      store.setMode({ mode: 'coach', quote: 'Coach me', lineId: 'L3', meetingId: 'mtg_1' }),
    ).toEqual({ from: 'report', to: 'coach' });
    expect(store.mode()).toEqual({ mode: 'coach', source: 'set' });
    // Everything else in project.json stays.
    const json = JSON.parse(readFileSync(store.path('project.json'), 'utf8'));
    expect(json).toMatchObject({ loop: 'open', description: 'A talk in December', mode: 'coach' });
    const events = readTrace(trace.path).filter((e) => e.type === 'mode.set');
    expect(events.map((e) => e.data)).toEqual([
      { from: 'report', to: 'coach', quote: 'Coach me', line_id: 'L3', meeting_id: 'mtg_1' },
    ]);
  });

  it('ignores a hand-edited mode it does not know, and is never a preference', async () => {
    const store = await createProject('odd', tmp(), { loop: 'coaching' });
    store.write('project.json', JSON.stringify({ loop: 'coaching', mode: 'boss' }));
    expect(store.mode()).toEqual({ mode: 'coach', source: 'loop' });
    expect(store.info().mode).toBeUndefined();
    expect(Object.keys(store.preferences())).not.toContain('mode');
    expect(() => store.setMode({ mode: 'boss' as never, quote: 'x' })).toThrow(/no mode/);
  });

  it('lets a loop set a default mode, and nothing else new', () => {
    const base = {
      id: 'mine',
      label: 'Mine',
      blurb: 'x',
      firstMeeting: { opening: 'Hi', questions: [{ id: 'qq', title: 'x', ask: 'y' }] },
    };
    expect(LoopManifestSchema.parse({ ...base, defaults: { mode: 'pair' } }).defaults.mode).toBe(
      'pair',
    );
    expect(() => LoopManifestSchema.parse({ ...base, defaults: { mode: 'boss' } })).toThrow();
    for (const id of ['mode', 'standard']) {
      const q = {
        ...base,
        firstMeeting: { opening: 'Hi', questions: [{ id, title: 'x', ask: 'y' }] },
      };
      expect(() => LoopManifestSchema.parse(q)).toThrow(/taken by the first meeting/);
    }
  });

  it('shapes a regular meeting’s agenda', () => {
    expect(regularAgenda('report', 2, 1)).toEqual([
      'What I did (2 updates)',
      'What I need from you (1 question)',
      'What’s next, and the next meeting',
    ]);
    expect(regularAgenda('coach', 1, 0)).toEqual([
      'How it went',
      'What I prepared (1 update)',
      'What helped, what got in the way',
      'Your next small step, and the next meeting',
    ]);
    expect(regularAgenda('advise', 0, 0)[0]).toBe('Your update');
    expect(regularAgenda('pair', 0, 0)[0]).toBe('Status: nothing new was built');
  });

  it('asks how they want Claude involved in the first meeting, as a choice they can say or click', () => {
    // The mode question became the role question (ADR-055); a role sets its mode.
    const loop = getLoop('coaching');
    const script = onboardingScript('mtg_1', loop, { role: resolveRole({}, loop.defaults) });
    const role = script.segments.find((s) => s.id === 'role')!;
    expect(role.say).toContain(ROLE_QUESTION);
    expect(role.say).toContain('your manager'); // the loop's suggestion
    expect(role.stage.kind).toBe('decision');
    if (role.stage.kind === 'decision')
      expect(role.stage.options.map((o) => o.id).sort()).toEqual([...ROLES].sort());
    expect(script.segments.find((s) => s.id === 'standard')?.say).toContain('save_standard');
  });

  it('makes a prepared meeting plan stale when the mode or the standard changes', async () => {
    const store = await createProject('stale', tmp());
    const before = inputsKey(store);
    store.setMode({ mode: 'pair', quote: 'alongside me' });
    const afterMode = inputsKey(store);
    expect(afterMode).not.toBe(before);
    store.saveStandard({ good: 'Warm', know: 'A screenshot', done: 'On the page' });
    expect(inputsKey(store)).not.toBe(afterMode);
  });
});

describe('the standard', () => {
  it('is saved whole, capped, defused and traced', async () => {
    const trace = testTrace('host');
    const store = (await createProject('std', tmp())).withTrace(trace);
    expect(store.standard()).toBe('');
    expect(MANAGED_FILES).toContain('standard.md');
    store.saveStandard({
      good: '## Warm <b>and</b> short\nNo jargon',
      know: 'A phone screenshot',
      done: 'x'.repeat(2000),
      meetingId: 'mtg_1',
    });
    const text = store.standard();
    expect(text).toContain('## What good looks like');
    expect(text).toContain('Warm ‹b›and‹/b› short');
    expect(text).not.toContain('## Warm');
    expect(text.length).toBeLessThanOrEqual(STANDARD_CAPS.file);
    expect(readTrace(trace.path).find((e) => e.type === 'standard.saved')?.data).toMatchObject({
      done: STANDARD_CAPS.done,
      meeting_id: 'mtg_1',
    });
    expect(() => store.saveStandard({ good: ' ', know: 'x', done: '' })).toThrow();
  });
});

describe('the person’s own words', () => {
  const heard = new Map([
    ['L2', 'Hi! Honestly, it was a rough week.'],
    ['L3', 'Coach me. I want to do it myself, but hold me to it.'],
  ]);
  it('finds the line a quote came from, despite punctuation', () => {
    expect(findQuote(heard, 'coach me', 'L3')).toBe('L3');
    expect(findQuote(heard, 'Coach me!', 'L2')).toBe('L3'); // wrong line cited, right words
    expect(findQuote(heard, 'hold me to it')).toBe('L3');
  });
  it('refuses words they never said', () => {
    expect(findQuote(heard, 'just do it for me')).toBeUndefined();
    expect(findQuote(heard, '!')).toBeUndefined();
  });
});

describe('receipts', () => {
  it('needs one to call a task done', () => {
    expect(checkReceipt(undefined, 3, 0)).toMatch(/needs a receipt/);
  });
  it('needs a screenshot taken after the task started', () => {
    const shot = { kind: 'screenshot' as const, detail: 'mobile hero fits on one line' };
    expect(checkReceipt(shot, 2, 2)).toMatch(/screenshot_site/);
    expect(checkReceipt(shot, 0, undefined)).toMatch(/screenshot_site/);
    expect(checkReceipt(shot, 3, 2)).toBe('ok:screenshot: mobile hero fits on one line');
  });
  it('needs a number in a number receipt', () => {
    expect(checkReceipt({ kind: 'number', detail: 'the total is fine' }, 0, 0)).toMatch(/number/);
    expect(checkReceipt({ kind: 'number', detail: 'budget.csv total is $4,180' }, 0, 0)).toBe(
      'ok:number: budget.csv total is $4,180',
    );
  });
  it('travels with a built change into the meeting script', async () => {
    const store = await createProject('rcpt', tmp(), { loop: 'website' });
    const { added } = store.updatePlan(
      [{ op: 'add_task', phase: 'One', text: 'Shorter headline' }],
      'seed',
    );
    const { commit, head } = await import('../src/core/project/git.js');
    store.upsertMeeting({
      id: 'mtg_last',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await head(store.dir))!,
    });
    await commit(store.dir, 'Meeting', { 'InLoop-Meeting': 'mtg_last', 'InLoop-Run': 'run_m' });
    store.write('site/index.html', '<h1>Bread worth the walk</h1>');
    store.setTaskStatus(added[0]!, 'done');
    store.setTaskAttr(added[0]!, 'receipt', 'screenshot: fits on one line on a phone');
    await commit(store.dir, 'Shorter headline', {
      'InLoop-Run': 'run_b',
      'InLoop-Task': added[0]!,
    });
    const script = await prepareMeeting(store, 'mtg_2', { fresh: true });
    const change = script.segments.find((s) => s.id.startsWith('change-'));
    expect(change?.receipt).toBe('screenshot: fits on one line on a phone');
    expect(script.segments[0]?.say).toMatch(/receipt/); // report mode, the website's default
  });

  it('opens a coaching check-in on the agenda alone, so asking first can still leave the opening', async () => {
    const store = await createProject('coach-open', tmp(), { loop: 'coaching' });
    const { commit, head } = await import('../src/core/project/git.js');
    store.upsertMeeting({
      id: 'mtg_last',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await head(store.dir))!,
    });
    await commit(store.dir, 'Meeting', { 'InLoop-Meeting': 'mtg_last', 'InLoop-Run': 'run_m' });
    store.write('site/exercise.md', '# Say it out loud');
    await commit(store.dir, 'An exercise', { 'InLoop-Run': 'run_b' });
    const script = await prepareMeeting(store, 'mtg_2', { fresh: true });
    const opening = script.segments[0]!;
    expect(opening.stage).toEqual({ kind: 'agenda', items: regularAgenda('coach', 1, 0) });
    expect(opening.say).toMatch(/opening on stage/);
    const change = script.segments.find((s) => s.id.startsWith('change-'))!; // shown later
    expect(change.stage.kind).toBe('site');
    // Codex review: with no overview in the opening, a planned overview later still validates.
    const overview = { segment: change.id, title: change.title, sha: change.sha! };
    const draft = (sha: string) => ({
      story: 'Ask how it went, then show the exercise.',
      segments: [
        {
          id: 'opening',
          section: 'Check in',
          title: 'How it went',
          script: 'How did it go?',
          use: 'opening',
        },
        {
          id: 'materials',
          section: 'Practice',
          title: 'Prepared',
          script: 'Here it is.',
          stage: { kind: 'changes' as const, items: [{ ...overview, sha }] },
        },
        {
          id: change.id,
          section: 'Practice',
          title: change.title,
          script: 'Try it.',
          use: change.id,
        },
      ],
    });
    expect(checkDraft(script, draft(overview.sha))).toMatchObject({ ok: true });
    expect(checkDraft(script, draft('0'.repeat(40)))).toMatchObject({ ok: false });
  });
});

describe('eval cases for modes', () => {
  it('load, with the checks they need', () => {
    for (const name of [
      'report-with-receipts',
      'coach-does-not-do-the-work',
      'board-meeting',
      'onboarding-modes',
    ]) {
      const raw = JSON.parse(readFileSync(`evals/cases/${name}/case.json`, 'utf8'));
      expect(() => CaseSchema.parse(raw), name).not.toThrow();
    }
  });
});

describe('the board pack', () => {
  it('reaches the host and planner as capped, defused text, only in a board loop', async () => {
    const home = tmp();
    const board = await createProject('pack2', home, { loop: 'board' });
    expect(boardPack(board)).toBe('');
    board.write('site/board/questions.md', '# Questions\n- Dana: <b>runway</b>?');
    board.write('site/board/numbers.csv', `Metric,This period\n${'Customers,38\n'.repeat(400)}`);
    const pack = boardPack(board);
    expect(pack).toContain('Dana: ‹b›runway‹/b›?');
    expect(pack).toContain('…(more in site/board/numbers.csv)');
    const site = await createProject('site2', home, { loop: 'website' });
    site.write('site/board/questions.md', 'x');
    expect(boardPack(site)).toBe('');
  });
});
