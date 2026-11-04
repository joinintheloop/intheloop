import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { memoryKeys } from '../src/core/host-keys.js';
import * as settings from '../src/core/hosts-settings.js';
import type { Captured, Channel, UserTurn } from '../src/core/meeting/channels.js';
import { chooseHostProvider } from '../src/core/meeting/host-provider.js';
import { OpenAICompatProvider, sseData } from '../src/core/meeting/providers/openai-compat.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { tmp } from './helpers.js';

// More hosts (ADR-101): an OpenAI-compatible server as the host, the person's own choice in
// Settings, and the service's side of Settings. The network and Claude are both faked.

// ── the Agent SDK, faked: Claude answers each message with a short line ───────────────────────
const sdk = vi.hoisted(() => ({ prompts: [] as string[], replies: [] as string[] }));
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...orig,
    query: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => {
      async function* run() {
        let i = 0;
        for await (const m of prompt) {
          const c = m.message.content;
          sdk.prompts.push(typeof c === 'string' ? c : JSON.stringify(c));
          yield {
            type: 'assistant',
            parent_tool_use_id: null,
            session_id: 's',
            uuid: 'u',
            message: { content: [{ type: 'text', text: sdk.replies[i++] ?? 'Claude here.' }] },
          } as unknown as SDKMessage;
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: '',
            total_cost_usd: 0.01,
            num_turns: 1,
            duration_ms: 1,
            duration_api_ms: 1,
            session_id: 's',
            uuid: 'u',
            permission_denials: [],
            usage: { input_tokens: 1, output_tokens: 1 },
            modelUsage: {},
          } as unknown as SDKMessage;
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, close: () => {} });
    },
  };
});

/** One scripted Chat Completions stream per request: chunks, an HTTP error, or raw SSE. */
type ChatReply = { chunks?: unknown[]; status?: number; error?: string; raw?: string };
function fakeChat(replies: ChatReply[]) {
  const bodies: Record<string, unknown>[] = [];
  const headers: Record<string, string>[] = [];
  const urls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    urls.push(String(url));
    bodies.push(JSON.parse(String(init.body)));
    headers.push({ ...(init.headers as Record<string, string>) });
    const r = replies.shift() ?? { chunks: [say('Okay.')] };
    if (r.status && r.status !== 200)
      return new Response(r.error ?? '{"error":{"message":"busy"}}', { status: r.status });
    const usage = {
      prompt_tokens: 90,
      completion_tokens: 9,
      prompt_tokens_details: { cached_tokens: 40 },
    };
    const text =
      r.raw ??
      [
        ': PROCESSING',
        ...(r.chunks ?? []).map((c) => `data: ${JSON.stringify(c)}`),
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          // In small pieces, so lines arrive split.
          for (let i = 0; i < text.length; i += 37) c.enqueue(enc.encode(text.slice(i, i + 37)));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies, headers, urls };
}
const say = (t: string) => ({ choices: [{ delta: { content: t } }] });
const callPart = (index: number, part: Record<string, unknown>) => ({
  choices: [{ delta: { tool_calls: [{ index, ...part }] } }],
});

class Person implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly simulated = true;
  said: string[] = [];
  notes: string[] = [];
  private n = 0;
  constructor(private turns: string[]) {}
  async nextTurn(): Promise<UserTurn | null> {
    const t = this.turns.shift();
    return t === undefined ? null : { text: t, lineId: `L${++this.n}` };
  }
  async say(t: string) {
    this.said.push(t);
  }
  sayAhead(s: string) {
    this.said.push(`~${s}`);
  }
  async show() {}
  async choose(): Promise<Captured<{ optionId: string }>> {
    return { ok: false, error: 'no' };
  }
  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    return { ok: false, error: 'no' };
  }
  async rate() {
    return null;
  }
  note(t: string) {
    this.notes.push(t);
  }
}

const SECRET = 'ZEBRA-PRIVATE-7731';
let home = '';
let prevHome: string | undefined;
beforeAll(() => {
  prevHome = process.env.INLOOP_HOME;
  home = tmp('inloop-more-hosts-');
  process.env.INLOOP_HOME = home;
  delete process.env.INLOOP_HOST_PROVIDER;
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = prevHome;
});

