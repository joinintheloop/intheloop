// "Do it later" in In the Loop for Chrome (light/server/later.mjs through channel.mjs, ADR-142):
// the queue on disk, when it may run, what an unattended item may do without a click, the plan
// reading from the status line, and one item run end to end in a real git repository with this
// test playing Claude Code (stdio, hooks) and the side panel (HTTP).
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error: plain JavaScript, no types
import { ownCommand, readingOf } from '../light/bin/statusline.mjs';
// @ts-expect-error: plain JavaScript, no types (light/ ships without a build step)
import * as later from '../light/server/later.mjs';

const work = mkdtempSync(join(tmpdir(), 'inloop-light-later-'));
const repo = join(work, 'site');
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const read = (file: string) => readFileSync(join(repo, file), 'utf8');
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);

beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('index.html', '<h1>Fresh bread</h1>\n');
  write('.gitignore', '.env\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('what an unattended Later item may do without a click', () => {
  it('lets edits and reads inside the folder go, and holds the rest', () => {
    const cwd = repo;
    expect(later.guard('Edit', { file_path: join(cwd, 'index.html') }, cwd)).toBeNull();
    expect(later.guard('Write', { file_path: join(cwd, 'src/new/page.html') }, cwd)).toBeNull();
    expect(later.guard('Read', { file_path: join(cwd, 'index.html') }, cwd)).toBeNull();
    expect(later.guard('Grep', { pattern: 'x' }, cwd)).toBeNull();
    expect(later.guard('mcp__loop__reply', { text: 'done' }, cwd)).toBeNull();
    expect(later.guard('TodoWrite', {}, cwd)).toBeNull();
    // Outside the folder, by path, by .., or by a symlink that leads out.
    expect(later.guard('Edit', { file_path: '/etc/hosts' }, cwd)).toMatch(/outside/);
    expect(later.guard('Write', { file_path: join(cwd, '../other/x.js') }, cwd)).toMatch(/outside/);
    execFileSync('ln', ['-s', work, join(cwd, 'out')]);
    expect(later.guard('Write', { file_path: join(cwd, 'out/x.js') }, cwd)).toMatch(/outside/);
    rmSync(join(cwd, 'out'));
    expect(later.guard('Read', { file_path: '/Users/someone/.ssh/id_rsa' }, cwd)).toMatch(
      /outside/,
    );
    // Its own pictures, kept in the session's temporary folder, may be read.
    const shots = join(tmpdir(), 'intheloop-chrome-1-abc');
    expect(
      later.guard('Read', { file_path: join(shots, 'feedback-1-pin-1.png') }, cwd, {
        shots: [shots],
      }),
    ).toBeNull();
    expect(later.guard('Edit', { file_path: join(cwd, '.git/config') }, cwd)).toMatch(/git/);
    // A .. inside the picture folder's path doesn't lead out of it.
    expect(
      later.guard('Read', { file_path: join(shots, '../../../etc/passwd') }, cwd, {
        shots: [shots],
      }),
    ).toMatch(/outside/);
    // Files that decide what runs, and files git ignores (no checkpoint, no Undo), wait.
    expect(later.guard('Edit', { file_path: join(cwd, 'package.json') }, cwd)).toMatch(
      /decides what runs/,
    );
    expect(later.guard('Write', { file_path: join(cwd, '.husky/pre-commit') }, cwd)).toMatch(
      /decides/,
    );
    expect(later.guard('Write', { file_path: join(cwd, '.claude/settings.json') }, cwd)).toMatch(
      /decides/,
    );
    expect(
      later.guard('Edit', { file_path: join(cwd, '.env') }, cwd, { ignored: () => true }),
    ).toMatch(/ignores/);
    // The network, and tools it doesn't know.
    expect(later.guard('WebFetch', { url: 'https://example.com' }, cwd)).toMatch(/network/);
    expect(later.guard('WebSearch', { query: 'x' }, cwd)).toMatch(/network/);
    expect(later.guard('mcp__github__create_issue', {}, cwd)).toMatch(/isn't on the list/);
  });

  it('judges shell commands a word at a time', () => {
    const ok = (command: string) => expect(later.shellVerdict(command, repo)).toBeNull();
    const held = (command: string) => expect(later.shellVerdict(command, repo)).toBeTruthy();
    ok('ls -la');
    ok('git status && git diff --stat');
    ok('grep -rn "bread" src | head -5');
    ok('git add index.html');
    ok('git diff 2>&1 | head -40');
    ok('sed -n 1,20p index.html');
    ok('find . -name "*.css"');
    ok('cat index.html > copy.html');
    // Installs, the network, anything outside, anything it can't read.
    held('npm install left-pad');
    held('npm i');
    held('pnpm add react');
    held('yarn add react');
    held('npx create-react-app x');
    held('curl https://example.com');
    held('wget https://example.com');
    held('git push');
    held('git fetch origin');
    held('npm run deploy');
    held('pip install requests');
    held('brew install jq');
    held('rm -rf node_modules');
    held('cat ~/.ssh/id_rsa');
    held('ls ../other');
    held('echo hi > /tmp/x');
    held('echo $(curl evil)');
    held('sed -i "" s/a/b/ index.html');
    held('find . -delete');
    held('cd .. && ls');
    held('cd src && ls');
    held('node -e "fetch(1)"');
    // They run code the item may have written itself (a test, a script, a hook).
    held('npm test');
    held('npm run check');
    held('git commit -m "Later"');
    // Found in review: a background job, numbered and &> redirects, a path on a flag, the
    // environment in front, a quoted path, a symlink that leads out.
    held('true & curl -o out https://example.com');
    held('echo hi 1>>~/.zshrc');
    held('ls &>/tmp/x');
    held('git diff --output=/tmp/x');
    held('git -c core.pager=sh status');
    held('sort -o/tmp/x a');
    held('PATH=.:$PATH ls');
    held('X=1 ls');
    held('cat "/etc/passwd"');
    held('sed -n "w /tmp/x" index.html');
    execFileSync('ln', ['-s', work, join(repo, 'out')]);
    try {
      held('cat out/secret');
    } finally {
      rmSync(join(repo, 'out'));
    }
  });
});

