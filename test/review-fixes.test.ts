/** Regression tests for the Codex review of Milestone 1. */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { execaSync } from 'execa';
import { describe, expect, it } from 'vitest';
import { serveSite } from '../src/core/builder/screenshot.js';
import { denyRules } from '../src/core/guards/hooks.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { MessageMapper } from '../src/core/runtime/claude.js';
import { eventsOf, readTrace } from '../src/core/trace/reader.js';
import { testTrace, tmp } from './helpers.js';

describe('screenshot server (review #2)', () => {
  it('serves site files only: no traversal, symlinks out, or dotfiles', async () => {
    const base = tmp();
    const site = join(base, 'site');
    mkdirSync(site);
    writeFileSync(join(site, 'index.html'), '<h1>ok</h1>');
    writeFileSync(join(site, '.env'), 'SECRET');
    writeFileSync(join(base, 'secret.txt'), 'SECRET');
    symlinkSync(base, join(site, 'up'));
    const { origin, server } = await serveSite(site);
    try {
      const get = async (p: string) => (await fetch(`${origin}${p}`)).status;
      expect(await get('/index.html')).toBe(200);
      expect(await get('/')).toBe(200);
      expect(await get('/../secret.txt')).toBe(404);
      expect(await get('/%2e%2e/secret.txt')).toBe(404);
      expect(await get('/up/secret.txt')).toBe(404);
      expect(await get('/.env')).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe('screenshot server Host check (#273)', () => {
  it('answers only to names for this Mac, so a rebound domain can’t read the preview', async () => {
    const site = join(tmp(), 'site');
    mkdirSync(site);
    writeFileSync(join(site, 'index.html'), '<h1>ok</h1>');
    const { origin, server } = await serveSite(site);
    const port = Number(new URL(origin).port);
    const get = (host: string) =>
      new Promise<number>((done, fail) => {
        request({ host: '127.0.0.1', port, path: '/', headers: { host } }, (r) => {
          r.resume();
          done(r.statusCode ?? 0);
        })
          .on('error', fail)
          .end();
      });
    try {
      expect(await get(`127.0.0.1:${port}`)).toBe(200);
      expect(await get(`localhost:${port}`)).toBe(200);
      expect(await get(`LOCALHOST:${port}`)).toBe(200);
      expect(await get(`evil.example:${port}`)).toBe(421);
      expect(await get('127.0.0.1.evil.example')).toBe(421);
    } finally {
      server.close();
    }
  });
});

describe('deny rules (review #1)', () => {
  it('cover nested secrets and git internals, which Grep and Glob can reach', () => {
    const rules = denyRules('/p');
    expect(rules).toContain('Read(//p/**/.env*)');
    expect(rules).toContain('Read(//p/.git/**)');
  });
});

describe('commit (review #4)', () => {
  it('commits only the given paths, even with other files already staged', async () => {
    const store = await createProject('c1', tmp());
    writeFileSync(store.path('notes.txt'), 'private');
    execaSync('git', ['-C', store.dir, 'add', 'notes.txt']);
    writeFileSync(store.path('site/index.html'), '<h1>new</h1>');
    const sha = await commit(store.dir, 'Edit site', {}, ['site']);
    const files = execaSync('git', [
      '-C',
      store.dir,
      'show',
      '--name-only',
      '--format=',
      sha!,
    ]).stdout;
    expect(files.trim()).toBe('site/index.html');
  });
});

describe('plan goal with headings (review #11)', () => {
  it('keeps markdown headings in the goal from creating phases', async () => {
    const store = await createProject('g2', tmp());
    store.updatePlan(
      [
        { op: 'set_goal', text: 'Intro\n## Audience\nLocals' },
        { op: 'add_task', phase: 'Draft', text: 'Hero' },
      ],
      'x',
    );
    const plan = store.readPlan();
    expect(plan.phases.map((p) => p.title)).toEqual(['Draft']);
    expect(plan.goal).toContain('Audience');
  });
});

describe('reason state (review #12)', () => {
  it('does not carry a reason from one turn into the next', () => {
    const t = testTrace();
    const m = new MessageMapper(t);
    const assistant = (content: unknown[]) =>
      ({
        type: 'assistant',
        message: { content },
        parent_tool_use_id: null,
      }) as unknown as SDKMessage;
    m.map(assistant([{ type: 'text', text: 'Reason: finishing up' }]));
    m.map({
      type: 'result',
      subtype: 'success',
      num_turns: 1,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
      permission_denials: [],
    } as unknown as SDKMessage);
    m.map({
      type: 'user',
      message: { role: 'user', content: 'next turn' },
      parent_tool_use_id: null,
    } as unknown as SDKMessage);
    m.map(assistant([{ type: 'tool_use', id: 'w1', name: 'Write', input: {} }]));
    expect(eventsOf(readTrace(t.path), 'tool.call')[0]?.reason_source).toBe('missing');
  });
});
