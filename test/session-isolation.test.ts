import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBuilder } from '../src/core/builder/builder.js';
import { ConfigSchema } from '../src/core/config.js';
import { writeMeetingPlan } from '../src/core/meeting/presenter.js';
import { createProject } from '../src/core/project/scaffold.js';
import { ClaudeAgentRuntime } from '../src/core/runtime/claude.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tmp } from './helpers.js';

/**
 * No session reads or writes Claude Code's own memory for the folder (#303, ADR-005). The runtime
 * is where every role's session starts, so the switch is checked there, on what the SDK is given.
 */
const sdk = vi.hoisted(() => ({ calls: [] as Options[], refuse: '' }));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return {
    ...orig,
    query: ({ options }: { options: Options }) => {
      sdk.calls.push(options);
      return answer(sdk.refuse === options.model);
    },
  };
});

async function* answer(refused: boolean): AsyncGenerator<SDKMessage> {
  yield {
    type: 'result',
    subtype: 'success',
    is_error: refused,
    result: refused ? "There's an issue with the selected model (x)." : 'NO_COMMIT: nothing to do',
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
    modelUsage: {},
  } as unknown as SDKMessage;
}

const run = (options: Options) =>
  new ClaudeAgentRuntime().run({
    trace: new TraceWriter({ dir: tmp(), runId: 'run_test', role: 'host' }),
    prompt: 'hi',
    options,
    meta: { model: options.model ?? 'm', authMode: 'inherit-local-cli' },
  });

function expectMemoryOff(o: Options | undefined) {
  expect(o?.settings).toMatchObject({ autoMemoryEnabled: false, disableClaudeAiConnectors: true });
  expect(o?.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
}

beforeEach(() => {
  sdk.calls = [];
  sdk.refuse = '';
});
afterEach(() => vi.unstubAllEnvs());

describe("Claude Code's own memory stays out of every session", () => {
  it('for a role with no settings or env of its own, which keeps the rest of the environment', async () => {
    vi.stubEnv('INLOOP_TEST_MARK', 'kept');
    await run({ model: 'm' });
    expectMemoryOff(sdk.calls[0]);
    expect(sdk.calls[0]?.env?.INLOOP_TEST_MARK).toBe('kept');
  });

  it('for a role with its own settings and env, which it keeps', async () => {
    await run({ model: 'm', settings: { includeGitInstructions: false }, env: { A: 'b' } });
    expectMemoryOff(sdk.calls[0]);
    expect(sdk.calls[0]?.settings).toMatchObject({ includeGitInstructions: false });
    expect(sdk.calls[0]?.env).toEqual({ A: 'b', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  });

  it("when the person's shell forces auto memory on", async () => {
    vi.stubEnv('CLAUDE_CODE_DISABLE_AUTO_MEMORY', '0');
    await run({ model: 'm', env: { ...process.env } });
    expectMemoryOff(sdk.calls[0]);
  });

  it('when the session starts over on the fallback model', async () => {
    sdk.refuse = 'm';
    await run({ model: 'm', fallbackModel: 'n' });
    expect(sdk.calls.map((c) => c.model)).toEqual(['m', 'n']);
    expectMemoryOff(sdk.calls[1]);
  });

  it('for a build, an edit during a meeting, and planning the next meeting', async () => {
    const store = await createProject('shop', tmp());
    const config = ConfigSchema.parse({});
    await runBuilder(store, config, { kind: 'build' });
    await runBuilder(store, config, { kind: 'live_edit', instruction: 'Make the name bigger' });
    store.addQuestion('Do you have a logo?', 'builder');
    store.upsertMeeting({ id: 'mtg_a', mode: 'live', status: 'held', agenda: [] });
    await writeMeetingPlan(store, config);
    expect(sdk.calls).toHaveLength(3);
    for (const o of sdk.calls) expectMemoryOff(o);
  });

  it('and no role starts a session any other way', () => {
    // The connector session runs no model turn (ADR-022), so it has nothing to remember.
    const callers = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) =>
        /import\s*\{[^}]*\bquery\b[^}]*\}\s*from '@anthropic-ai\/claude-agent-sdk'/.test(
          readFileSync(join('src', f), 'utf8'),
        ),
      );
    expect(callers.sort()).toEqual(['core/connectors/session.ts', 'core/runtime/claude.ts']);
  });
});