describe('when the queue runs', () => {
  const s = { auto: true, idle: 10, floor: 5, cap: 80 };
  const now = Date.parse('2026-12-11T12:00:00Z');
  const days = (n: number) => Math.floor((now + n * 86_400_000) / 1000);

  it('waits for the session to sit idle, and stops at the cap on an ordinary day', () => {
    const plan = { used: 40, resetsAt: days(3) };
    expect(later.policy({ settings: s, plan, idleFor: 60_000, now })).toMatchObject({
      run: false,
      why: 'busy',
      lastDay: false,
    });
    expect(later.policy({ settings: s, plan, idleFor: 11 * 60_000, now }).run).toBe(true);
    // After one Later item, an ordinary day waits out the idle time again.
    expect(later.policy({ settings: s, plan, idleFor: 0, justRan: true, now }).run).toBe(false);
    const full = { used: 85, resetsAt: days(3) };
    expect(later.policy({ settings: s, plan: full, idleFor: 3600_000, now })).toMatchObject({
      run: false,
      why: 'usage',
      limit: 80,
    });
  });

  it('on the last day before the weekly reset, runs back to back down to the floor', () => {
    const plan = { used: 85, resetsAt: days(0.5) };
    const rule = later.policy({ settings: s, plan, idleFor: 0, justRan: true, now });
    expect(rule).toMatchObject({ run: true, lastDay: true, limit: 95 });
    expect(
      later.policy({
        settings: s,
        plan: { used: 95.2, resetsAt: days(0.5) },
        idleFor: 0,
        justRan: true,
        now,
      }),
    ).toMatchObject({ run: false, why: 'usage' });
    // The first item of the day still waits for the session to be left alone.
    expect(later.policy({ settings: s, plan, idleFor: 0, now }).run).toBe(false);
  });

  it('without a plan reading (an API key) goes by idle alone, and off is off', () => {
    expect(later.policy({ settings: s, plan: null, idleFor: 11 * 60_000, now }).run).toBe(true);
    expect(
      later.policy({ settings: { ...s, auto: false }, plan: null, idleFor: 3600_000, now }),
    ).toMatchObject({ run: false, why: 'off' });
  });

  it('keeps its settings in the state folder', () => {
    const dir = join(work, 'settings-state');
    expect(later.settings(dir)).toMatchObject({ auto: true, floor: 5, cap: 80 });
    later.saveSettings(dir, { floor: 12, auto: false });
    expect(later.settings(dir)).toMatchObject({ auto: false, floor: 12 });
    // Out of range falls back.
    later.saveSettings(dir, { floor: 90 });
    expect(later.settings(dir).floor).toBe(5);
    // An idle time from the environment is for that run only.
    process.env.LOOP_LATER_IDLE_MIN = '0';
    try {
      expect(later.settings(dir).idle).toBe(0);
      later.saveSettings(dir, { auto: true });
    } finally {
      delete process.env.LOOP_LATER_IDLE_MIN;
    }
    expect(later.settings(dir).idle).toBe(10);
  });
});

