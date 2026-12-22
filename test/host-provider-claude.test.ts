import { readFileSync } from 'node:fs';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import type { Captured, Channel, UserTurn } from '../src/core/meeting/channels.js';
import { prepareMeeting } from '../src/core/meeting/prepare.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { allTasks } from '../src/core/project/plan.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { tmp } from './helpers.js';

/**
 * The Claude host behind the provider seam (ADR-097) behaves exactly as it did before the seam:
 * the same SDK messages give the same words to the channel, in the same order and split, and the
 * same trace. The expected output below was recorded from session.ts before the cut-over and
 * hasn't been edited since.
 */

const sdk = vi.hoisted(() => ({
  scripts: [] as unknown[][],
  prompts: [] as string[],
  options: [] as Record<string, unknown>[],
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
      options: Record<string, unknown>;
    }) => {
      sdk.options.push(options);
      async function* run() {
        let i = 0;
        for await (const m of prompt) {
          const c = m.message.content;
          sdk.prompts.push(typeof c === 'string' ? c : JSON.stringify(c));
          for (const msg of sdk.scripts[i++] ?? [result(0)]) yield msg as SDKMessage;
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, close: () => {} });
    },
  };
});

const base = { session_id: 'sess_test', uuid: '00000000-0000-0000-0000-000000000000' };
const blockStart = (index = 0) => ({
  ...base,
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
});
const delta = (text: string, index = 0) => ({
  ...base,
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
});
const assistant = (...content: unknown[]) => ({
  ...base,
  type: 'assistant',
  parent_tool_use_id: null,
  message: { id: 'msg', role: 'assistant', model: 'claude-haiku-5-5', content },
});
const text = (t: string) => ({ type: 'text', text: t });
const toolUse = (id: string, name: string, input: unknown) => ({
  type: 'tool_use',
  id,
  name,
  input,
});
function result(cost: number) {
  return {
    ...base,
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    total_cost_usd: cost,
    num_turns: 1,
    duration_ms: 10,
    duration_api_ms: 10,
    permission_denials: [],
    usage: { input_tokens: 100, output_tokens: 20 },
    modelUsage: {},
  };
}

/** A person who says their lines in order and records everything the meeting says to them. */
class Recorder implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly simulated = true;
  out: unknown[] = [];
  private n = 0;
  constructor(private turns: string[]) {}
  async nextTurn(): Promise<UserTurn | null> {
    const t = this.turns.shift();
    return t === undefined ? null : { text: t, lineId: `L${++this.n}` };
  }
  async say(t: string, opts?: { rest?: string }) {
    this.out.push(opts ? ['say', t, opts] : ['say', t]);
  }
  sayAhead(sentence: string) {
    this.out.push(['ahead', sentence]);
  }
  hostResponse() {
    this.out.push(['response']);
  }
  async show() {}
  async choose(): Promise<Captured<{ optionId: string }>> {
    return { ok: false, error: 'no choice' };
  }
  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    return { ok: false, error: 'no answer' };
  }
  async rate() {
    return null;
  }
  note(t: string) {
    this.out.push(['note', t]);
  }
}

const KEEP = new Set(['assistant.text', 'transcript.line', 'host.unsaid', 'turn.end', 'tool.call']);
function shape(events: TraceEvent[]) {
  return events
    .filter((e) => KEEP.has(e.type))
    .map((e) => {
      const d = { ...(e.data as Record<string, unknown>) };
      delete d.tool_use_id;
      return [e.type, d];
    });
}

let prevHome: string | undefined;
beforeAll(() => {
  prevHome = process.env.INLOOP_HOME;
  process.env.INLOOP_HOME = tmp('inloop-provider-home-');
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = prevHome;
});

