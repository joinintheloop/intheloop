import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import { type Config, inloopHome, loadConfig } from '../config.js';
import { timeId } from '../ids.js';
import { ClaudeAgentRuntime } from '../runtime/claude.js';
import type { Role } from '../trace/events.js';
import { TraceWriter } from '../trace/writer.js';

/**
 * The moodboard's one way to ask Claude something small (ADR-056): sorting the inbox and writing
 * "What this moodboard says". One turn, no tools, the cheap model (`models.moodboard`, Haiku),
 * small pictures attached, and a JSON answer. Traced like every run, in the home's
 * `.inloop/runs/` (app-level runs, like doctor's).
 */

export interface AskRequest {
  /** What the run is for, in the trace: 'sort' or 'summary'. */
  purpose: string;
  text: string;
  /** Small JPEGs (thumbs) to look at, in order, each with a label said before it. */
  images?: { label: string; path: string }[];
  /** The answer's JSON schema. */
  schema: Record<string, unknown>;
  /** Stops the call when the person cancels (starting from a folder, ADR-146). */
  signal?: AbortSignal;
}

export interface AskResult {
  json: unknown;
  costUsd: number;
  runId?: string;
}

/** Stubbed in tests; `claudeModel()` in the app. */
export type MoodModel = (req: AskRequest) => Promise<AskResult>;

/** Pictures past this many (or this size) are left out: the words carry the rest. */
const MAX_IMAGES = 12;
const MAX_IMAGE_BYTES = 400_000;

/**
 * `use` lets another small job share this one-turn call with its own trace role and model: finding
 * past work (ADR-064) runs here as `past_work` on `models.pastWork`.
 */
export function claudeModel(
  config: Config = loadConfig(),
  home = inloopHome(),
  use: { role?: Role; model?: string } = {},
): MoodModel {
  return async (req) => {
    const runId = timeId('run');
    const trace = new TraceWriter({
      dir: join(home, '.inloop', 'runs'),
      runId,
      role: use.role ?? 'moodboard',
    });
    const content: Record<string, unknown>[] = [];
    for (const img of (req.images ?? []).slice(0, MAX_IMAGES)) {
      let data: Buffer;
      try {
        data = readFileSync(img.path);
      } catch {
        continue;
      }
      if (data.length > MAX_IMAGE_BYTES) continue;
      content.push({ type: 'text', text: img.label });
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: mimeOf(data), data: data.toString('base64') },
      });
    }
    content.push({ type: 'text', text: req.text });
    const message: SDKUserMessage = {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: content as unknown as SDKUserMessage['message']['content'],
      },
    };
    async function* once() {
      yield message;
    }
    req.signal?.throwIfAborted();
    const abortController = new AbortController();
    const stop = () => abortController.abort();
    req.signal?.addEventListener('abort', stop, { once: true });
    let structured: unknown;
    const model = use.model ?? config.models.moodboard;
    const outcome = await new ClaudeAgentRuntime().run({
      trace,
      prompt: once(),
      options: {
        model,
        tools: [],
        settingSources: [],
        skills: [],
        persistSession: false,
        maxTurns: 3,
        outputFormat: { type: 'json_schema', schema: req.schema },
        env: authEnv(config.auth),
        abortController,
      },
      meta: { model, authMode: config.auth.mode, inputs: { purpose: req.purpose } },
      onMessage: (m) => {
        if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
      },
    });
    if (structured === undefined) throw new Error(noAnswer(outcome));
    return { json: structured, costUsd: outcome.totalCostUsd, runId };
  };
}

/**
 * Why there's no answer. Signed out, or at the plan's limit, Claude Code ends the turn as a
 * "success" flagged as an error, with the reason as its result ("Not logged in · Please run
 * /login"), so the reason is kept for `friendlyError`. A result that isn't an error is the
 * model's own words, and stays out.
 */
export function noAnswer(o: {
  subtype: string;
  isError: boolean;
  errors: string[];
  result?: string;
}): string {
  const why = [...(o.isError && o.result ? [o.result.slice(0, 300)] : []), ...o.errors].join('; ');
  return `Claude didn't answer (${o.subtype}${why ? `: ${why}` : ''})`;
}

function mimeOf(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49) return 'image/webp';
  return 'image/jpeg';
}
