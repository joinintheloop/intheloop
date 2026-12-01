import { readFileSync } from 'node:fs';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import type { Captured, Channel, UserTurn } from '../src/core/meeting/channels.js';
import type { MeetingPosition } from '../src/core/meeting/position.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { tmp } from './helpers.js';

/**
 * B27: when the host's stage move is refused because the person already clicked Next, the tool
 * tells the host to end its reply, but a model may still add a line ("Sorry, I couldn't show
 * that."). The app drops the rest of that reply itself; the words before the tool are still said,
 * and the next reply is said as usual.
 */

type Step = SDKMessage | { call: string; input: unknown };
const sdk = vi.hoisted(() => ({ scripts: [] as unknown[][] }));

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
        for await (const _m of prompt) {
          for (const step of (sdk.scripts[i++] ?? [result()]) as Step[]) {
            if ('call' in step) {
              // The real host tool, through its MCP server, as the SDK would run it.
              const server = options.mcpServers.host as unknown as {
                instance: {
                  _registeredTools: Record<string, { handler: (a: unknown) => unknown }>;
                };
              };
              await server.instance._registeredTools[step.call]!.handler(step.input);
              continue;
            }
            yield step;
          }
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, close: () => {} });
    },
  };
});

const base = { session_id: 'sess_test', uuid: '00000000-0000-0000-0000-000000000000' };
const assistant = (...content: unknown[]) =>
  ({
    ...base,
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg', role: 'assistant', model: 'claude-haiku-5-5', content },
  }) as unknown as SDKMessage;
const text = (t: string) => ({ type: 'text', text: t });
const toolUse = (id: string, name: string, input: unknown) => ({
  type: 'tool_use',
  id,
  name,
  input,
});
const toolResult = (id: string, t: string) =>
  ({
    ...base,
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: t }] }],
    },
  }) as unknown as SDKMessage;
function result() {
  return {
    ...base,
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    total_cost_usd: 0.01,
    num_turns: 1,
    duration_ms: 10,
    duration_api_ms: 10,
    permission_denials: [],
    usage: { input_tokens: 100, output_tokens: 20 },
    modelUsage: {},
  } as unknown as SDKMessage;
}

/** A person who has already clicked Next: every host move is refused while `floor` is set. */
class Person implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly simulated = true;
  said: string[] = [];
  floor = false;
  private n = 0;
  constructor(private turns: string[]) {}
  follow(position: MeetingPosition) {
    position.setGuard(() => !this.floor);
  }
  async nextTurn(): Promise<UserTurn | null> {
    const t = this.turns.shift();
    return t === undefined ? null : { text: t, lineId: `L${++this.n}` };
  }
  async say(t: string, opts?: { rest?: string }) {
    this.said.push(opts?.rest ?? t);
  }
  async show() {}
  asked = 0;
  async choose(): Promise<Captured<{ optionId: string }>> {
    this.asked++;
    return { ok: false, error: 'no choice' };
  }
  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    return { ok: false, error: 'no answer' };
  }
  async rate() {
    return null;
  }
  note() {}
}

let prevHome: string | undefined;
beforeAll(() => {
  prevHome = process.env.INLOOP_HOME;
  process.env.INLOOP_HOME = tmp('inloop-movedon-home-');
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = prevHome;
});

const ask = {
  question: 'Which loaf goes first?',
  options: [
    { id: 'rye', label: 'Rye' },
    { id: 'white', label: 'White' },
  ],
  reason: 'they asked',
};
const show = { item: { kind: 'text', title: 'Menu', body: 'Bread' }, reason: 'they asked' };

describe('a reply whose stage move was refused', () => {
  it('ends silently after the refused move, and the next reply is said', async () => {
    const person = new Person(['Show me the menu.', 'What next?']);
    sdk.scripts = [
      [assistant(text('Welcome.')), result()],
      [
        assistant(text('Here is the menu.'), toolUse('tu_1', 'mcp__host__show_on_stage', show)),
        { call: 'show_on_stage', input: show },
        toolResult('tu_1', 'Not shown.'),
        assistant(
          text("Sorry, I couldn't put that up. Shall I try again?"),
          toolUse('tu_2', 'mcp__host__ask_decision', ask),
        ),
        // A card after the refusal isn't asked either (Codex review).
        { call: 'ask_decision', input: ask },
        toolResult('tu_2', 'Not shown.'),
        result(),
      ],
      [assistant(text('Next we look at prices.')), result()],
    ];
    // They clicked Next while the host was writing: its move is refused.
    const nextTurn = person.nextTurn.bind(person);
    person.nextTurn = async () => {
      const t = await nextTurn();
      person.floor = t?.text === 'Show me the menu.';
      return t;
    };
    const home = tmp('inloop-movedon-');
    const store = await createProject('moved-on', home, { description: 'A test bakery site.' });
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
    });
    expect(m.outcome.isError).toBe(false);
    expect(person.asked).toBe(0);
    expect(person.said).toEqual(['Welcome.', 'Here is the menu.', 'Next we look at prices.']);
    const events = readFileSync(m.tracePath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as TraceEvent);
    const unsaid = events
      .filter((e) => e.type === 'host.unsaid')
      .flatMap((e) => (e.data as { sentences: { text: string; why: string }[] }).sentences);
    expect(unsaid).toEqual([
      { text: "Sorry, I couldn't put that up.", why: 'moved_on' },
      { text: 'Shall I try again?', why: 'moved_on' },
    ]);
  });
});