async function loop(name: string, testLoop: boolean) {
  const store = await createProject(name, home, { description: 'A made-up bakery.' });
  mkdirSync(join(home, 'brain'), { recursive: true });
  writeFileSync(join(home, 'brain', 'about-me.md'), `# About me\n\nMy secret: ${SECRET}\n`);
  if (testLoop) store.setDev({ testLoop: true });
  return store;
}
const traceOf = (path: string) =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as TraceEvent);
const meet = { liveEdits: false, jobs: null } as const;

describe('a meeting hosted by an OpenAI-compatible server', () => {
  it('streams words, puts a call together from its fragments, and runs it once', async () => {
    const store = await loop('openai-ok', true);
    const g = fakeChat([
      { chunks: [say('Hello '), say("Jo. Let's begin.")] },
      {
        chunks: [
          callPart(0, {
            id: 'call_1',
            type: 'function',
            function: { name: 'save_note', arguments: '{"text":"Op' },
            extra_content: { google: { thought_signature: 'sig' } },
          }),
          callPart(0, { function: { arguments: 'ens at 7","reason":' } }),
          callPart(0, { function: { arguments: '"they said"}' } }),
        ],
      },
      { chunks: [say('Noted.')] },
    ]);
    const provider = new OpenAICompatProvider({
      baseUrl: 'https://api.example.com/v1/',
      model: 'some-model',
      key: async () => 'sk-test-FAKEFAKEFAKEFAKE',
      fetch: g.fetchImpl,
    });
    const person = new Person(['We open at 7, note that.']);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      ...meet,
      hostProvider: provider,
    });
    expect(m.outcome.isError).toBe(false);
    expect(person.said).toEqual(['~Hello Jo.', "Hello Jo. Let's begin.", 'Noted.']);
    expect(store.notes().filter((n) => n.text === 'Opens at 7')).toHaveLength(1);
    expect(g.urls[0]).toBe('https://api.example.com/v1/chat/completions');
    expect(g.headers[0]!.authorization).toBe('Bearer sk-test-FAKEFAKEFAKEFAKE');
    expect(g.bodies[0]).toMatchObject({ model: 'some-model', stream: true, max_tokens: 2048 });
    const tools = g.bodies[0]!.tools as { type: string; function: { name: string } }[];
    expect(tools.every((t) => t.type === 'function')).toBe(true);
    expect(tools.map((t) => t.function.name)).toContain('show_segment');
    expect(tools.map((t) => t.function.name)).not.toContain('look_at_screen');
    // The call goes back with its id, its whole arguments, and what the server put on it.
    const third = g.bodies[2]!.messages as Record<string, unknown>[];
    const asked = third.find((x) => x.role === 'assistant' && x.tool_calls) as {
      tool_calls: unknown[];
    };
    expect(asked.tool_calls[0]).toMatchObject({
      id: 'call_1',
      function: { arguments: '{"text":"Opens at 7","reason":"they said"}' },
      extra_content: { google: { thought_signature: 'sig' } },
    });
    expect(third.find((x) => x.role === 'tool')).toMatchObject({ tool_call_id: 'call_1' });
    // Nothing from the person's brain was sent, and the key is in no trace.
    expect(JSON.stringify(g.bodies)).not.toContain(SECRET);
    expect(readFileSync(m.tracePath, 'utf8')).not.toContain('FAKEFAKEFAKE');
    const events = traceOf(m.tracePath);
    expect(events[0]).toMatchObject({
      type: 'run.start',
      data: { provider: 'openai-compatible', model: 'some-model' },
    });
    const end = events.find((e) => e.type === 'run.end')!.data as {
      model_usage: Record<string, { inputTokens: number; cacheReadInputTokens: number }>;
    };
    expect(end.model_usage['some-model']).toMatchObject({
      inputTokens: 150,
      cacheReadInputTokens: 120,
    });
  }, 30_000);

  it('hands the meeting to Claude after a 429 and a broken stream, keys scrubbed', async () => {
    const store = await loop('openai-fallback', true);
    const g = fakeChat([
      { chunks: [say('Hi Jo.')] },
      {
        status: 429,
        error: '{"error":{"message":"Rate limit reached for sk-live-ABCDEFGHIJKLMNOPQRS"}}',
      },
      { raw: 'data: {"choices":[{"delta":{"content":"Hel\n\n' },
    ]);
    sdk.replies = ['Carrying on. What next?'];
    const provider = new OpenAICompatProvider({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      key: async () => 'sk-test-KEYKEYKEYKEYKEY',
      fetch: g.fetchImpl,
      retryDelayMs: 1,
    });
    const person = new Person(['We open at 7.']);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      ...meet,
      hostProvider: provider,
    });
    expect(provider.failures).toBe(2);
    expect(person.notes).toContain('Claude is hosting the rest of this meeting.');
    expect(person.said).toContain('Carrying on. What next?');
    const events = traceOf(m.tracePath);
    expect(events.find((e) => e.type === 'host.fallback')?.data).toMatchObject({
      from: 'openai-compatible',
      to: 'claude',
    });
    const errors = events
      .filter((e) => e.type === 'error' && (e.data as { where: string }).where === 'host provider')
      .map((e) => String((e.data as { message: string }).message));
    expect(errors[0]).toContain('429');
    expect(errors[1]).toContain('not JSON');
    expect(readFileSync(m.tracePath, 'utf8')).not.toMatch(/sk-live-ABCDEF|KEYKEYKEY/);
  }, 30_000);

  it('hosts a real loop only with the agreement on record, and sends only that loop', async () => {
    const store = await loop('openai-settings', false);
    const g = fakeChat([{ chunks: [say('Hello Jo.')] }, { chunks: [say('Noted.')] }]);
    vi.stubGlobal('fetch', g.fetchImpl);
    try {
      const agreed = ConfigSchema.parse({
        hosts: {
          use: 'openai-compatible',
          openai: {
            baseUrl: 'https://api.example.com/v1',
            model: 'm-2',
            consentAt: '2026-11-03T00:00:00Z',
            consentFor: 'v1:openai-compatible:api.example.com',
          },
        },
      });
      const asked: string[] = [];
      const m = await runMeeting(store, agreed, new Person(['Hi.']), {
        ...meet,
        hostKey: async (kind, baseUrl) => {
          asked.push(`${kind} ${baseUrl}`);
          return 'sk-test-REALKEYREALKEY';
        },
      });
      expect(m.outcome.isError).toBe(false);
      expect(asked).toEqual(['openai-compatible https://api.example.com/v1']);
      expect(traceOf(m.tracePath)[0]).toMatchObject({
        data: { provider: 'openai-compatible', model: 'm-2' },
      });
      expect(JSON.stringify(g.bodies)).not.toContain(SECRET);
      expect(JSON.stringify(g.bodies)).toContain('A made-up bakery.');

      // Agreed to another server than the one set: Claude hosts, and nothing is sent.
      g.bodies.length = 0;
      const moved = ConfigSchema.parse({
        hosts: {
          use: 'openai-compatible',
          openai: { ...agreed.hosts.openai, baseUrl: 'https://elsewhere.example/v1' },
        },
      });
      const m2 = await runMeeting(store, moved, new Person(['Hi.']), {
        ...meet,
        hostKey: async () => 'sk-test-REALKEYREALKEY',
      });
      expect(g.bodies).toHaveLength(0);
      const t2 = traceOf(m2.tracePath);
      expect(t2[0]).toMatchObject({ data: { provider: 'claude' } });
      expect(t2.find((e) => e.type === 'host.refused')?.data).toMatchObject({
        from: 'settings',
        reason: expect.stringContaining('agreeing to again'),
      });
      expect(sdk.prompts.join('\n')).toContain(SECRET); // Claude sees the brain as always
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);
});

