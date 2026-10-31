import { z } from 'zod';

/**
 * The trace schema: one JSON object per line in `runs/<run_id>.jsonl`.
 *
 * Everything downstream (`inloop trace`, evals, replay, the M4 viewer) reads these normalized
 * events, never raw SDK messages, so a second agent runtime only has to emit the same shapes
 * (ADR-001, ADR-004). Raw SDK messages are still kept as `sdk.message` events so replay can
 * reconstruct exactly what happened.
 */

export const ROLES = ['host', 'builder', 'live_edit', 'prep', 'doctor', 'grader'] as const;
export type Role = (typeof ROLES)[number];

const PromptManifest = z.object({
  files: z.record(z.string(), z.string()),
  hash: z.string(),
  git_sha: z.string().optional(),
  dirty: z.boolean().optional(),
});
export type PromptManifestT = z.infer<typeof PromptManifest>;

const Usage = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_input_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
});

export const EVENT_DATA = {
  'run.start': z.object({
    model: z.string(),
    effort: z.string().optional(),
    auth_mode: z.string(),
    sdk_version: z.string(),
    app_version: z.string(),
    prompts: PromptManifest,
    project_head: z.string().optional(),
    options: z.record(z.string(), z.unknown()),
    /** What the run was asked to work from: task/feedback ids and their revision. */
    inputs: z.record(z.string(), z.unknown()).optional(),
    /** The process writing the trace, so a reader can tell a run that died from one still going. */
    pid: z.number().int().optional(),
  }),
  'session.init': z.object({
    session_id: z.string(),
    model: z.string(),
    claude_code_version: z.string(),
    api_key_source: z.string(),
    permission_mode: z.string(),
    tools: z.array(z.string()),
    mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })),
    skills: z.array(z.string()),
  }),
  /** Every message the app feeds into a session, with provenance. Replay feeds these back. */
  input: z.object({
    id: z.string(),
    source: z.enum(['user', 'app', 'builder', 'transcript']),
    text: z.string(),
    line_id: z.string().optional(),
  }),
  'transcript.line': z.object({ line_id: z.string(), speaker: z.string(), text: z.string() }),
  'sdk.message': z.object({ message: z.unknown() }),
  'assistant.text': z.object({ text: z.string() }),
  'tool.call': z.object({
    tool_use_id: z.string(),
    name: z.string(),
    input: z.unknown(),
    reason: z.string().optional(),
    /**
     * Custom tools carry `reason` as an argument. Built-in tools borrow the text just before the
     * call (`preceding_text`), share it with an earlier call in the same response (`shared`), or
     * fall back to the model's summarized thinking (`thinking`).
     */
    reason_source: z.enum(['arg', 'preceding_text', 'shared', 'thinking', 'missing']),
  }),
  'tool.result': z.object({
    tool_use_id: z.string(),
    is_error: z.boolean(),
    content: z.string(),
    latency_ms: z.number().optional(),
  }),
  hook: z.object({
    event: z.string(),
    tool_use_id: z.string().optional(),
    decision: z.string().optional(),
    reason: z.string().optional(),
  }),
  permission: z.object({
    tool: z.string(),
    tool_use_id: z.string().optional(),
    decision: z.enum(['allow', 'deny']),
    mechanism: z.enum(['hook', 'rule', 'sdk']),
    reason: z.string(),
  }),
  'phase.transition': z.object({
    from: z.string(),
    to: z.string(),
    accepted: z.boolean(),
    missing: z.array(z.string()),
    reason: z.string(),
    forced: z.boolean().optional(),
  }),
  'stage.show': z.object({ item: z.unknown(), segment: z.string().optional(), reason: z.string() }),
  'feedback.captured': z.object({
    feedback_id: z.string(),
    text: z.string(),
    line_id: z.string().optional(),
    target: z.string().optional(),
  }),
  'task.status': z.object({ task_id: z.string(), from: z.string().optional(), to: z.string() }),
  'plan.updated': z.object({ revision: z.string(), summary: z.string() }),
  'question.queued': z.object({ question_id: z.string(), text: z.string() }),
  'decision.recorded': z.object({
    decision_id: z.string(),
    question: z.string(),
    choice: z.string(),
    /** Who actually made the choice: always the user, captured by the app, never the model. */
    via: z.enum(['terminal', 'click', 'voice', 'transcript']),
    /** Transcript mode: the cited line, so the host's reading of it can be audited. */
    quote: z.string().optional(),
  }),
  'confirmation.captured': z.object({
    /** What was confirmed: the next steps, or a meeting time. Replay matches on this. */
    purpose: z.enum(['next_steps', 'booking']).optional(),
    confirmed: z.boolean(),
    plan_revision: z.string(),
    via: z.string(),
    quote: z.string().optional(),
  }),
  'memory.saved': z.object({ memory_id: z.string(), text: z.string(), evidence: z.string() }),
  'meeting.scheduled': z.object({
    meeting_id: z.string(),
    when: z.string(),
    invite: z.string(),
    link: z.string(),
    google_url: z.string(),
  }),
  'builder.spawn': z.object({
    child_run_id: z.string(),
    kind: z.enum(['build', 'live_edit']),
    task_ids: z.array(z.string()),
    feedback_ids: z.array(z.string()),
  }),
  'git.commit': z.object({
    sha: z.string(),
    message: z.string(),
    trailers: z.record(z.string(), z.string()),
  }),
  'turn.end': z.object({
    num_turns: z.number(),
    /** Cumulative for the whole query() call. Never sum these. */
    total_cost_usd: z.number(),
    usage: Usage.optional(),
  }),
  'meter.warning': z.object({
    kind: z.enum(['api_budget', 'plan_window']).optional(),
    total_cost_usd: z.number(),
    limit_usd: z.number(),
    utilization: z.number().optional(),
  }),
  /** Subscription plan usage as reported by the SDK (5-hour and weekly windows, 0..1). */
  'usage.plan': z.object({
    five_hour: z.number().optional(),
    week: z.number().optional(),
    status: z.string().optional(),
  }),
  contract_violation: z.object({ rule: z.string(), detail: z.string() }),
  error: z.object({ message: z.string(), where: z.string().optional() }),
  'run.end': z.object({
    subtype: z.string(),
    is_error: z.boolean(),
    num_turns: z.number(),
    total_cost_usd: z.number(),
    duration_ms: z.number(),
    model_usage: z.record(z.string(), z.unknown()).optional(),
    permission_denials: z.number(),
    errors: z.array(z.string()).optional(),
    result: z.string().optional(),
  }),
} as const;

export type EventType = keyof typeof EVENT_DATA;
export type EventData<T extends EventType> = z.infer<(typeof EVENT_DATA)[T]>;

export const Envelope = z.object({
  v: z.literal(1),
  seq: z.number().int().nonnegative(),
  ts: z.string(),
  run_id: z.string(),
  role: z.enum(ROLES),
  parent_run_id: z.string().optional(),
  meeting_id: z.string().optional(),
  session_id: z.string().optional(),
  type: z.string(),
  data: z.unknown(),
});
export type TraceEvent = z.infer<typeof Envelope>;

export function validateEvent(raw: unknown): { ok: true } | { ok: false; error: string } {
  const env = Envelope.safeParse(raw);
  if (!env.success) return { ok: false, error: env.error.message };
  const schema = EVENT_DATA[env.data.type as EventType];
  if (!schema) return { ok: false, error: `unknown event type ${env.data.type}` };
  const data = schema.safeParse(env.data.data);
  return data.success
    ? { ok: true }
    : { ok: false, error: `${env.data.type}: ${data.error.message}` };
}