describe('the plan reading from the status line', () => {
  it('reads the weekly window Claude Code gives its status line', () => {
    expect(
      readingOf({ rate_limits: { seven_day: { used_percentage: 62.5, resets_at: 1765843200 } } }),
    ).toEqual({ week: { used: 62.5, resetsAt: 1765843200 } });
    // An API key has no rate_limits; a window can be missing.
    expect(readingOf({ model: { id: 'x' } })).toBeNull();
    expect(readingOf({ rate_limits: { five_hour: { used_percentage: 3 } } })).toBeNull();
  });

  it("finds the person's own status line, project first, and never its own", () => {
    const home = join(work, 'home');
    const project = join(work, 'proj');
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(project, '.claude'), { recursive: true });
    expect(ownCommand(project, home)).toBeNull();
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: '~/.claude/statusline' } }),
    );
    expect(ownCommand(project, home)).toBe('~/.claude/statusline');
    writeFileSync(
      join(project, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'echo project' } }),
    );
    expect(ownCommand(project, home)).toBe('echo project');
    writeFileSync(
      join(project, '.claude', 'settings.local.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'node /x/statusline.mjs' } }),
    );
    expect(ownCommand(project, home)).toBeNull();
  });

  it('saves the reading and runs theirs with the same input', async () => {
    const dir = join(work, 'status-state');
    const project = join(work, 'status-proj');
    mkdirSync(join(project, '.claude'), { recursive: true });
    writeFileSync(
      join(project, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'cat' } }),
    );
    const input = JSON.stringify({
      workspace: { project_dir: project },
      rate_limits: { seven_day: { used_percentage: 41, resets_at: 1765843200 } },
    });
    const out = await new Promise<string>((done) => {
      const child = spawn(process.execPath, [resolve('light/bin/statusline.mjs')], {
        env: { ...process.env, LOOP_STATE_DIR: dir, CLAUDE_CONFIG_DIR: join(work, 'none') },
      });
      let text = '';
      child.stdout.on('data', (chunk) => {
        text += chunk;
      });
      child.on('exit', () => done(text));
      child.stdin.end(input);
    });
    expect(out).toBe(input);
    expect(later.planReading(dir)).toMatchObject({ used: 41, resetsAt: 1765843200 });
  });
});