describe('which host: the person’s own choice in Settings', () => {
  const store = (dev: Record<string, unknown> = {}) => ({
    dev: () => ({ testLoop: false, ...dev }) as { testLoop: boolean; hostProvider?: string },
  });
  const gemini = (consentFor?: string) =>
    ConfigSchema.parse({
      hosts: { use: 'gemini', gemini: { model: 'gemini-3.5-flash', consentFor } },
    });

  it('uses it on any loop that isn’t shared, once agreed to', () => {
    expect(chooseHostProvider(store(), {}, { config: gemini('v1:gemini') })).toEqual({
      id: 'gemini-text',
      model: 'gemini-3.5-flash',
      from: 'settings',
      consented: true,
    });
    expect(chooseHostProvider(store(), {}, { config: gemini() })).toMatchObject({
      id: 'claude',
      from: 'settings',
      refused: expect.stringContaining('agreeing to again'),
    });
    expect(
      chooseHostProvider(store(), {}, { config: gemini('v1:gemini'), shared: true }),
    ).toMatchObject({ id: 'claude', refused: expect.stringContaining('shared') });
    // Absent: Claude, as before; a bad hand edit is Claude too, not a broken app.
    expect(chooseHostProvider(store(), {}, { config: ConfigSchema.parse({}) })).toEqual({
      id: 'claude',
      from: 'default',
    });
    expect(ConfigSchema.parse({ hosts: { use: 'nobody' } }).hosts.use).toBe('claude');
  });

  it('gives way to the bench’s own request, which still needs a test loop', () => {
    expect(
      chooseHostProvider(
        store({ hostProvider: 'gemini-text' }),
        {},
        { config: gemini('v1:gemini') },
      ),
    ).toMatchObject({ id: 'claude', refused: expect.stringContaining('not a test loop') });
    expect(
      chooseHostProvider(store({ testLoop: true }), {
        INLOOP_HOST_PROVIDER: 'openai',
        INLOOP_HOST_MODEL: 'gemini-3.5-flash',
        INLOOP_OPENAI_BASE_URL: 'https://x.example/v1',
      }),
    ).toEqual({
      id: 'openai-compatible',
      model: 'gemini-3.5-flash',
      baseUrl: 'https://x.example/v1',
      from: 'env',
    });
  });
});

