import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmp } from './helpers.js';

/** The service over stdio, as a non-Electron shell sees it. */
let child: ChildProcessWithoutNullStreams;
const lines: Record<string, unknown>[] = [];
const raw: string[] = [];
let next = 0;

function call(method: string, params: unknown[] = []): Promise<Record<string, unknown>> {
  const id = ++next;
  child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  return waitFor((l) => l.id === id);
}

function waitFor(pred: (l: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), 15_000);
    const tick = setInterval(() => {
      const hit = lines.find(pred);
      if (hit) {
        clearInterval(tick);
        clearTimeout(timer);
        resolve(hit);
      }
    }, 20);
  });
}

beforeAll(async () => {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/service/stdio.ts'], {
    env: { ...process.env, INLOOP_HOME: tmp() },
  });
  createInterface({ input: child.stdout }).on('line', (l) => {
    raw.push(l);
    lines.push(JSON.parse(l));
  });
  await waitFor((l) => 'ready' in l);
}, 20_000);

afterAll(() => {
  child.stdin.end();
});

describe('service over stdio', () => {
  it('says it is ready, with a protocol version', () => {
    expect(lines[0]).toEqual({ ready: { protocol: 1 } });
  });

  it('creates and lists projects', async () => {
    const created = await call('projects:create', ['stdio-site']);
    expect(created.result).toMatchObject({ name: 'stdio-site' });
    const listed = await call('projects:list');
    expect((listed.result as { name: string }[]).map((p) => p.name)).toEqual(['stdio-site']);
  }, 20_000);

  it('returns errors as errors, including bad input', async () => {
    expect((await call('nope')).error).toEqual({ message: 'unknown method nope' });
    expect((await call('projects:create', ['../etc'])).error).toBeDefined();
    expect((await call('link:resolve', ['inloop://session/../x/mtg_next_abc123'])).error).toEqual({
      message: 'not an In the Loop link',
    });
    child.stdin.write('this is not json\n');
    await waitFor((l) => l.id === null && (l.error as { message: string })?.message === 'not JSON');
  });

  it('keeps stdout for protocol lines only', () => {
    // Every line parsed as JSON (the listener above would have thrown otherwise), and git or
    // core logging during project creation went to stderr.
    expect(raw.every((l) => l.startsWith('{'))).toBe(true);
  });
});