describe('the Claude host provider', () => {
  it('says and records exactly what it did before the provider seam', async () => {
    sdk.scripts = [
      // The meeting opens: streamed in three pieces, then the finished message.
      [
        blockStart(),
        delta('Welcome. '),
        delta("Let's look at "),
        delta('the plan today.'),
        assistant(text("Welcome. Let's look at the plan today.")),
        result(0.01),
      ],
      // Streamed words, a tool call, then a second message that repeats a sentence.
      [
        blockStart(),
        delta("Sure thing. I'll note that."),
        assistant(
          text("Sure thing. I'll note that."),
          toolUse('tu_1', 'mcp__host__save_note', { text: 'Opens at 7', reason: 'they said' }),
        ),
        assistant(text('Sure thing. Anything else?')),
        result(0.02),
      ],
      // Two text blocks, nothing streamed.
      [assistant(text('First part.'), text('Second part.')), result(0.03)],
      // The finished text continues past what streamed.
      [
        blockStart(),
        delta('Alpha one. Beta'),
        assistant(text('Alpha one. Beta two. Gamma three.')),
        result(0.04),
      ],
    ];
    sdk.prompts = [];
    sdk.options = [];
    const home = tmp('inloop-provider-');
    const store = await createProject('provider-golden', home, {
      description: 'A test bakery site.',
    });
    const person = new Recorder(['Hi there.', 'Can you note that we open at 7?', 'Go on.']);
    const config = ConfigSchema.parse({});
    const m = await runMeeting(store, config, person, { liveEdits: false, jobs: null });
    expect(m.outcome.isError).toBe(false);
    expect(person.out).toMatchInlineSnapshot(`
      [
        [
          "response",
        ],
        [
          "ahead",
          "Welcome.",
        ],
        [
          "say",
          "Welcome. Let's look at the plan today.",
          {
            "rest": "Let's look at the plan today.",
          },
        ],
        [
          "response",
        ],
        [
          "ahead",
          "Sure thing.",
        ],
        [
          "say",
          "Sure thing. I'll note that.",
          {
            "rest": "I'll note that.",
          },
        ],
        [
          "say",
          "Anything else?",
        ],
        [
          "response",
        ],
        [
          "say",
          "First part.
      Second part.",
        ],
        [
          "response",
        ],
        [
          "ahead",
          "Alpha one.",
        ],
        [
          "say",
          "Alpha one. Beta two. Gamma three.",
          {
            "rest": "Beta two. Gamma three.",
          },
        ],
      ]
    `);
    const events = readFileSync(m.tracePath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as TraceEvent);
    expect(shape(events)).toMatchInlineSnapshot(`
      [
        [
          "assistant.text",
          {
            "text": "Welcome. Let's look at the plan today.",
          },
        ],
        [
          "turn.end",
          {
            "num_turns": 1,
            "total_cost_usd": 0.01,
            "usage": {
              "input_tokens": 100,
              "output_tokens": 20,
            },
          },
        ],
        [
          "transcript.line",
          {
            "line_id": "L1",
            "speaker": "person",
            "text": "Hi there.",
          },
        ],
        [
          "assistant.text",
          {
            "text": "Sure thing. I'll note that.",
          },
        ],
        [
          "tool.call",
          {
            "input": {
              "reason": "they said",
              "text": "Opens at 7",
            },
            "name": "mcp__host__save_note",
            "reason": "they said",
            "reason_source": "arg",
          },
        ],
        [
          "host.unsaid",
          {
            "sentences": [
              {
                "text": "Sure thing.",
                "why": "repeat",
              },
            ],
          },
        ],
        [
          "assistant.text",
          {
            "text": "Sure thing. Anything else?",
          },
        ],
        [
          "turn.end",
          {
            "num_turns": 1,
            "total_cost_usd": 0.02,
            "usage": {
              "input_tokens": 100,
              "output_tokens": 20,
            },
          },
        ],
        [
          "transcript.line",
          {
            "line_id": "L2",
            "speaker": "person",
            "text": "Can you note that we open at 7?",
          },
        ],
        [
          "assistant.text",
          {
            "text": "First part.",
          },
        ],
        [
          "assistant.text",
          {
            "text": "Second part.",
          },
        ],
        [
          "turn.end",
          {
            "num_turns": 1,
            "total_cost_usd": 0.03,
            "usage": {
              "input_tokens": 100,
              "output_tokens": 20,
            },
          },
        ],
        [
          "transcript.line",
          {
            "line_id": "L3",
            "speaker": "person",
            "text": "Go on.",
          },
        ],
        [
          "assistant.text",
          {
            "text": "Alpha one. Beta two. Gamma three.",
          },
        ],
        [
          "turn.end",
          {
            "num_turns": 1,
            "total_cost_usd": 0.04,
            "usage": {
              "input_tokens": 100,
              "output_tokens": 20,
            },
          },
        ],
      ]
    `);
    expect(events[0]?.type).toBe('run.start');
    expect(sdk.prompts).toHaveLength(4);
    // The options the SDK was started with.
    const o = sdk.options[0]!;
    expect(o.model).toBe('claude-haiku-5-5');
    expect(o.allowedTools).toEqual(['mcp__host__*']);
    // A host tool called by its bare name reaches the tool, not "No such tool" (ADR-100).
    const aliases = o.toolAliases as Record<string, string>;
    expect(aliases).toMatchObject({
      advance_phase: 'mcp__host__advance_phase',
      save_note: 'mcp__host__save_note',
      schedule_meeting: 'mcp__host__schedule_meeting',
    });
    expect(Object.entries(aliases).every(([k, v]) => v === `mcp__host__${k}`)).toBe(true);
    expect(o.permissionMode).toBe('dontAsk');
    // No second copy of the meeting in ~/.claude/projects (README, privacy page).
    expect(o.persistSession).toBe(false);
    // Nor Claude Code's own memory for the folder, read or written (#303).
    expect(o.settings).toMatchObject({ autoMemoryEnabled: false });
    expect(o.includePartialMessages).toBe(true);
    expect(Object.keys(o.mcpServers as object)).toEqual(['host']);
  }, 30_000);

  it("stops the meeting with the reason when Claude Code reports a failed request, and never says it as Claude's line", async () => {
    sdk.scripts = [
      [assistant(text('Welcome. What shall we look at?')), result(0.01)],
      // The plan's limit: Claude Code answers with its own message, marked as an error.
      [
        {
          ...assistant(text("You've hit your usage limit. It resets at 3pm.")),
          error: 'rate_limit',
        },
        { ...result(0.01), is_error: true },
      ],
    ];
    const home = process.env.INLOOP_HOME!;
    const store = await createProject('limit-loop', home);
    const config = ConfigSchema.parse({});
    const person = new Recorder(['Show me the header.', 'Hello?']);
    const m = await runMeeting(store, config, person, { liveEdits: false, jobs: null });
    expect(m.hostFailed).toMatch(/^rate_limit: You've hit your usage limit/);
    const said = person.out
      .filter((o) => (o as string[])[0] === 'say')
      .map((o) => (o as string[])[1]);
    expect(said).toEqual(['Welcome. What shall we look at?']);
    // It was the first meeting and there's no plan yet, so the next Join is the first meeting
    // again, not a regular one with nothing to show.
    expect(store.meetings().at(-1)).toMatchObject({ status: 'held', kickoff_unfinished: true });
    expect((await prepareMeeting(store, 'mtg_again')).kind).toBe('onboarding');
  }, 30_000);

  it('leaves a first version to build when they say goodbye before the plan', async () => {
    sdk.scripts = [
      [assistant(text('Welcome. What are we making?')), result(0.01)],
      [assistant(text('Lovely. See you tomorrow.')), result(0.01)],
    ];
    const store = await createProject('early-bye', process.env.INLOOP_HOME!);
    store.saveCharter({ what: 'A page for a sauna on a raft.' });
    const person = new Recorder(['Four skies, please. Bye!']);
    await runMeeting(store, ConfigSchema.parse({}), person, { liveEdits: false, jobs: null });
    expect(store.meetings().at(-1)?.kickoff_unfinished).toBeUndefined();
    expect(allTasks(store.readPlan())[0]?.text).toContain('A page for a sauna on a raft.');
  }, 30_000);
});