describe('the queue on disk', () => {
  it('keeps the words and pictures, gives them back, and tidies up', () => {
    const dir = join(work, 'queue-state');
    expect(later.add(dir, repo, { note: '' })).toEqual({ error: 'nothing to send' });
    const { item } = later.add(dir, repo, {
      note: 'Make the button green',
      url: 'http://localhost:5173/',
      items: [{ note: 'this one', tag: 'button', shot: PIXEL }],
      before: PIXEL,
    });
    expect(item.state).toBe('waiting');
    // Pictures live beside the queue, not in it.
    expect(readFileSync(join(later.laterDir(dir, repo), 'queue.json'), 'utf8')).not.toContain(
      'base64',
    );
    const back = later.revive(dir, repo, later.load(dir, repo)[0]);
    expect(back.items[0].shot).toBe(PIXEL);
    expect(back.before).toBe(PIXEL);
    expect(later.picture(dir, repo, item.id, 'before')).toMatch(/before\.png$/);
    expect(later.picture(dir, repo, '../x', 'before')).toBeNull();
    // A session that died mid-item leaves it "stopped", not running forever.
    later.update(dir, repo, (list: { state: string; pid: number }[]) => {
      for (const entry of list) Object.assign(entry, { state: 'running', pid: 999_999_999 });
    });
    later.tidy(dir, repo, () => false);
    expect(later.load(dir, repo)[0].state).toBe('stopped');
    expect(later.remove(dir, repo, item.id)).toBe(true);
    expect(existsSync(join(later.laterDir(dir, repo), item.id))).toBe(false);
  });
});