describe('Settings › More hosts, the service’s side', () => {
  it('records the agreement, keeps keys per server and out of config, and tests', async () => {
    const s = settings;
    const keys = memoryKeys();
    const raw: Record<string, Record<string, unknown> | undefined> = {};
    const config = () => ConfigSchema.parse(raw);
    let v = await s.hostsView(config(), keys, {});
    expect(v.use).toBe('claude');
    expect(v.gemini).toMatchObject({
      ready: false,
      needsKey: true,
      model: 'gemini-3.5-flash-lite',
    });
    // Turning one on is the agreement, and needs it.
    expect(() => s.applyHostUse(raw, 'gemini', false)).toThrow(/Agree/);
    await s.setHostKey(keys, config(), { kind: 'gemini', key: 'AIzaSyFAKEFAKEFAKEFAKEFAKE1234' });
    s.applyHostUse(raw, 'gemini', true, new Date('2026-11-03T10:00:00Z'));
    v = await s.hostsView(config(), keys, {});
    expect(v).toMatchObject({ use: 'gemini', gemini: { ready: true, keyHint: '…1234' } });
    expect(JSON.stringify(raw)).not.toContain('AIzaSy');
    expect(raw.hosts).toMatchObject({
      use: 'gemini',
      gemini: { consentFor: 'v1:gemini', consentAt: '2026-11-03T10:00:00.000Z' },
    });

    // An OpenAI-compatible server: its key is its own, and a new address goes back to Claude.
    const change = (c: unknown) => s.applyHostsChange(raw, s.parseHostsChange(c));
    change({
      kind: 'openai-compatible',
      baseUrl: 'https://api.groq.com/openai/v1/',
      model: 'llama-3.3-70b-versatile',
    });
    await s.setHostKey(keys, config(), {
      kind: 'openai-compatible',
      key: 'gsk_FAKEFAKEFAKEFAKEFAKE',
    });
    s.applyHostUse(raw, 'openai-compatible', true);
    expect((await s.hostsView(config(), keys, {})).use).toBe('openai-compatible');
    change({ kind: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1' });
    v = await s.hostsView(config(), keys, {});
    expect(v.use).toBe('claude');
    expect(v.openai).toMatchObject({ preset: 'mistral', ready: false });
    expect([...keys.items.keys()]).toEqual([
      'inloop-gemini-api-key/inloop',
      'inloop-openai-compatible-api-key/api.groq.com',
    ]);
    // A server on this Mac needs no key.
    change({ kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b' });
    expect((await s.hostsView(config(), keys, {})).openai).toMatchObject({
      ready: true,
      needsKey: false,
    });
    // Plain http to another machine, a key in the address, a strange model: refused.
    expect(() =>
      s.parseHostsChange({ kind: 'openai-compatible', baseUrl: 'http://api.example.com/v1' }),
    ).toThrow(/https/);
    expect(() =>
      s.parseHostsChange({ kind: 'openai-compatible', baseUrl: 'https://u:p@x.example/v1' }),
    ).toThrow(/key/);
    expect(() => s.parseHostsChange({ kind: 'gemini', model: 'a b' })).toThrow(/model/);
    await expect(
      s.setHostKey(keys, config(), { kind: 'gemini', key: 'has "quotes" in it' }),
    ).rejects.toThrow();

    // Test: one short exchange, timed. A local server gets no key.
    const ok = fakeChat([{ chunks: [say('Hello'), say(' there!')] }]);
    const t = await s.testHost(
      keys,
      config(),
      { kind: 'openai-compatible' },
      { fetch: ok.fetchImpl, env: {} },
    );
    expect(t).toMatchObject({ ok: true, reply: 'Hello there!' });
    expect(t.firstWordsMs).toBeGreaterThanOrEqual(0);
    expect(ok.headers[0]!.authorization).toBeUndefined();
    // A refused key, in plain words, never echoed.
    change({ kind: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' });
    const bad = fakeChat([
      { status: 401, error: '{"error":{"message":"Invalid API Key gsk_FAKEFAKEFAKEFAKEFAKE"}}' },
    ]);
    const t2 = await s.testHost(
      keys,
      config(),
      { kind: 'openai-compatible', model: 'llama-3.3-70b-versatile' },
      { fetch: bad.fetchImpl, env: {} },
    );
    expect(t2.ok).toBe(false);
    expect(t2.error).toContain("Groq didn't accept the key");
    expect(t2.error).not.toContain('gsk_');
    expect(bad.headers[0]!.authorization).toBe('Bearer gsk_FAKEFAKEFAKEFAKEFAKE');
  });

  it('reads server-sent events the way servers send them', async () => {
    const body = async function* () {
      const enc = new TextEncoder();
      yield enc.encode(': keep-alive\n\ndata: {"a":1}\r\n\r\ndata:{"b"');
      yield enc.encode(':2}\ndata: [DONE]\n\ndata: {"after":true}\n\n');
    };
    const got: string[] = [];
    for await (const d of sseData(body())) got.push(d);
    expect(got).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('keeps a long first exchange whole, and a Test needs words (Codex on #118)', async () => {
    const { trimMessages, probeOpenAICompat } = await import(
      '../src/core/meeting/providers/openai-compat.js'
    );
    const long = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'x'.repeat(500) },
      { role: 'assistant' as const, content: null, tool_calls: [] },
      { role: 'tool' as const, tool_call_id: 'c', content: 'y'.repeat(500) },
    ];
    expect(trimMessages(long, 100)).toBe(long);
    // A server that refuses stream_options is asked again without it, as in a meeting.
    const picky = fakeChat([
      { status: 400, error: '{"error":{"message":"Unknown field: stream_options"}}' },
      { chunks: [say('Hi!')] },
    ]);
    const t = await probeOpenAICompat({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      key: 'k',
      fetch: picky.fetchImpl,
    });
    expect(t.ok).toBe(true);
    expect(picky.bodies[1]!.stream_options).toBeUndefined();
    // Answered with no words: not working.
    const mute = fakeChat([{ chunks: [] }]);
    const t2 = await probeOpenAICompat({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      key: 'k',
      fetch: mute.fetchImpl,
    });
    expect(t2).toMatchObject({ ok: false, error: expect.stringContaining('no words') });
  });
});
