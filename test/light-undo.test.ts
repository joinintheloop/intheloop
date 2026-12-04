// Undo in In the Loop for Chrome (light/server/undo.mjs through light/server/channel.mjs): a real
// git repository in a temporary folder, the channel server started in it, this test playing both
// Claude Code (stdio) and the side panel (HTTP), and the files changed on disk as Claude would.
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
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

type Message = { id?: number; method?: string; params?: Record<string, unknown> };
type Event = { id: number; type: string; n?: number; files?: string[]; [key: string]: unknown };

const work = mkdtempSync(join(tmpdir(), 'inloop-light-undo-'));
const repo = join(work, 'site');
const received: Message[] = [];
const events: Event[] = [];
let server: ChildProcessWithoutNullStreams;
let base = '';
let stream: AbortController;

const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const read = (file: string) => readFileSync(join(repo, file), 'utf8');
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const say = (message: Message) =>
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const until = async <T>(probe: () => T | undefined, what = 'it'): Promise<T> => {
  for (let i = 0; i < 200; i++) {
    const value = probe();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const post = async (path: string, body: unknown) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loop': 'test' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const event = (type: string, n: number) =>
  until(() => events.findLast((e) => e.type === type && e.n === n), `${type} ${n}`);
let replies = 10;
const reply = (text: string) => {
  say({ id: ++replies, method: 'tools/call', params: { name: 'reply', arguments: { text } } });
};

beforeAll(async () => {
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('index.html', '<h1>Fresh bread</h1>\n');
  write('style.css', 'h1 { color: grey; }\n');
  write('.gitignore', 'node_modules/\n');
  // A file git stores with LF and checks out with CRLF: Undo must give back the CRLF.
  write('.gitattributes', 'win.txt text eol=crlf\n');
  write('win.txt', 'one\r\ntwo\r\n');
  write('run.sh', 'echo one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  // Work the person hasn't committed: Undo must keep it.
  write('notes.txt', 'mine, not committed\n');
  mkdirSync(join(repo, 'node_modules'));
  write('node_modules/lib.js', 'ignored');

  server = spawn(process.execPath, [resolve('light/server/channel.mjs')], {
    cwd: repo,
    env: {
      ...process.env,
      LOOP_STATE_DIR: join(work, 'state'),
      LOOP_CWD: repo,
      LOOP_PORT_FIRST: '47980',
    },
  });
  createInterface({ input: server.stdout }).on('line', (line) => received.push(JSON.parse(line)));
  say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await until(() => received.find((m) => m.id === 1), 'initialize');
  const state = await until(() => {
    const dir = join(work, 'state');
    const file = existsSync(dir) ? readdirSync(dir)[0] : undefined;
    return file ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : undefined;
  }, 'the state file');
  base = `http://127.0.0.1:${state.port}`;
  // The panel's event stream, read for the whole test.
  stream = new AbortController();
  const res = await fetch(`${base}/events`, {
    headers: { 'x-loop': 'test' },
    signal: stream.signal,
  });
  (async () => {
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          const data = buffer
            .slice(0, end)
            .split('\n')
            .find((line) => line.startsWith('data: '));
          buffer = buffer.slice(end + 2);
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
    } catch {
      // Aborted at the end.
    }
  })();
});

afterAll(async () => {
  stream?.abort();
  server.stdin.end();
  await new Promise((r) => server.once('exit', r));
  rmSync(work, { recursive: true, force: true });
});

describe('Undo in In the Loop for Chrome', () => {
  it('puts back exactly what one piece of feedback changed, and tells Claude', async () => {
    const head = git('rev-parse', 'HEAD');
    const status = git('status', '--porcelain');
    expect(
      (await post('/feedback', { note: 'Make the headline green', before: PIXEL })).status,
    ).toBe(200);
    const feedback = await until(() => events.find((e) => e.type === 'feedback' && e.n === 1));
    expect(feedback.before).toBe('feedback-1-before.png');
    // The picture of the page before, for the panel.
    const shot = await fetch(`${base}/shots/feedback-1-before.png`, { headers: { 'x-loop': 't' } });
    expect(shot.status).toBe(200);
    expect(shot.headers.get('content-type')).toBe('image/png');
    expect(
      (await fetch(`${base}/shots/..%2f..%2fetc%2fpasswd`, { headers: { 'x-loop': 't' } })).status,
    ).toBe(404);

    // Claude edits one file, adds another, and replies.
    write('style.css', 'h1 { color: green; }\n');
    mkdirSync(join(repo, 'parts'));
    write('parts/badge.html', '<span>New</span>\n');
    reply('The headline is green now.');
    expect((await event('reply', 1)).text).toBe('The headline is green now.');
    expect((await event('change', 1)).files).toEqual(['parts/badge.html', 'style.css']);

    // The panel's picture after the change.
    expect((await post('/after', { n: 1, shot: PIXEL })).status).toBe(200);
    expect((await event('after', 1)).shot).toBe('feedback-1-after.png');

    const undo = await post('/undo', { n: 1 });
    expect(undo).toEqual({
      status: 200,
      body: { ok: true, files: ['parts/badge.html', 'style.css'] },
    });
    expect(read('style.css')).toBe('h1 { color: grey; }\n');
    expect(existsSync(join(repo, 'parts/badge.html'))).toBe(false);
    expect((await event('undone', 1)).files).toEqual(['parts/badge.html', 'style.css']);
    const told = await until(() =>
      received.find((m) => (m.params?.meta as { kind?: string })?.kind === 'undo'),
    );
    expect(String(told.params?.content)).toContain('style.css');
    // The person's own work, branch and index are as they were.
    expect(read('notes.txt')).toBe('mine, not committed\n');
    expect(read('node_modules/lib.js')).toBe('ignored');
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toBe(status);
    expect(git('diff', '--cached', '--name-only')).toBe('');
    // Once is enough.
    expect((await post('/undo', { n: 1 })).status).toBe(409);
  });

  it("won't undo over a file that changed again since", async () => {
    await post('/feedback', { note: 'Bigger headline' });
    await until(() => events.find((e) => e.type === 'feedback' && e.n === 2));
    write('index.html', '<h1 class="big">Fresh bread</h1>\n');
    reply('Bigger now.');
    expect((await event('change', 2)).files).toEqual(['index.html']);
    // Then the person (or a later change) edits it again.
    write('index.html', '<h1 class="big">Fresh bread daily</h1>\n');
    const undo = await post('/undo', { n: 2 });
    expect(undo).toEqual({
      status: 409,
      body: { error: 'changed-since', files: ['index.html'] },
    });
    expect(read('index.html')).toBe('<h1 class="big">Fresh bread daily</h1>\n');
  });

  it('puts a file back as it was in the folder, not as git stores it (line endings)', async () => {
    await post('/feedback', { note: 'Change the second line' });
    await until(() => events.find((e) => e.type === 'feedback' && e.n === 3));
    write('win.txt', 'one\r\nthree\r\n');
    reply('Changed.');
    expect((await event('change', 3)).files).toEqual(['win.txt']);
    expect((await post('/undo', { n: 3 })).status).toBe(200);
    expect(read('win.txt')).toBe('one\r\ntwo\r\n');
  });

  it("won't undo over a file whose mode changed since", async () => {
    await post('/feedback', { note: 'Say two' });
    await until(() => events.find((e) => e.type === 'feedback' && e.n === 4));
    write('run.sh', 'echo two\n');
    reply('Says two.');
    expect((await event('change', 4)).files).toEqual(['run.sh']);
    chmodSync(join(repo, 'run.sh'), 0o755);
    expect(await post('/undo', { n: 4 })).toEqual({
      status: 409,
      body: { error: 'changed-since', files: ['run.sh'] },
    });
    expect(read('run.sh')).toBe('echo two\n');
  });

  it('has nothing to undo for a reply that changed no files', async () => {
    await post('/feedback', { note: 'Is the font loaded?' });
    await until(() => events.find((e) => e.type === 'feedback' && e.n === 5));
    reply('Yes, it is.');
    await event('reply', 5);
    await new Promise((r) => setTimeout(r, 300));
    expect(events.some((e) => e.type === 'change' && e.n === 5)).toBe(false);
    expect((await post('/undo', { n: 5 })).status).toBe(404);
  });
});
