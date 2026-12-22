import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { timeId } from '../ids.js';
import { ClaudeAgentRuntime } from '../runtime/claude.js';
import { TraceWriter } from '../trace/writer.js';

export interface Grade {
  pass: boolean;
  score: number;
  rationale: string;
  costUsd: number;
  runId: string;
  /** Set when grading itself failed (bad image, API error): an infrastructure problem, not a verdict. */
  error?: string;
}

/** The API rejects very large images; a screenshot this big is a page or harness problem anyway. */
const MAX_IMAGE_BASE64 = 7_000_000;
/** Several together must also fit in one request (32 MB). */
const MAX_TOTAL_BASE64 = 25_000_000;

/** One screenshot for the judge, and the page it shows. */
export interface JudgedImage {
  page: string;
  base64: string;
}

// Property order matters: models fill structured output in order, so the reasoning comes first
// and the verdict last. With `pass` first, the grader committed to "fail" and then explained why
// every point was met (eval run, 2026-10-28).
const SCHEMA = {
  type: 'object',
  properties: {
    rationale: {
      type: 'string',
      description: 'Go through the rubric point by point, citing what is visible',
    },
    score: { type: 'number', description: '0 to 10' },
    pass: {
      type: 'boolean',
      description: 'true if and only if every rubric point holds, per your rationale',
    },
  },
  required: ['rationale', 'score', 'pass'],
} as const;

/** The judge's message: one screenshot, or several files of one piece of work, each named. */
export function graderContent(opts: { images: JudgedImage[]; rubric: string; context: string }) {
  const image = (i: JudgedImage) => ({
    type: 'image' as const,
    source: { type: 'base64' as const, media_type: 'image/png' as const, data: i.base64 },
  });
  const text = (t: string) => ({ type: 'text' as const, text: t });
  const many = opts.images.length > 1;
  const what = many
    ? `${opts.images.length} screenshots, each a file of the same piece of work and named just before its picture, for an automated eval. Judge them together as one piece of work.`
    : 'one screenshot of a website for an automated eval.';
  return [
    ...opts.images.flatMap((i) => (many ? [text(`${i.page}:`), image(i)] : [image(i)])),
    text(
      `You are grading ${what} Be strict and literal: grade only what is visible. Reason through each rubric point first, then give the verdict that follows from it.\n\nContext: ${opts.context}\n\nRubric (all points must hold to pass):\n${opts.rubric}`,
    ),
  ];
}

/**
 * Grades screenshots of one piece of work against a rubric with a vision model and structured
 * output. The grader is traced like any other run (role `grader`), so a surprising grade can be
 * inspected too.
 */
export async function gradeScreenshots(opts: {
  config: Config;
  images: JudgedImage[];
  rubric: string;
  context: string;
  traceDir: string;
}): Promise<Grade> {
  const runId = timeId('run');
  const sizes = opts.images.map((i) => i.base64.length);
  const largest = Math.max(...sizes);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (largest > MAX_IMAGE_BASE64 || total > MAX_TOTAL_BASE64) {
    return {
      pass: false,
      score: 0,
      rationale: '',
      costUsd: 0,
      runId,
      error: `screenshots too large to grade (largest ${Math.round(largest / 1e6)} MB, ${Math.round(total / 1e6)} MB together, base64)`,
    };
  }
  const trace = new TraceWriter({ dir: opts.traceDir, runId, role: 'grader' });
  const message: SDKUserMessage = {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: graderContent(opts),
    },
  };
  async function* once() {
    yield message;
  }
  let structured: unknown;
  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: once(),
    options: {
      model: opts.config.models.grader,
      tools: [],
      settingSources: [],
      skills: [],
      persistSession: false,
      maxTurns: 3,
      outputFormat: { type: 'json_schema', schema: SCHEMA },
      env: authEnv(opts.config.auth),
    },
    meta: {
      model: opts.config.models.grader,
      authMode: opts.config.auth.mode,
      inputs: { rubric: opts.rubric },
    },
    onMessage: (m) => {
      if (m.type === 'result' && m.subtype === 'success') structured = m.structured_output;
    },
  });
  const g = structured as { pass?: boolean; score?: number; rationale?: string } | undefined;
  if (!g || typeof g.pass !== 'boolean') {
    return {
      error: `no verdict: ${outcome.subtype}${outcome.errors.length ? ` (${outcome.errors.join('; ')})` : ''}`,
      pass: false,
      score: 0,
      rationale: '',
      costUsd: outcome.totalCostUsd,
      runId,
    };
  }
  return {
    pass: g.pass,
    score: g.score ?? 0,
    rationale: g.rationale ?? '',
    costUsd: outcome.totalCostUsd,
    runId,
  };
}
