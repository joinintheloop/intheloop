import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../../auth.js';
import type { Config } from '../../config.js';
import { timeId } from '../../ids.js';
import { ClaudeAgentRuntime } from '../../runtime/claude.js';
import { TraceWriter } from '../../trace/writer.js';

/**
 * One structured call to a strong model for the host lab (ADR-099): the simulated person, the
 * scenario writer, the judge and the improver. No tools, no settings, no session; the answer
 * is the JSON the schema asks for. Plan usage on a subscription (the SDK's estimate in USD).
 */
export async function askModel(opts: {
  config: Config;
  model: string;
  system?: string;
  text: string;
  schema: Record<string, unknown>;
  traceDir: string;
  role?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}): Promise<{ structured: unknown; costUsd: number; ms: number }> {
  const runId = timeId('run');
  const trace = new TraceWriter({ dir: opts.traceDir, runId, role: 'grader' });
  const message: SDKUserMessage = {
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text: opts.text }] },
  };
  async function* once() {
    yield message;
  }
  let structured: unknown;
  const t0 = Date.now();
  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: once(),
    options: {
      model: opts.model,
      tools: [],
      settingSources: [],
      skills: [],
      persistSession: false,
      maxTurns: 3,
      ...(opts.system && { systemPrompt: opts.system }),
      ...(opts.effort && { effort: opts.effort }),
      outputFormat: { type: 'json_schema', schema: opts.schema },
      env: authEnv(opts.config.auth),
    },
    meta: {
      model: opts.model,
      authMode: opts.config.auth.mode,
      inputs: { lab: opts.role ?? 'ask' },
    },
    onMessage: (m) => {
      if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
    },
  });
  if (structured === undefined)
    throw new Error(`${opts.role ?? 'lab'} call returned no structured answer`);
  return { structured, costUsd: outcome.totalCostUsd, ms: Date.now() - t0 };
}
