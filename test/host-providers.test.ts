import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ConfigSchema } from '../src/core/config.js';
import type { Captured, Channel, UserTurn } from '../src/core/meeting/channels.js';
import {
  argsKey,
  chooseHostProvider,
  type HostEvent,
  HostEvents,
  type HostTool,
  handoverBrief,
  slimToolNames,
  ToolLedger,
} from '../src/core/meeting/host-provider.js';
import { formatHostReport, meetingReport } from '../src/core/meeting/host-report.js';
import { ClaudeEventMapper } from '../src/core/meeting/providers/claude.js';
import { httpError, RateLimiter, scrub } from '../src/core/meeting/providers/gemini.js';
import {
  type GeminiContent,
  GeminiTextProvider,
  trimHistory,
} from '../src/core/meeting/providers/gemini-text.js';
import { jsonSchema, ToolDispatcher } from '../src/core/meeting/providers/tool-dispatch.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { testTrace, tmp } from './helpers.js';

// ── the Agent SDK, faked: Claude answers each message with a short line ───────────────────────
const sdk = vi.hoisted(() => ({
  prompts: [] as string[],
  replies: [] as string[],
  calls: [] as { name: string; input: unknown }[][],
}));
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...orig,
    query: ({
      prompt,
      options,
    }: {
      prompt: AsyncIterable<SDKUserMessage>;
      options: { mcpServers: Record<string, { instance: unknown }> };
    }) => {
      async function* run() {
        let i = 0;
        for await (const m of prompt) {
          const c = m.message.content;
          sdk.prompts.push(typeof c === 'string' ? c : JSON.stringify(c));
          // Calls the test asked for, through the real MCP server's tools.
          const calls = sdk.calls[i] ?? [];
          for (const call of calls) {
            const server = options.mcpServers.host as unknown as {
              instance: { _registeredTools: Record<string, { handler: (a: unknown) => unknown }> };
            };
            const t = server.instance._registeredTools[call.name];
            await t?.handler(call.input);
          }
          const reply = sdk.replies[i++] ?? 'Claude here.';
          yield {
            type: 'assistant',
            parent_tool_use_id: null,
            session_id: 's',
            uuid: 'u',
            message: { content: [{ type: 'text', text: reply }] },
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

// ── a scripted Gemini: one SSE response per request ───────────────────────────────────────────
type Reply = {
  status?: number;
  error?: string;
  parts?: unknown[];
  hang?: boolean;
  finish?: string;
};
function fakeGemini(replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const r = replies.shift() ?? { parts: [{ text: 'Okay.' }] };
    if (r.hang)
      return new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(init.signal?.reason));
      });
    if (r.status && r.status !== 200)
      return new Response(r.error ?? '{"error":{"message":"busy"}}', { status: r.status });
    const enc = new TextEncoder();
    const lines = (r.parts ?? []).map(
      (p) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [p] } }] })}\n\n`,
    );
    lines.push(
      `data: ${JSON.stringify({ candidates: [{ finishReason: r.finish ?? 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } })}\n\n`,
    );
    return new Response(
      new ReadableStream({
        start(c) {
          for (const l of lines) c.enqueue(enc.encode(l));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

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
  home = tmp('inloop-providers-home-');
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

describe('host events', () => {
  it('stamps responses and drops stale words after an interrupt, never the end', () => {
    const got: HostEvent[] = [];
    const ev = new HostEvents((e) => got.push(e));
    const a = ev.begin();
    a.emit({ type: 'text-delta', block: a.block(), text: 'one' });
    ev.interrupt();
    a.emit({ type: 'text-delta', block: 'x', text: 'two' });
    a.emit({ type: 'message', blocks: ['two'] });
    a.emit({ type: 'response-end' });
    const b = ev.begin();
    b.emit({ type: 'text-delta', block: b.block(), text: 'three' });
    expect(got.map((e) => [e.type, e.response, e.gen])).toEqual([
      ['text-delta', 'resp_1', 0],
      ['response-end', 'resp_1', 0],
      ['text-delta', 'resp_2', 1],
    ]);
    expect((got[0] as { block: string }).block).toBe('resp_1:b1');
  });

  it('passes on whether a Claude tool refused, and not a subagent’s', () => {
    const got: HostEvent[] = [];
    const m = new ClaudeEventMapper(new HostEvents((e) => got.push(e)));
    const msg = (x: unknown) => m.map(x as SDKMessage);
    const result = (is_error: boolean, parent: string | null = null) =>
      msg({
        type: 'user',
        parent_tool_use_id: parent,
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'x', is_error }],
        },
      });
    result(true);
    result(false);
    result(true, 'tu_sub');
    expect(got.map((e) => (e.type === 'tool-result' ? e.isError : e.type))).toEqual([
      true,
      false,
      'activity',
    ]);
  });

  it('maps Agent SDK messages as the session read them before the seam', () => {
    const got: HostEvent[] = [];
    const m = new ClaudeEventMapper(new HostEvents((e) => got.push(e)));
    const msg = (x: unknown) => m.map(x as SDKMessage);
    msg({ type: 'system', subtype: 'init' });
    msg({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } });
    msg({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start' } });
    msg({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi.' } },
    });
    msg({ type: 'stream_event', parent_tool_use_id: 'tu', event: { type: 'message_start' } });
    msg({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'text', text: 'Hi.' },
          { type: 'tool_use', id: 'tu_1', name: 'mcp__host__save_note', input: { text: 'x' } },
        ],
      },
    });
    msg({ type: 'assistant', parent_tool_use_id: 'tu', message: { content: [] } });
    msg({ type: 'user', message: { content: [] } });
    msg({ type: 'result', total_cost_usd: 0.5 });
    msg({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } });
    expect(got.map((e) => e.type)).toEqual([
      'response-activity',
      'block-start',
      'text-delta',
      'activity',
      'message',
      'tool-call',
      'activity',
      'activity',
      'response-end',
      'response-activity',
    ]);
    expect(got.at(-2)).toMatchObject({ type: 'response-end', costUsd: 0.5, response: 'resp_1' });
    expect(got.at(-1)?.response).toBe('resp_2');
  });
});

describe('which host a meeting gets', () => {
  const store = (dev: Record<string, unknown>) => ({
    dev: () => ({ testLoop: false, ...dev }) as ReturnType<typeof s.dev>,
  });
  const s = { dev: () => ({ testLoop: false as boolean, hostProvider: '', hostModel: '' }) };

  it('is Claude unless a third-party host is asked for on a test loop', () => {
    expect(chooseHostProvider(store({}), {})).toEqual({ id: 'claude', from: 'default' });
    expect(chooseHostProvider(store({ hostProvider: 'gemini-text' }), {})).toMatchObject({
      id: 'claude',
      refused: expect.stringContaining('not a test loop'),
    });
    expect(chooseHostProvider(store({}), { INLOOP_HOST_PROVIDER: 'gemini' })).toMatchObject({
      id: 'claude',
      from: 'env',
      refused: expect.stringContaining('not a test loop'),
    });
    expect(
      chooseHostProvider(store({ testLoop: true }), { INLOOP_HOST_PROVIDER: 'gemini' }),
    ).toEqual({ id: 'gemini-text', model: 'gemini-3.5-flash-lite', from: 'env' });
    expect(
      chooseHostProvider(
        store({ testLoop: true, hostProvider: 'gemini-text', hostModel: 'm-1' }),
        {},
      ),
    ).toEqual({ id: 'gemini-text', model: 'm-1', from: 'loop' });
  });

  it('keeps Gemini Live out of the app, and a shared loop on Claude', () => {
    expect(
      chooseHostProvider(store({ testLoop: true }), { INLOOP_HOST_PROVIDER: 'gemini-live' }),
    ).toMatchObject({ id: 'claude', refused: expect.stringContaining('bench') });
    expect(
      chooseHostProvider(store({ testLoop: true }), {}, { requested: 'gemini-live' }),
    ).toMatchObject({ id: 'gemini-live' });
    expect(
      chooseHostProvider(
        store({ testLoop: true }),
        { INLOOP_HOST_PROVIDER: 'gemini' },
        { shared: true },
      ),
    ).toMatchObject({ id: 'claude', refused: expect.stringContaining('shared') });
  });

  it('offers a third-party host fewer tools, by phase and kind', () => {
    const review = slimToolNames('review', 'review');
    expect(review.has('capture_feedback')).toBe(true);
    expect(review.has('look_into')).toBe(true);
    expect(review.has('save_charter')).toBe(false);
    expect(review.has('look_at_screen')).toBe(false);
    expect(slimToolNames('opening', 'onboarding').has('save_charter')).toBe(true);
    expect(slimToolNames('close', 'review').has('schedule_meeting')).toBe(true);
    expect(slimToolNames('review', 'review').has('schedule_meeting')).toBe(false);
  });

  it('keeps project.json as it was around the developer settings', async () => {
    const st = await loop('dev-settings', false);
    expect(st.dev()).toEqual({ testLoop: false });
    st.setDev({ testLoop: true, hostProvider: 'gemini-text' });
    expect(st.dev()).toEqual({ testLoop: true, hostProvider: 'gemini-text' });
    expect(st.info().description).toBe('A made-up bakery.');
    st.setDev({ hostProvider: null });
    expect(st.dev()).toEqual({ testLoop: true });
  });
});

describe('the tool dispatcher', () => {
  const tools: HostTool[] = [
    {
      name: 'save_note',
      description: 'Save a note',
      inputSchema: { text: z.string().min(2), reason: z.string() },
      handler: async (a: Record<string, unknown>) => ({
        content: [{ type: 'text', text: `saved ${String(a.text)}` }],
      }),
    },
    {
      name: 'look_at_screen',
      description: 'See the screen',
      inputSchema: { reason: z.string() },
      handler: async () => ({
        content: [{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }],
      }),
    },
  ];
  it('runs a call once per input, through the guard, and traces it like the Claude host', async () => {
    const trace = testTrace('host');
    const ledger = new ToolLedger();
    const d = new ToolDispatcher({ tools, root: tmp(), trace, ledger, provider: 'gemini-text' });
    let handled = 0;
    tools[0]!.handler = async (a: Record<string, unknown>) => {
      handled++;
      return { content: [{ type: 'text', text: `saved ${String(a.text)}` }] };
    };
    const a = await d.run({ name: 'save_note', args: { text: 'Opens at 7', reason: 'r' } }, 'in1');
    const b = await d.run(
      { name: 'save_note', args: { reason: 'again', text: 'Opens at 7' } },
      'in1',
    );
    const c = await d.run({ name: 'save_note', args: { text: 'Opens at 7', reason: 'r' } }, 'in2');
    expect([a.text, b.duplicate, c.duplicate, handled]).toEqual([
      'saved Opens at 7',
      true,
      undefined,
      2,
    ]);
    const bad = await d.run({ name: 'save_note', args: { text: 'x' } }, 'in3');
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Invalid arguments/);
    const hidden = await d.run(
      { name: 'save_note', args: { text: 'ok', reason: 'r' } },
      'in4',
      new Set(),
    );
    expect(hidden.text).toMatch(/isn't available/);
    const pic = await d.run({ name: 'look_at_screen', args: { reason: 'r' } }, 'in5');
    expect(pic.text).toBe('[a picture, not shown to this host]');
    const events = traceOf(trace.path);
    const calls = events.filter((e) => e.type === 'tool.call');
    expect((calls[0]!.data as { name: string }).name).toBe('mcp__host__save_note');
    expect(events.filter((e) => e.type === 'tool.result')).toHaveLength(calls.length);
    expect(events.some((e) => e.type === 'host.duplicate')).toBe(true);
    expect(events.filter((e) => e.type === 'permission').length).toBeGreaterThan(0);
    expect(argsKey('x', { b: 1, a: [2, { d: 1, c: 2 }], reason: 'z' })).toBe(
      'x:{"a":[2,{"c":2,"d":1}],"b":1}',
    );
  });

  it('declares each tool as plain JSON Schema', () => {
    const s = jsonSchema({ text: z.string().describe('the words'), n: z.number().optional() });
    expect(s).toMatchObject({
      type: 'object',
      properties: { text: { type: 'string', description: 'the words' } },
      required: ['text'],
    });
    expect(s.$schema).toBeUndefined();
  });
});

describe('Gemini helpers', () => {
  it('never lets the key through an error', () => {
    const key = 'AIzaSyTESTKEY0123456789abcdefghijk';
    const e = httpError(
      429,
      `{"error":{"message":"Quota exceeded for metric: generate_requests_per_day, key=${key}","details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier","quotaValue":"20"}]}}`,
      key,
    );
    expect(e.kind).toBe('rate');
    expect(e.message).not.toContain(key);
    expect(e.quota).toBe('GenerateRequestsPerDayPerProjectPerModel-FreeTier=20');
    expect(scrub(`url?key=${key}&x=AIzaSyOTHERKEY9999999999999999999`, key)).toBe(
      'url?key=<key>&x=<key>',
    );
  });

  it('paces to a per-minute limit without waiting when there is room', async () => {
    let now = 0;
    const slept: number[] = [];
    const l = new RateLimiter(
      2,
      () => now,
      async (ms) => {
        slept.push(ms);
        now += ms;
      },
    );
    expect(await l.take()).toBe(0);
    expect(await l.take()).toBe(0);
    now = 1000;
    const waited = await l.take();
    expect(waited).toBeGreaterThan(58_000);
    expect(slept.length).toBe(1);
  });

  it('trims history at a plain message, keeping the first (the context)', () => {
    const u = (t: string): GeminiContent => ({ role: 'user', parts: [{ text: t }] });
    const m = (t: string): GeminiContent => ({ role: 'model', parts: [{ text: t }] });
    const call: GeminiContent = {
      role: 'model',
      parts: [{ functionCall: { name: 'x', args: {} } }],
    };
    const resp: GeminiContent = {
      role: 'user',
      parts: [{ functionResponse: { name: 'x', response: { result: 'ok' } } }],
    };
    const all = [u('CONTEXT'), m('a'.repeat(500)), u('b'), call, resp, m('c'), u('d'), m('e')];
    const t = trimHistory(all, 120);
    expect(t[0]!.parts[0]!.text).toBe('CONTEXT');
    expect(t[0]!.parts.at(-1)!.text).toBe('d');
    expect(t.slice(1)).toEqual([m('e')]);
    expect(trimHistory(all, 10_000)).toBe(all);
  });

  it('hands Claude the meeting so far, what was done, and the line waiting', () => {
    const brief = handoverBrief({
      from: 'gemini-text',
      reason: 'timeout: no words',
      transcript: ['[L1] You: Hi', 'Host: Hello.'],
      actions: [
        {
          input: 'msg_1',
          provider: 'gemini-text',
          name: 'capture_feedback',
          args: { text: 'Headline too long' },
          key: 'k',
          isError: false,
          text: 'Recorded fb_1',
          at: '',
        },
      ],
      unanswered: [
        {
          id: 'msg_2',
          source: 'user',
          prefix: '',
          body: 'Is there a cheaper supplier?',
          sdk: {} as SDKUserMessage,
        },
      ],
      alreadySaid: 'Good question.',
    });
    expect(brief).toContain('taking over hosting this meeting');
    expect(brief).toContain('[L1] You: Hi');
    expect(brief).toContain('capture_feedback {"text":"Headline too long"} → Recorded fb_1');
    expect(brief).toContain('user: Is there a cheaper supplier?');
    expect(brief).toContain('"Good question."');
  });
});

describe('the one nudge reaches the host (ADR-102)', () => {
  it('as an app note, not a line of the person’s, and the meeting goes on', async () => {
    const store = await loop('nudged', false);
    sdk.prompts = [];
    sdk.replies = ['What do you want to learn?', 'For example, a language?', 'Got it.'];
    sdk.calls = [];
    class Quiet extends Person {
      private first = true;
      override async nextTurn(): Promise<UserTurn | null> {
        if (this.first) {
          this.first = false;
          return {
            text: '',
            lineId: '',
            nudge: { quietMs: 20_000, asked: 'What do you want to learn?' },
          };
        }
        return super.nextTurn();
      }
    }
    const person = new Quiet(['Spanish.']);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
    });
    expect(sdk.prompts.some((p) => p.includes('has said nothing for 20 seconds'))).toBe(true);
    expect(sdk.prompts.some((p) => p.includes('Spanish.'))).toBe(true);
    const events = traceOf(m.tracePath);
    expect(events.find((e) => e.type === 'meeting.nudge')?.data).toMatchObject({
      kind: 'question',
      quiet_ms: 20_000,
      asked: 'What do you want to learn?',
    });
    const theirs = events.filter(
      (e) => e.type === 'transcript.line' && (e.data as { speaker: string }).speaker === 'person',
    );
    expect(theirs.map((e) => (e.data as { text: string }).text)).toEqual(['Spanish.']);
  }, 30_000);
});

describe('a meeting hosted by Gemini text (fake network)', () => {
  it('streams its words to the channel and runs the tools, on a test loop only', async () => {
    const store = await loop('gemini-ok', true);
    const g = fakeGemini([
      { parts: [{ text: 'Hello Jo. ' }, { text: "Let's begin." }] },
      {
        parts: [
          {
            functionCall: { name: 'save_note', args: { text: 'Opens at 7', reason: 'they said' } },
          },
        ],
      },
      { parts: [{ text: 'Noted.' }] },
    ]);
    const provider = new GeminiTextProvider({ fetch: g.fetchImpl, key: async () => 'AIzaFAKE' });
    const person = new Person(['We open at 7, note that.']);
    const sayEvents: string[] = [];
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
      hostProvider: provider,
      onHostEvent: (e) => sayEvents.push(e.type),
    });
    expect(m.outcome.isError).toBe(false);
    expect(person.said).toEqual(['~Hello Jo.', "Hello Jo. Let's begin.", 'Noted.']);
    expect(store.notes().map((n) => n.text)).toContain('Opens at 7');
    const events = traceOf(m.tracePath);
    expect(events[0]).toMatchObject({ type: 'run.start', data: { provider: 'gemini-text' } });
    const timing = events.filter((e) => e.type === 'turn.timing');
    expect(timing).toHaveLength(1);
    expect(timing[0]!.data).toMatchObject({
      provider: 'gemini-text',
      tool_first: true,
      line_id: 'L1',
    });
    expect(events.filter((e) => e.type === 'host.request')).toHaveLength(3);
    // Nothing from the person's brain or other loops reached Gemini.
    const sent = JSON.stringify(g.bodies);
    expect(sent).not.toContain(SECRET);
    expect(sent).toContain('A made-up bakery.');
    expect(g.bodies[0]!.tools).toBeDefined();
    const names = (
      g.bodies[0]!.tools as { functionDeclarations: { name: string }[] }[]
    )[0]!.functionDeclarations.map((d) => d.name);
    expect(names).toContain('show_segment');
    expect(names).not.toContain('look_at_screen');
  }, 30_000);

  it('is refused on a loop that is not a test loop: Claude hosts, Gemini is never called', async () => {
    const store = await loop('gemini-refused', false);
    const g = fakeGemini([]);
    sdk.prompts = [];
    sdk.replies = ['Claude here.'];
    sdk.calls = [];
    const person = new Person([]);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
      hostProvider: new GeminiTextProvider({ fetch: g.fetchImpl, key: async () => 'k' }),
    });
    expect(g.bodies).toHaveLength(0);
    const events = traceOf(m.tracePath);
    expect(events[0]).toMatchObject({ type: 'run.start', data: { provider: 'claude' } });
    expect(events.find((e) => e.type === 'host.refused')?.data).toMatchObject({
      asked: 'gemini-text',
      reason: expect.stringContaining('not a test loop'),
    });
    // Claude sees the person's brain as always.
    expect(sdk.prompts.join('\n')).toContain(SECRET);
  }, 30_000);

  it('hands the meeting to Claude after two failures, with its state and what was done', async () => {
    const store = await loop('gemini-fallback', true);
    const g = fakeGemini([
      { parts: [{ text: 'Hi Jo.' }] },
      // The person's line: a tool runs, then the next request fails twice.
      {
        parts: [
          {
            functionCall: { name: 'save_note', args: { text: 'Opens at 7', reason: 'they said' } },
          },
        ],
      },
      { status: 503 },
      { hang: true },
    ]);
    sdk.prompts = [];
    sdk.replies = ['Noted that. What next?'];
    // Claude makes the same call Gemini already made: it isn't run twice.
    sdk.calls = [[{ name: 'save_note', input: { text: 'Opens at 7', reason: 'they said it' } }]];
    const provider = new GeminiTextProvider({
      fetch: g.fetchImpl,
      key: async () => 'AIzaFAKE',
      retryDelayMs: 1,
    });
    const person = new Person(['We open at 7, note that.']);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
      hostProvider: provider,
      noOutputMs: 200,
    });
    expect(provider.failures).toBe(2);
    const events = traceOf(m.tracePath);
    const fb = events.find((e) => e.type === 'host.fallback');
    expect(fb?.data).toMatchObject({ from: 'gemini-text', to: 'claude', failures: 2, actions: 1 });
    expect(person.notes).toContain('Claude is hosting the rest of this meeting.');
    expect(person.said).toContain('Noted that. What next?');
    // Claude's first message: the state, the transcript, what was done, the line waiting.
    const brief = sdk.prompts[0]!;
    expect(brief).toContain('<meeting-state>');
    expect(brief).toContain('[L1] You: We open at 7, note that.');
    expect(brief).toContain('save_note {"text":"Opens at 7","reason":"they said"}');
    expect(brief).toContain('user: We open at 7, note that.');
    expect(brief).toContain(SECRET); // Claude gets the full context back
    // One note, not two.
    expect(store.notes().filter((n) => n.text === 'Opens at 7')).toHaveLength(1);
    expect(events.some((e) => e.type === 'host.duplicate')).toBe(true);
    // Two runs in one trace: Gemini's (ended in a fallback) and Claude's.
    const starts = events
      .filter((e) => e.type === 'run.start')
      .map((e) => (e.data as { provider: string }).provider);
    expect(starts).toEqual(['gemini-text', 'claude']);
    const timing = events
      .filter((e) => e.type === 'turn.timing')
      .map((e) => (e.data as { provider: string }).provider);
    expect(timing).toEqual(['claude']);
    // inloop host-report names the provider and the fallback.
    const report = meetingReport('gemini-fallback', events)!;
    expect(report).toMatchObject({
      provider: 'gemini-text',
      host: 'gemini-3.5-flash-lite',
      fallbacks: 1,
      answeredBy: { claude: 1 },
    });
    const table = formatHostReport([report]);
    expect(table).toContain('gemini-text · gemini-3.5-flash-lite → claude');
    expect(table).toContain('gemini-text failed and Claude hosted the rest (1 turn(s) claude)');
  }, 30_000);
});

/** A Gemini Live socket that answers every turn with a line of words and a little audio. */
class FakeLive {
  static sent: Record<string, unknown>[] = [];
  binaryType = 'arraybuffer';
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number; reason: string }) => void;
  onerror?: () => void;
  constructor(_url: string) {
    setTimeout(() => this.onopen?.(), 1);
  }
  private reply(o: unknown) {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(o) }), 2);
  }
  send(raw: string) {
    const m = JSON.parse(raw) as Record<string, unknown>;
    FakeLive.sent.push(m);
    if (m.setup) this.reply({ setupComplete: {} });
    const cc = m.clientContent as { turnComplete?: boolean } | undefined;
    const ri = m.realtimeInput as { activityEnd?: unknown } | undefined;
    if (cc?.turnComplete || ri?.activityEnd) {
      this.reply({ serverContent: { outputTranscription: { text: 'Hello from Live.' } } });
      this.reply({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
      this.reply({
        serverContent: { turnComplete: true },
        usageMetadata: { promptTokenCount: 50 },
      });
    }
  }
  close() {
    this.onclose?.({ code: 1000, reason: '' });
  }
}

describe('a bench meeting hosted by Gemini Live (fake socket)', () => {
  it('sends the line as speech with our own end of speech, and times its first audio', async () => {
    const { GeminiLiveProvider } = await import('../src/core/meeting/providers/gemini-live.js');
    const store = await loop('gemini-live', true);
    FakeLive.sent = [];
    const provider = new GeminiLiveProvider({
      key: async () => 'AIzaLIVEFAKE',
      input: 'audio',
      speech: async () => Buffer.alloc(6400),
      WebSocketImpl: FakeLive as unknown as typeof WebSocket,
    });
    const person = new Person(['Hi there.']);
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
      hostProvider: provider,
    });
    expect(m.outcome.isError).toBe(false);
    expect(person.said).toContain('Hello from Live.');
    const setup = FakeLive.sent.find((x) => x.setup)!.setup as Record<string, unknown>;
    // Our end of speech, never Gemini's voice detection.
    expect(setup.realtimeInputConfig).toEqual({ automaticActivityDetection: { disabled: true } });
    const kinds = FakeLive.sent.map((x) => Object.keys((x.realtimeInput as object) ?? {})[0]);
    expect(kinds).toContain('activityStart');
    expect(kinds).toContain('activityEnd');
    const spoken = provider.turns.find((t) => t.speechMs !== undefined)!;
    expect(spoken.early).toBe(false);
    expect(spoken.firstAudioAt! - spoken.endAt).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(FakeLive.sent)).not.toContain(SECRET);
    expect(traceOf(m.tracePath)[0]).toMatchObject({ data: { provider: 'gemini-live' } });
  }, 30_000);
});
