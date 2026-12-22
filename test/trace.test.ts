import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { authEnv } from '../src/core/auth.js';
import { extractReason, MessageMapper } from '../src/core/runtime/claude.js';
import { eventsOf, lintTrace, readTrace } from '../src/core/trace/reader.js';
import { testTrace } from './helpers.js';

const assistant = (content: unknown[]) =>
  ({ type: 'assistant', message: { content }, parent_tool_use_id: null }) as unknown as SDKMessage;
const toolResult = (id: string, text: string, isError = false) =>
  ({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }],
    },
    parent_tool_use_id: null,
  }) as unknown as SDKMessage;

describe('trace writer', () => {
  it('writes ordered, schema-valid lines', () => {
    const t = testTrace();
    t.emit('assistant.text', { text: 'hi' });
    t.emit('error', { message: 'boom' });
    const events = readTrace(t.path);
    expect(events.map((e) => e.seq)).toEqual([0, 1]);
    expect(events[0]?.run_id).toBe('run_test');
  });

  it('throws on invalid data under test so harness bugs surface', () => {
    const t = testTrace();
    // @ts-expect-error deliberately wrong shape
    expect(() => t.emit('assistant.text', { nope: 1 })).toThrow(/invalid trace event/);
  });
});

describe('message mapper', () => {
  it('turns tool calls into events with reasons, results and latency', () => {
    const t = testTrace();
    const m = new MessageMapper(t);
    m.map(
      assistant([
        { type: 'text', text: 'Reason: hero copy is too long per fb_abc123' },
        { type: 'tool_use', id: 't1', name: 'Edit', input: {} },
      ]),
    );
    m.map(toolResult('t1', 'ok'));
    m.map(
      assistant([
        {
          type: 'tool_use',
          id: 't2',
          name: 'mcp__builder__mark_task',
          input: { reason: 'task done' },
        },
      ]),
    );
    m.map(assistant([{ type: 'tool_use', id: 't3', name: 'Read', input: {} }]));
    // A parallel batch: one reason, two calls, before any results come back.
    m.map(
      assistant([
        { type: 'text', text: 'Reason: read the plan and decisions' },
        { type: 'tool_use', id: 't4', name: 'Read', input: {} },
        { type: 'tool_use', id: 't5', name: 'Read', input: {} },
      ]),
    );
    m.map(toolResult('t5', 'ok'));
    m.map(
      assistant([
        {
          type: 'thinking',
          thinking: 'Adding hours for task_j23bmk since fb_8wf6b2 gives them. Also a stylesheet.',
        },
        { type: 'tool_use', id: 't6', name: 'Write', input: {} },
      ]),
    );
    const calls = eventsOf(readTrace(t.path), 'tool.call');
    expect(calls.map((c) => [c.name, c.reason_source, c.reason])).toEqual([
      ['Edit', 'preceding_text', 'hero copy is too long per fb_abc123'],
      ['mcp__builder__mark_task', 'arg', 'task done'],
      // Results came back in between, so the old reason no longer applies.
      ['Read', 'missing', undefined],
      ['Read', 'preceding_text', 'read the plan and decisions'],
      ['Read', 'shared', 'read the plan and decisions'],
      ['Write', 'thinking', 'Adding hours for task_j23bmk since fb_8wf6b2 gives them.'],
    ]);
    const results = eventsOf(readTrace(t.path), 'tool.result');
    expect(results[0]?.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('keeps one reason for a response whose tools answer before it ends, and no further', () => {
    // Recorded from Claude Code 2.1.356: each block of a response is its own message with the
    // same id, and a tool's result can come before the next block (ADR-151).
    const t = testTrace();
    const m = new MessageMapper(t);
    const block = (id: string, content: unknown) => {
      const msg = assistant([content]) as unknown as { message: { id?: string } };
      msg.message.id = id;
      m.map(msg as unknown as SDKMessage);
    };
    const edit = (response: string, tool: string) => {
      block(response, { type: 'tool_use', id: tool, name: 'Edit', input: {} });
      m.map(toolResult(tool, 'ok'));
    };
    block('msg_1', { type: 'text', text: 'Reason: bigger prices, fb_abc123' });
    edit('msg_1', 'e1');
    edit('msg_1', 'e2');
    edit('msg_2', 'e3');
    block('msg_3', { type: 'thinking', thinking: 'The hours wrap on a phone, so they stack.' });
    edit('msg_3', 'e4');
    edit('msg_3', 'e5');
    edit('msg_4', 'e6');
    expect(eventsOf(readTrace(t.path), 'tool.call').map((c) => c.reason_source)).toEqual([
      'preceding_text',
      'shared',
      'missing',
      'thinking',
      'thinking',
      'missing',
    ]);
  });

  it('does not double-log a denial the guard hook already traced', () => {
    const t = testTrace();
    const m = new MessageMapper(t);
    t.emit('permission', {
      tool: 'Write',
      tool_use_id: 't1',
      decision: 'deny',
      mechanism: 'hook',
      reason: 'outside project',
    });
    m.map({
      type: 'result',
      subtype: 'success',
      num_turns: 1,
      total_cost_usd: 0.01,
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 1 },
      permission_denials: [
        { tool_name: 'Write', tool_use_id: 't1', tool_input: {} },
        { tool_name: 'Bash', tool_use_id: 't2', tool_input: {} },
      ],
    } as unknown as SDKMessage);
    const denials = eventsOf(readTrace(t.path), 'permission');
    expect(denials.map((d) => [d.tool, d.mechanism])).toEqual([
      ['Write', 'hook'],
      ['Bash', 'sdk'],
    ]);
  });
});

describe('extractReason', () => {
  it('prefers an explicit Reason: line, else the last line', () => {
    expect(extractReason('Looking at it.\nReason: fix nav overlap\nmore')).toBe('fix nav overlap');
    expect(extractReason('first\nsecond line')).toBe('second line');
    expect(extractReason('  ')).toBeUndefined();
  });
});

describe('lint', () => {
  it('flags missing run.start, run.end, reasons and results', () => {
    const t = testTrace();
    t.emit('tool.call', { tool_use_id: 'x', name: 'Edit', input: {}, reason_source: 'missing' });
    t.emit('run.end', {
      subtype: 'success',
      is_error: false,
      num_turns: 1,
      total_cost_usd: 0,
      duration_ms: 1,
      permission_denials: 0,
    });
    const rules = lintTrace(readTrace(t.path))
      .map((i) => i.rule)
      .sort();
    expect(rules).toEqual(['reason', 'run.start', 'tool.result']);
  });
});

describe('auth env', () => {
  const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'x' };
  it('inherit-local-cli strips API vars so the user’s own login is used', () => {
    const env = authEnv({ mode: 'inherit-local-cli' }, base);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });
  it('api-key requires the key', () => {
    expect(() => authEnv({ mode: 'api-key', envVar: 'NOPE' }, base)).toThrow(/NOPE/);
    expect(authEnv({ mode: 'api-key', envVar: 'ANTHROPIC_API_KEY' }, base).ANTHROPIC_API_KEY).toBe(
      'k',
    );
  });
});
