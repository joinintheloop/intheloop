import { readFileSync } from 'node:fs';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import type { Captured, Channel, UserTurn } from '../src/core/meeting/channels.js';
import { runMeeting } from '../src/core/meeting/session.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TraceEvent } from '../src/core/trace/events.js';
import { tmp } from './helpers.js';

/**
 * B24: in a kickoff, a question asked once stands while the person adds to an earlier answer.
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

/** A person in a live meeting who says each line in turn. */
class Person implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly simulated = true;
  said: string[] = [];
  private n = 0;
  constructor(private turns: (string | Omit<UserTurn, 'lineId'>)[]) {}
  async nextTurn(): Promise<UserTurn | null> {
    const t = this.turns.shift();
    if (t === undefined) return null;
    return { ...(typeof t === 'string' ? { text: t } : t), lineId: `L${++this.n}` };
  }
  async say(t: string, opts?: { rest?: string }) {
    this.said.push(opts?.rest ?? t);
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
  note() {}
}

let prevHome: string | undefined;
beforeAll(() => {
  prevHome = process.env.INLOOP_HOME;
  process.env.INLOOP_HOME = tmp('inloop-askonce-home-');
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.INLOOP_HOME;
  else process.env.INLOOP_HOME = prevHome;
});

const reply = (t: string) => [assistant(text(t)), result()];

describe('the kickoff asks a question once (B24)', () => {
  it('folds what they add to an earlier answer in, without asking again', async () => {
    // The Nov 10 kickoff: the person kept adding to the look while the host asked the details
    // question after every addition, talking over it to go on. A question they talked over was
    // still asked: it was on the captions.
    const q = 'Any constraints, dates or budget I should know about?';
    const person = new Person([
      'Visual first, like the New York Times Cooking app.',
      { text: 'Clear and easy to use, showing the ingredients with a link.', cutOff: { rest: q } },
      {
        text: 'And recipes you can adjust, with ingredients added to a shopping list.',
        cutOff: { rest: 'Are there any constraints, dates or a budget I should know about?' },
      },
      'Sorry, what was the question?',
      'No constraints.',
    ]);
    sdk.scripts = [
      reply('Hi. What do you like the look of?'),
      reply(
        'Visual first, like NYT Cooking. Any constraints, dates or budget I should know about?',
      ),
      reply(
        'Clear and easy to use, ingredients linked. Are there any constraints, dates or a budget I should know about?',
      ),
      reply(
        'Recipes you can adjust, ingredients to a list. Any constraints, dates or budget I should know about?',
      ),
      reply('Any constraints, dates or budget I should know about?'),
      reply('No constraints, then. How often should we meet?'),
    ];
    const home = tmp('inloop-askonce-');
    const store = await createProject('ask-once', home, { description: 'A recipe app.' });
    const m = await runMeeting(store, ConfigSchema.parse({}), person, {
      liveEdits: false,
      jobs: null,
    });
    expect(m.outcome.isError).toBe(false);
    expect(person.said).toEqual([
      'Hi. What do you like the look of?',
      'Visual first, like NYT Cooking. Any constraints, dates or budget I should know about?',
      'Clear and easy to use, ingredients linked.',
      'Recipes you can adjust, ingredients to a list.',
      // They asked to hear it again.
      'Any constraints, dates or budget I should know about?',
      'No constraints, then. How often should we meet?',
    ]);
    const unsaid = readFileSync(m.tracePath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as TraceEvent)
      .filter((e) => e.type === 'host.unsaid')
      .flatMap((e) => (e.data as { sentences: { why: string }[] }).sentences.map((s) => s.why));
    expect(unsaid).toEqual(['reasked', 'reasked']);
  });
});