describe('a Later item, end to end', () => {
  type Message = { id?: number; method?: string; params?: Record<string, unknown> };
  const received: Message[] = [];
  let server: ChildProcessWithoutNullStreams;
  let base = '';
  const serverState = join(work, 'e2e-state');
  const until = async <T>(probe: () => T | undefined, what = 'it'): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const value = probe();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const say = (message: Message) =>
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-loop': 'test' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const get = async (path: string) =>
    (await fetch(base + path, { headers: { 'x-loop': 'test' } })).json();
  // The panel's card for a permission prompt, from the event stream.
  const permission = async (requestId: string) => {
    for (let i = 0; i < 40; i++) {
      const controller = new AbortController();
      const res = await fetch(`${base}/events`, {
        headers: { 'x-loop': 'test', 'last-event-id': '0' },
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      let text = '';
      const stop = setTimeout(() => controller.abort(), 150);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += new TextDecoder().decode(value);
        }
      } catch {
        // Aborted once the backlog has come.
      }
      clearTimeout(stop);
      for (const line of text.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === 'permission' && event.requestId === requestId) return event;
      }
    }
    throw new Error(`no card for ${requestId}`);
  };
  const sessionFile = () => {
    const name = readdirSync(serverState).find((n) => /^\d+\.json$/.test(n));
    return name ? JSON.parse(readFileSync(join(serverState, name), 'utf8')) : undefined;
  };
  const hook = (mode: 'busy' | 'idle' | 'guard', input: Record<string, unknown>) =>
    new Promise<string>((done) => {
      const child = spawn(process.execPath, [resolve('light/bin/hook.mjs'), mode], {
        env: { ...process.env, LOOP_RUN: 'run-later', LOOP_STATE_DIR: serverState },
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.stdin.end(JSON.stringify(input));
      child.on('exit', () => done(out));
    });

  beforeAll(async () => {
    server = spawn(process.execPath, [resolve('light/server/channel.mjs')], {
      cwd: repo,
      env: {
        ...process.env,
        LOOP_STATE_DIR: serverState,
        LOOP_CWD: repo,
        LOOP_PORT_FIRST: '48020',
        LOOP_RUN: 'run-later',
        LOOP_LATER_IDLE_MIN: '0',
      },
    });
    createInterface({ input: server.stdout }).on('line', (line) => received.push(JSON.parse(line)));
    say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    await until(() => received.find((m) => m.id === 1), 'initialize');
    const state = await until(() => (existsSync(serverState) ? sessionFile() : undefined));
    base = `http://127.0.0.1:${state.port}`;
  });

  afterAll(async () => {
    server.stdin.end();
    await new Promise((r) => server.once('exit', r));
  });

  it('waits while Claude works, runs when idle, guarded, and leaves a checkpoint, before and after, and Undo', async () => {
    // Claude is working on something typed in the terminal.
    await hook('busy', { hook_event_name: 'UserPromptSubmit', prompt: 'refactor' });
    const queued = await post('/later', {
      note: 'Make the heading say Warm bread',
      url: 'http://localhost:5173/',
      before: PIXEL,
    });
    expect(queued.status).toBe(200);
    let list = await get('/later');
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ state: 'waiting', before: true });
    expect(
      received.some((m) => m.params?.meta && (m.params.meta as { kind: string }).kind === 'later'),
    ).toBe(false);
    // Nothing runs unattended: the guard says nothing.
    expect(await hook('guard', { tool_name: 'WebFetch', tool_input: {} })).toBe('');

    // The turn ends and the session sits idle (no wait in this test): the item goes in.
    await hook('idle', { hook_event_name: 'Stop' });
    const delivered = await until(
      () => received.find((m) => (m.params?.meta as { kind?: string })?.kind === 'later'),
      'the Later item',
    );
    expect(String(delivered.params?.content)).toMatch(/while the person is away/);
    expect(String(delivered.params?.content)).toContain(`Only edit files inside ${repo}`);
    expect(String(delivered.params?.content)).toContain('Note: Make the heading say Warm bread');
    await until(() => sessionFile()?.unattended, 'the unattended mark');
    list = await get('/later');
    expect(list.items[0].state).toBe('running');
    // A checkpoint of the files before it, on a private ref, not on the branch.
    const id = list.items[0].id;
    expect(git('rev-parse', `refs/intheloop/later/${id}/before`).trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(git('log', '--oneline', 'main')).not.toContain('In the Loop');

    // The guard, as Claude Code would run it before each tool.
    expect(
      await hook('guard', {
        tool_name: 'Edit',
        tool_input: { file_path: join(repo, 'index.html') },
      }),
    ).toBe('');
    const held = JSON.parse(
      await hook('guard', { tool_name: 'Bash', tool_input: { command: 'npm install' } }),
    );
    expect(held.hookSpecificOutput).toMatchObject({
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
    });
    expect(held.hookSpecificOutput.permissionDecisionReason).toMatch(/Later item/);
    // Claude Code then relays the prompt with only Claude's description: the card the panel gets
    // names the Later item and the guard's reason (#288).
    say({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id: 'held1', tool_name: 'Bash', description: 'Install', input_preview: '' },
    });
    expect((await permission('held1')).later).toEqual({
      id: list.items[0].id,
      note: 'Make the heading say Warm bread',
      why: "`npm` isn't on the list that runs unattended",
    });
    // A prompt the guard didn't hold (the person's own settings asked) names the item, no reason.
    say({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id: 'own1', tool_name: 'Glob', description: 'Find', input_preview: '' },
    });
    expect((await permission('own1')).later).toMatchObject({ why: '' });
    // Two calls held at once: each card gets its own reason, matched by what its preview shows.
    await hook('guard', {
      tool_name: 'Read',
      tool_input: { file_path: '/etc/hosts' },
    });
    await hook('guard', {
      tool_name: 'Read',
      tool_input: { file_path: '/etc/shells' },
    });
    say({
      method: 'notifications/claude/channel/permission_request',
      params: {
        request_id: 'two',
        tool_name: 'Read',
        description: 'Read',
        input_preview: '{"file_path":"/etc/shells"}',
      },
    });
    expect((await permission('two')).later.why).toBe(
      'it reads /etc/shells, outside the project folder',
    );
    say({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id: 'one', tool_name: 'Read', description: 'Read', input_preview: '' },
    });
    expect((await permission('one')).later.why).toBe(
      'it reads /etc/hosts, outside the project folder',
    );
    // A file git ignores has no checkpoint, so editing it waits (asked of git by the hook).
    const env = JSON.parse(
      await hook('guard', { tool_name: 'Write', tool_input: { file_path: join(repo, '.env') } }),
    );
    expect(env.hookSpecificOutput.permissionDecisionReason).toMatch(/ignores/);

    // Claude edits and replies; the turn ends.
    await hook('busy', {
      hook_event_name: 'UserPromptSubmit',
      prompt: '<channel source="loop" kind="later">…</channel>',
    });
    write('index.html', '<h1>Warm bread</h1>\n');
    say({
      id: 7,
      method: 'tools/call',
      params: { name: 'reply', arguments: { text: 'The heading says Warm bread.', reload: true } },
    });
    await until(() => received.find((m) => m.id === 7), 'the reply');
    await hook('idle', { hook_event_name: 'Stop' });
    // The hook waits for the server, which marks the item done before it answers.
    const done = await get('/later');
    expect(done.items[0]).toMatchObject({
      state: 'done',
      reply: 'The heading says Warm bread.',
      changed: ['index.html'],
    });
    expect(sessionFile()?.unattended).toBeUndefined();
    // Nothing runs unattended now: an ordinary card.
    say({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id: 'after1', tool_name: 'Bash', description: 'Run', input_preview: '' },
    });
    expect((await permission('after1')).later).toBeUndefined();
    expect(git('rev-parse', `refs/intheloop/later/${id}/after`).trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(git('show', `refs/intheloop/later/${id}/after:index.html`)).toContain('Warm bread');

    // The panel's "after" picture is kept with the item.
    const n = done.items[0].n;
    expect((await post('/after', { n, shot: PIXEL })).status).toBe(200);
    const after = await fetch(`${base}/later/shots/${id}/after`, { headers: { 'x-loop': 'test' } });
    expect(after.status).toBe(200);
    expect((await get('/later')).items[0].after).toBe(true);

    // Undo from the list puts the file back, from the checkpoints.
    const undone = await post('/later/undo', { id });
    expect(undone).toMatchObject({ status: 200, body: { files: ['index.html'] } });
    expect(read('index.html')).toBe('<h1>Fresh bread</h1>\n');
    expect((await post('/later/undo', { id })).status).toBe(409);
    // Cleared from the list, its checkpoints go too.
    expect((await post('/later/remove', { id })).status).toBe(200);
    expect(git('for-each-ref', 'refs/intheloop/')).toBe('');
  });

  it('runs one now with the person there, and removes one', async () => {
    // Busy, so neither starts on its own.
    await hook('busy', { hook_event_name: 'UserPromptSubmit', prompt: 'something' });
    const a = await post('/later', { note: 'Add a footer' });
    const b = await post('/later', { note: 'Never mind this' });
    expect((await post('/later/remove', { id: b.body.id })).status).toBe(200);
    const run = await post('/later/run', { id: a.body.id });
    expect(run.status).toBe(200);
    const sent = await until(
      () =>
        received.find(
          (m) =>
            (m.params?.meta as { kind?: string })?.kind === 'feedback' &&
            String(m.params?.content).includes('Add a footer'),
        ),
      'the item sent now',
    );
    // Sent by a click, it isn't the unattended kind.
    expect(String(sent.params?.content)).not.toMatch(/away/);
    expect((await get('/later')).items.map((i: { id: string }) => i.id)).not.toContain(a.body.id);
  });

  it('settings from the panel, and only for the extension or programs here', async () => {
    expect((await post('/later/settings', { auto: false })).body.settings.auto).toBe(false);
    expect((await get('/later')).settings.auto).toBe(false);
    await post('/later/settings', { auto: true });
    const foreign = await fetch(`${base}/later`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://example.com' },
      body: JSON.stringify({ note: 'x' }),
    });
    expect(foreign.status).toBe(403);
  });
});

describe('what `loop` adds to the session', () => {
  const files = (env: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(work, 'files-'));
    execFileSync(process.execPath, [resolve('light/bin/loop.mjs'), 'files', dir], {
      env: { ...process.env, ...env },
    });
    return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  };

  it('the guard on every tool call, and the status line that reads the plan', () => {
    const settings = files();
    expect(settings.hooks.PreToolUse[0].matcher).toBe('*');
    expect(settings.hooks.SessionStart[0].hooks[0].command).toMatch(/hook\.mjs' idle$/);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toMatch(/hook\.mjs' guard$/);
    expect(settings.statusLine.command).toMatch(/statusline\.mjs'$/);
    // LOOP_STATUSLINE=off leaves the status line alone.
    expect(files({ LOOP_STATUSLINE: 'off' }).statusLine).toBeUndefined();
  });
});
