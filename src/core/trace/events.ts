import { z } from 'zod';

/**
 * The trace schema: one JSON object per line in `runs/<run_id>.jsonl`.
 *
 * Everything downstream (`inloop trace`, evals, replay, the M4 viewer) reads these normalized
 * events, never raw SDK messages, so a second agent runtime only has to emit the same shapes
 * (ADR-001, ADR-004). Raw SDK messages are still kept as `sdk.message` events so replay can
 * reconstruct exactly what happened.
 */

export const ROLES = [
  'host',
  'builder',
  'live_edit',
  'prep',
  'doctor',
  'grader',
  'moodboard',
  'past_work',
  'outer_loop',
  'visual',
  // Merging a shared loop's plan or charter when two Macs changed it (ADR-091).
  'merge',
  // A background job a meeting handed to Claude (ADR-093): read-only, one question.
  'worker',
] as const;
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
    /** The host provider (ADR-097): claude, gemini-text, gemini-live. Absent before it: claude. */
    provider: z.string().optional(),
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
    /** Pictures sent with it (a screenshot's id, ADR-081); never their bytes. */
    image: z.string().optional(),
  }),
  'transcript.line': z.object({
    line_id: z.string(),
    speaker: z.string(),
    text: z.string(),
    /** A host line of prepared words that a stop or a move cut short (#38). */
    cut_off: z.boolean().optional(),
    /** A person's line said over the host: they stopped it, or moved on while it spoke. */
    interrupted: z.boolean().optional(),
  }),
  /**
   * Sentences of the host's next message the app didn't say (ADR-049): after prepared words it
   * had just said for the host, a repeat of them, a second question, or other filler.
   * Recorded just before that message's `assistant.text`.
   */
  'host.unsaid': z.object({
    /** The segment presented in that response; absent for a repeat of the host's own words. */
    segment: z.string().optional(),
    sentences: z.array(
      z.object({
        text: z.string(),
        why: z.enum([
          'repeat',
          'second_ask',
          'after_words',
          'cut_words',
          'after_asking',
          'reasked',
          'moved_on',
        ]),
      }),
    ),
  }),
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
    /** A step `advance_phase` took on the way to the phase asked for. */
    via: z.boolean().optional(),
  }),
  /**
   * How one run of a prepared segment's beats went, once it's over (#38, ADR-043): which beats
   * were heard to the end, what each pointed at and whether that anchor was on the page at the
   * time. The presentation scorecard reads these; the transcript line carries the words.
   */
  'beats.heard': z.object({
    segment: z.string(),
    /** The page (or deck slide) the segment shows, as the anchor inventory keys it. */
    page: z.string().optional(),
    beats: z.array(
      z.object({
        id: z.string(),
        at: z.string().optional(),
        heard: z.boolean(),
        /** The anchor was in the work's inventory for `page` when the beat was said. */
        found: z.boolean().optional(),
      }),
    ),
    sentences: z.number().int(),
    heard_sentences: z.number().int(),
    words_heard: z.number().int(),
    complete: z.boolean(),
    cut_at: z.string().optional(),
    /** Shown, not spoken (the voice was off). */
    read: z.boolean().optional(),
    after_line: z.string().optional(),
    /** How long the heard sentences played, when the voice knew every length. */
    ms: z.number().optional(),
    /** A scripted person heard it (evals): no time passed while it was "said". */
    simulated: z.boolean().optional(),
  }),
  'stage.show': z.object({ item: z.unknown(), segment: z.string().optional(), reason: z.string() }),
  /** The person moved the meeting by click or key (#36): next, back, a jump, or a slide. */
  'meeting.skip': z.object({
    how: z.enum(['next', 'back', 'jump', 'slide']),
    from: z.string().optional(),
    to: z.string().optional(),
    slide: z.number().optional(),
    cut_off: z.boolean(),
    open: z.array(z.string()).optional(),
  }),
  /**
   * The person was quiet after a question or a card, and the app nudged once (ADR-102): handed
   * the host a note (`question`), or said its own line over the card (`choice`, `confirm`).
   */
  'meeting.nudge': z.object({
    kind: z.enum(['question', 'choice', 'confirm']),
    quiet_ms: z.number(),
    asked: z.string().optional(),
    said: z.string().optional(),
  }),
  'feedback.captured': z.object({
    feedback_id: z.string(),
    text: z.string(),
    line_id: z.string().optional(),
    target: z.string().optional(),
  }),
  /** Later feedback replaced earlier feedback, so the earlier one no longer stands (ADR-058). */
  'feedback.replaced': z.object({ feedback_id: z.string(), by: z.string() }),
  /** The builder checked its work against the standing feedback (ADR-058). */
  'feedback.checked': z.object({
    results: z.array(
      z.object({ id: z.string(), status: z.string(), how: z.string(), by: z.string().optional() }),
    ),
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
  'memory.forgotten': z.object({
    memory_id: z.string(),
    text: z.string(),
    scope: z.enum(['project', 'everywhere']),
  }),
  /** The project's own loop (`loop.md`) was written; lengths only, the text is in the file. */
  'loop.saved': z.object({
    between: z.number(),
    meetings: z.number(),
    meeting_id: z.string().optional(),
  }),
  /** The phone check on a builder commit's pages (ADR-061): what it found, in plain words. */
  'work.fit': z.object({
    sha: z.string(),
    pages: z.array(z.string()),
    problems: z.number(),
    warnings: z.number(),
    issues: z.array(
      z.object({
        page: z.string(),
        kind: z.string(),
        severity: z.enum(['problem', 'warning']),
        message: z.string(),
        selector: z.string().optional(),
      }),
    ),
  }),
  /** The proof a builder gave when it marked a task done (ADR-042). */
  'task.receipt': z.object({ task_id: z.string(), receipt: z.string() }),
  /** How Claude works on the project changed, in the person's words (ADR-042). */
  'mode.set': z.object({
    from: z.string(),
    to: z.string(),
    quote: z.string(),
    line_id: z.string().optional(),
    meeting_id: z.string().optional(),
  }),
  /** The role Claude plays, the step size or what the person decides changed (ADR-055). */
  'role.set': z.object({
    from: z.object({ role: z.string(), step: z.string(), involve: z.string() }),
    to: z.object({ role: z.string(), step: z.string(), involve: z.string() }),
    quote: z.string(),
    /** Said in a meeting, or changed by hand in the app's charter. */
    via: z.enum(['meeting', 'app']),
    line_id: z.string().optional(),
    meeting_id: z.string().optional(),
  }),
  /** The loop charter (`charter.md`) was written: which parts changed, and by whom (ADR-055). */
  'charter.saved': z.object({
    changed: z.array(z.string()),
    filled: z.array(z.string()),
    /** `past-work`: drafted from the person's past work when they added it (ADR-064). */
    by: z.enum(['host', 'person', 'past-work']),
    meeting_id: z.string().optional(),
    line_id: z.string().optional(),
  }),
  /** The person asked, in a meeting, for a different loop picture or to keep it (ADR-080). */
  'visual.asked': z.object({
    request: z.string().optional(),
    keep: z.boolean().optional(),
    line_id: z.string().optional(),
    meeting_id: z.string().optional(),
  }),
  /** The project's standard (`standard.md`) was written; lengths only, the text is in the file. */
  'standard.saved': z.object({
    good: z.number(),
    know: z.number(),
    done: z.number(),
    meeting_id: z.string().optional(),
  }),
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
  // ── Background jobs (ADR-093, ADR-094): in the meeting's own trace, during it and after ──
  /** The host handed a question to Claude. Written before the worker starts. */
  'job.requested': z.object({
    job: z.string(),
    question: z.string(),
    need: z.enum(['decision', 'parallel']),
    decision: z.string().optional(),
    line_id: z.string().optional(),
    why: z.string(),
  }),
  /** Its worker started (`wait_ms`: how long it queued behind another). */
  'job.started': z.object({
    job: z.string(),
    child_run_id: z.string(),
    model: z.string(),
    wait_ms: z.number(),
  }),
  /** An answer came back (`ms`: the worker's own time; `since_asked_ms`: from the hand-off). */
  'job.done': z.object({
    job: z.string(),
    ms: z.number(),
    since_asked_ms: z.number(),
    confidence: z.string(),
    sources: z.number(),
    topic: z.string(),
    cost_usd: z.number(),
    turns: z.number(),
  }),
  'job.failed': z.object({
    job: z.string(),
    why: z.string(),
    message: z.string(),
    ms: z.number(),
    since_asked_ms: z.number(),
    cost_usd: z.number(),
  }),
  'job.cancelled': z.object({ job: z.string(), by: z.string(), since_asked_ms: z.number() }),
  /**
   * The answer reached the person: said (`spoken`, `wait_ms` from ready to its first sound),
   * shown in the chat, or filed for after (`recap`). `cut`: they cut it off part-way.
   */
  'job.delivered': z.object({
    job: z.string(),
    how: z.enum(['spoken', 'chat', 'recap', 'failure', 'still']),
    wait_ms: z.number(),
    since_asked_ms: z.number(),
    via: z.enum(['idle', 'asked', 'host', 'tap']).optional(),
    cut: z.boolean().optional(),
    /** Said after a cut, from where it was cut (ADR-100): the lead-in isn't said again. */
    resumed: z.boolean().optional(),
    after_meeting: z.boolean().optional(),
  }),
  /** A delivery held back when it was about to sound: the person started talking (Codex 3). */
  'job.held': z.object({ job: z.string(), why: z.string() }),
  // The person corrected how a word is said (ADR-111). Never the word.
  'voice.corrected': z.object({ ok: z.boolean(), chars: z.number() }),
  // The host asked for a folder of existing work (ADR-110). Counts only: never a path.
  'folder.asked': z.object({
    shared: z.number(),
    total: z.number(),
    via: z.string().optional(),
    why: z.string().optional(),
  }),
  // ── the host provider seam (ADR-097) ──────────────────────────────────────────────────────
  /**
   * One per person turn, when the host's reply to it ends: which provider and model answered it,
   * and how soon. `first_words_ms` is the turn reaching the host → the first sentence handed to
   * the voice (the app's hand-off line included); bridge lines aren't counted.
   */
  'turn.timing': z.object({
    line_id: z.string().optional(),
    input: z.string(),
    provider: z.string(),
    model: z.string(),
    first_output_ms: z.number().optional(),
    first_words_ms: z.number().optional(),
    tool_first: z.boolean(),
    tools_before_words: z.number(),
    delegated: z.boolean().optional(),
  }),
  /** One request to a third-party host's API: for latency, errors and the free tier's quota. */
  'host.request': z.object({
    provider: z.string(),
    model: z.string(),
    status: z.number(),
    /** Request sent → response headers. */
    ms: z.number(),
    /** Waited for the provider's own pacing before sending (rate limit). */
    queued_ms: z.number().optional(),
    kind: z.string().optional(),
    /** A 429's quota, as the API names it (no key, no URL). */
    quota: z.string().optional(),
  }),
  /** A third-party host gave up and Claude took the rest of the meeting. */
  'host.fallback': z.object({
    from: z.string(),
    to: z.string(),
    reason: z.string(),
    failures: z.number(),
    unanswered: z.array(z.string()),
    actions: z.number(),
  }),
  /** A third-party host was asked for and refused (not a test loop, a shared loop). */
  'host.refused': z.object({ asked: z.string(), reason: z.string(), from: z.string() }),
  /** An input with no words and no tool call for this long. */
  'host.stall': z.object({ provider: z.string(), input: z.string(), ms: z.number() }),
  /** A tool call repeating one already made for the same input; its first result was returned. */
  'host.duplicate': z.object({ name: z.string(), from: z.string(), input: z.string() }),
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
