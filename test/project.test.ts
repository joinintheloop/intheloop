import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execaSync } from 'execa';
import { describe, expect, it } from 'vitest';
import { commitsSince, gitEnv, trailersOf } from '../src/core/project/git.js';
import { formatItem, parseItem } from '../src/core/project/items.js';
import { formatPlan, nextTask, parsePlan } from '../src/core/project/plan.js';
import { createProject } from '../src/core/project/scaffold.js';
import { RevisionConflict } from '../src/core/project/store.js';
import { tmp } from './helpers.js';

describe('item lines', () => {
  it('round-trips status, id, text and attrs', () => {
    const line =
      '- [~] task_k3m9xq: Shorten the hero headline {fb=fb_abc123,fb_def456 note="too long, \\"really\\""}';
    const item = parseItem(line)!;
    expect(item).toEqual({
      id: 'task_k3m9xq',
      status: 'doing',
      text: 'Shorten the hero headline',
      attrs: { fb: 'fb_abc123,fb_def456', note: 'too long, "really"' },
    });
    expect(formatItem(item)).toBe(line);
  });
  it('ignores lines that are not items', () => {
    expect(parseItem('Some notes')).toBeUndefined();
    expect(parseItem('- plain bullet')).toBeUndefined();
  });
  it('strips braces from text so attrs stay parseable', () => {
    const line = formatItem({
      id: 'fb_aaaaaa',
      status: 'todo',
      text: 'use {curly} words',
      attrs: { line: 'L3' },
    });
    expect(parseItem(line)?.attrs).toEqual({ line: 'L3' });
  });
});

describe('plan.md', () => {
  const md = `# Plan: Bakery\n\n## Goal\nA site for a bakery.\n\n## Phase 1: Draft\nKeep it simple.\n- [x] task_aaaaaa: Hero\n- [ ] task_bbbbbb: Menu {fb=fb_cccccc}\n\n## Phase 2: Polish\n- [ ] task_dddddd: Photos\n`;
  it('parses phases, notes and tasks and picks the next task in order', () => {
    const plan = parsePlan(md);
    expect(plan.title).toBe('Bakery');
    expect(plan.goal).toBe('A site for a bakery.');
    expect(plan.phases.map((p) => p.title)).toEqual(['Draft', 'Polish']);
    expect(plan.phases[0]?.notes).toEqual(['Keep it simple.']);
    expect(nextTask(plan)?.id).toBe('task_bbbbbb');
  });
  it('round-trips', () => {
    expect(formatPlan(parsePlan(md))).toBe(md);
  });
});

