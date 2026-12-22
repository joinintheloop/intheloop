import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runBuilder } from '../src/core/builder/builder.js';
import { ConfigSchema } from '../src/core/config.js';
import { fellBackTo } from '../src/core/evals/runner.js';
import { createProject } from '../src/core/project/scaffold.js';
import { modelRefused } from '../src/core/runtime/claude.js';
import { readTrace } from '../src/core/trace/reader.js';
import { modelsOf } from '../src/core/usage.js';
import { tmp } from './helpers.js';

/**
 * Builds run on Opus 5.6, and on Opus 5.5 for a person who can't have it (ADR-151). The texts are
 * Claude Code's own, from code.claude.com/docs/en/errors and a probe against a fake API.
 */
const REFUSALS = [
  "There's an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it.",
  'API Error: 400 In order to access this model, your organization or workspace must have data retention enabled.',
  "API Error: 400 Claude Code 2.1.300 does not support this model; version 2.1.354 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.",
  'Model "claude-opus-5-6" is restricted by your organization\'s settings.',
  "Model 'claude-opus-5-6' is not available. Your organization restricts model selection.",
  'Model "claude-opus-5-6" isn’t available. Switch to another model.',
  'API Error: 403 Your organization does not have access to claude-opus-5-6.',
];

type Reply = { error: string; afterWork?: boolean } | 'ok';
const sdk = vi.hoisted(() => ({
  calls: [] as Options[],
  reply: (_model: string): unknown => 'ok',
}));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...orig,
    query: ({ options }: { options: Options }) => {
      sdk.calls.push(options);
      return answer(options, sdk.reply(options.model ?? '') as Reply);
    },
  };
});

async function* answer(o: Options, reply: Reply): AsyncGenerator<SDKMessage> {
  const failed = reply !== 'ok';
  const said = (text: string, error?: string) =>
    ({
      type: 'assistant',
      message: { model: o.model, content: [{ type: 'text', text }] },
      ...(error && { error }),
    }) as unknown as SDKMessage;
  if (!failed || reply.afterWork) yield said('Working on it.');
  if (failed) yield said(reply.error, 'unknown');
  yield {
    type: 'result',
    subtype: 'success',
    is_error: failed,
    result: failed ? reply.error : 'NO_COMMIT: nothing to do',
    total_cost_usd: 0,
    num_turns: 1,
    session_id: 's',
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    permission_denials: [],
    modelUsage: failed ? {} : { [o.model ?? '']: { inputTokens: 1 } },
  } as unknown as SDKMessage;
  // The SDK throws after an error result.
  if (failed) throw new Error(`Claude Code returned an error result: ${reply.error}`);
}

async function build(config = ConfigSchema.parse({}), abortController?: AbortController) {
  const store = await createProject('shop', tmp());
  const r = await runBuilder(store, config, {
    kind: 'build',
    ...(abortController && { abortController }),
  });
  return { ...r, store, events: readTrace(r.tracePath), models: sdk.calls.map((c) => c.model) };
}

beforeEach(() => {
  sdk.calls = [];
  sdk.reply = () => 'ok';
});

describe('the builder runs on Opus 5.6 (ADR-151)', () => {
  it('by default, with Opus 5.5 behind it', async () => {
    const r = await build();
    expect(r.models).toEqual(['claude-opus-5-6']);
    expect(sdk.calls[0]?.fallbackModel).toBe('claude-opus-5-5');
    expect(r.outcome.isError).toBe(false);
    // An older Claude Code of the person's own can't read these over stdin, and wouldn't start.
    expect(sdk.calls[0]).toMatchObject({ settingsDelivery: 'argv', mcpServersDelivery: 'argv' });
  });

  it("a builder the person chose isn't swapped for another", async () => {
    sdk.reply = () => ({ error: REFUSALS[0] as string });
    const r = await build(ConfigSchema.parse({ models: { builder: 'claude-sonnet-5-5' } }));
    expect(r.models).toEqual(['claude-sonnet-5-5']);
    expect(sdk.calls[0]?.fallbackModel).toBeUndefined();
    expect(r.outcome.isError).toBe(true);
  });

  it.each(REFUSALS)('starts over on Opus 5.5 when Opus 5.6 is refused: %s', async (error) => {
    sdk.reply = (model) => (model === 'claude-opus-5-6' ? { error } : 'ok');
    const r = await build();
    expect(r.models).toEqual(['claude-opus-5-6', 'claude-opus-5-5']);
    expect(r.outcome).toMatchObject({ isError: false, errors: [] });
    // Still one run in the trace, and it says which model did the work.
    expect(r.events.filter((e) => e.type === 'run.start')).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'run.end')).toHaveLength(1);
    expect(modelsOf(r.events)).toEqual(['claude-opus-5-5']);
  });

  it('fails, once, when Opus 5.5 is refused too', async () => {
    sdk.reply = () => ({ error: REFUSALS[1] as string });
    const r = await build();
    expect(r.models).toEqual(['claude-opus-5-6', 'claude-opus-5-5']);
    expect(r.outcome.isError).toBe(true);
  });

  it("doesn't start over once work was done, or when the build was paused", async () => {
    sdk.reply = () => ({ error: REFUSALS[1] as string, afterWork: true });
    expect((await build()).models).toEqual(['claude-opus-5-6']);
    sdk.calls = [];
    const abort = new AbortController();
    sdk.reply = () => {
      abort.abort();
      return { error: REFUSALS[1] };
    };
    expect((await build(undefined, abort)).models).toEqual(['claude-opus-5-6']);
  });

  it.each([
    "You've hit your weekly limit · resets Mon 3pm",
    "You've reached your Opus limit",
    'API Error: 401 Invalid authentication credentials · Please run /login',
    'Credit balance is too low',
    'API Error: 529 Overloaded',
    'API Error: 503 The model service is not available',
    'API Error: 400 prompt is too long',
    '',
  ])('leaves other trouble to the code that handles it: %s', async (error) => {
    expect(modelRefused(error)).toBe(false);
    sdk.reply = () => ({ error });
    const r = await build();
    expect(r.models).toEqual(['claude-opus-5-6']);
    expect(r.outcome.isError).toBe(true);
  });
});

describe('an eval of Opus 5.6', () => {
  it("doesn't count work Opus 5.5 did", async () => {
    const config = ConfigSchema.parse({});
    const fair = await build(config);
    expect(fellBackTo(fair.events, config)).toBeUndefined();
    sdk.reply = (model) => (model === 'claude-opus-5-6' ? { error: REFUSALS[0] as string } : 'ok');
    const r = await build(config);
    expect(fellBackTo(r.events, config)).toBe('claude-opus-5-5');
    // Asked for Opus 5.5 outright: that's the model being measured.
    const older = ConfigSchema.parse({ models: { builder: 'claude-opus-5-5' } });
    expect(fellBackTo(r.events, older)).toBeUndefined();
    // A live edit in a meeting builds too; a host on that model is not a build.
    const as = (role: 'live_edit' | 'host') => r.events.map((e) => ({ ...e, role }));
    expect(fellBackTo(as('live_edit'), config)).toBe('claude-opus-5-5');
    expect(fellBackTo(as('host'), config)).toBeUndefined();
  });
});

describe('the models that answered', () => {
  it('is empty with no finished run', () => {
    expect(modelsOf([])).toEqual([]);
  });
});