describe('project store', async () => {
  it('scaffolds a git repo with managed files and no settings hooks', async () => {
    const store = await createProject('bakery', tmp());
    for (const f of [
      'plan.md',
      'feedback.md',
      'sessions.json',
      'CLAUDE.md',
      'site/index.html',
      '.gitignore',
    ]) {
      expect(existsSync(store.path(f)), f).toBe(true);
    }
    // A project .claude/settings.json could register shell hooks that run outside our guards.
    expect(existsSync(store.path('.claude/settings.json'))).toBe(false);
    expect(existsSync(store.path('.claude/skills/site-quality/SKILL.md'))).toBe(true);
    const log = await commitsSince(store.dir);
    expect(log).toHaveLength(1);
  });

  it('updates the plan through typed ops and rejects stale revisions', async () => {
    const store = await createProject('p1', tmp());
    const rev0 = store.planRevision();
    const { added } = store.updatePlan(
      [
        { op: 'set_goal', text: 'Sell more bread' },
        { op: 'add_task', phase: 'First draft', text: 'Hero', feedback_ids: ['fb_aaaaaa'] },
      ],
      'onboarding',
    );
    expect(added).toHaveLength(1);
    store.updatePlan(
      [{ op: 'add_task', phase: 'Phase 1: First draft', text: 'Menu' }],
      'numbered title',
    );
    expect(store.readPlan().phases.map((p) => p.title)).toEqual(['First draft']);
    expect(store.readPlan().phases[0]?.tasks[0]?.attrs.fb).toBe('fb_aaaaaa');
    expect(() => store.updatePlan([{ op: 'set_goal', text: 'x' }], 'stale', rev0)).toThrow(
      RevisionConflict,
    );
    store.setTaskStatus(added[0]!, 'done');
    expect(store.readPlan().phases[0]?.tasks[0]?.status).toBe('done');
  });

  it('tracks feedback, questions, decisions and meetings', async () => {
    const store = await createProject('p2', tmp());
    const fb = store.addFeedback({ text: 'Headline too long', target: '.hero h1', lineId: 'L4' });
    store.setFeedbackStatus(fb.id, 'done', 'task_aaaaaa');
    expect(store.feedback()[0]).toMatchObject({
      id: fb.id,
      status: 'done',
      attrs: { target: '.hero h1', by: 'task_aaaaaa' },
    });
    const q = store.addQuestion('What are the opening hours?', 'run_x');
    store.answerQuestion(q.id, '7am to 3pm');
    expect(store.questions()[0]?.attrs.answer).toBe('7am to 3pm');
    store.addDecision({ question: 'Hero style', choice: 'B: photo', via: 'terminal' });
    expect(store.decisions()).toHaveLength(1);
    store.upsertMeeting({ id: 'mtg_1', mode: 'live', status: 'held', agenda: [] });
    expect(store.lastHeldMeeting()?.id).toBe('mtg_1');
  });

  it('resolves preferences: explicit > learned > default', async () => {
    const store = await createProject('p3', tmp());
    expect(store.preferences()['meeting.lengthMinutes']).toBe(25);
    store.addMemory({
      text: 'Prefers short meetings',
      evidence: 'said so in mtg_1',
      key: 'meeting.lengthMinutes',
      value: '15',
    });
    expect(store.preferences()['meeting.lengthMinutes']).toBe(15);
    writeFileSync(
      store.path('preferences.json'),
      JSON.stringify({ meeting: { lengthMinutes: 40 } }),
    );
    expect(store.preferences()['meeting.lengthMinutes']).toBe(40);
  });
});

describe('app-owned git', () => {
  it('ignores repo hooks and records trailers', async () => {
    const store = await createProject('g1', tmp());
    // A planted hook must never run: we commit with core.hooksPath=/dev/null.
    const marker = join(store.dir, 'hook-ran');
    writeFileSync(join(store.dir, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch ${marker}\n`, {
      mode: 0o755,
    });
    writeFileSync(store.path('site/index.html'), '<h1>hi</h1>');
    const { commit } = await import('../src/core/project/git.js');
    const sha = await commit(store.dir, 'Edit hero', { 'InLoop-Task': 'task_aaaaaa' }, ['site']);
    expect(sha).toBeTruthy();
    expect(existsSync(marker)).toBe(false);
    expect(await trailersOf(store.dir, sha!)).toEqual({ 'InLoop-Task': 'task_aaaaaa' });
    const author = execaSync('git', ['-C', store.dir, 'log', '-1', '--format=%an']).stdout;
    expect(author).toBe('In the Loop');
    expect(readFileSync(store.path('site/index.html'), 'utf8')).toContain('hi');
  });

  it('scrubs GIT_* and CLAUDE* from the env', () => {
    const env = gitEnv({
      PATH: '/bin',
      GIT_DIR: '/evil',
      CLAUDE_CODE_ENTRYPOINT: 'x',
      CLAUDECODE: '1',
    });
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });
});

describe('auth chosen by the Mac app', () => {
  it('INLOOP_AUTH overrides the config file (ADR-002)', async () => {
    const { loadConfig } = await import('../src/core/config.js');
    const prev = process.env.INLOOP_AUTH;
    try {
      process.env.INLOOP_AUTH = 'api-key';
      expect(loadConfig().auth).toEqual({ mode: 'api-key', envVar: 'ANTHROPIC_API_KEY' });
      process.env.INLOOP_AUTH = 'inherit-local-cli';
      expect(loadConfig().auth).toEqual({ mode: 'inherit-local-cli' });
    } finally {
      if (prev === undefined) delete process.env.INLOOP_AUTH;
      else process.env.INLOOP_AUTH = prev;
    }
  });
});
