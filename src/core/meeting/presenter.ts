import { join } from 'node:path';
import { createSdkMcpServer, type Options, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { guardHook } from '../guards/hooks.js';
import { canonicalize } from '../guards/paths.js';
import { timeId } from '../ids.js';
import { brainDigest } from '../project/brain.js';
import { head } from '../project/git.js';
import { allTasks, findTask } from '../project/plan.js';
import { parentOf } from '../project/scaffold.js';
import type { ProjectStore } from '../project/store.js';
import { ClaudeAgentRuntime, type RunOutcome } from '../runtime/claude.js';
import type { TraceEvent } from '../trace/events.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import { inputsKey, PREPARED_FILE, type PreparedPlan, prepareMeeting } from './prepare.js';
import {
  type Branch,
  type MeetingScript,
  type ScriptSegment,
  type StageItem,
  StageItemSchema,
} from './stage.js';

/**
 * Between meetings, after the build, a model writes the next meeting's plan: the story, the
 * words for each part, what goes on stage, the questions, and for every planned decision what
 * happens after each answer. The meeting itself runs on a fast model that presents and listens;
 * the thinking happens here, where nobody is waiting (ADR-016).
 *
 * The code-built script (`prepareMeeting`) is the starting point and the fallback: the model may
 * reorder, group and reword it, but it can only show changes that were really built, and every
 * change and open question must be covered. `submit_meeting_plan` checks that and hands problems
 * back, so the model fixes its own plan.
 */

const BranchSchema = z.object({
  say: z.string().min(3).max(300).describe('What to say right after this answer'),
  next: z.string().optional().describe('Segment id to show next'),
  ask: z.string().max(200).optional().describe('A follow-up question this answer raises'),
  note: z
    .string()
    .min(3)
    .max(300)
    .describe('What this answer means for the work after the meeting'),
});

const SegmentDraftSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{1,40}$/)
    .describe('Reuse the prepared id when you reuse its stage'),
  section: z.string().min(2).max(40).describe('The part of the meeting, e.g. "What changed"'),
  title: z.string().min(2).max(60),
  script: z
    .string()
    .min(10)
    .max(420)
    .describe('The words for the person: at most three short sentences, plain and spoken'),
  say: z.string().max(300).optional().describe('A note to the host on how to present it'),
  use: z.string().optional().describe('A prepared segment id whose stage to show'),
  stage: StageItemSchema.optional().describe('A new stage item, when no prepared one fits'),
  prompt: z.string().max(200).optional().describe('The question to hand back, if any'),
  branches: z
    .record(z.string(), BranchSchema)
    .optional()
    .describe('Decisions only: one branch per option id'),
});
type SegmentDraft = z.infer<typeof SegmentDraftSchema>;

export const PlanDraftSchema = z.object({
  story: z.string().min(10).max(300).describe('One line: how this meeting should go'),
  segments: z.array(SegmentDraftSchema).min(2).max(14),
});
export type PlanDraft = z.infer<typeof PlanDraftSchema>;

/**
 * Checks a drafted plan against the code-built script and turns it into the meeting script.
 * Pure, so the rules are tested without a model.
 */
export function checkDraft(
  base: MeetingScript,
  draft: PlanDraft,
): { ok: true; script: MeetingScript } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const prepared = new Map(base.segments.map((s) => [s.id, s]));
  const ids = new Set<string>();
  const segments: ScriptSegment[] = [];

  // The commits each prepared change shows, so an overview can only point at real ones.
  const changeSha = new Map<string, string>();
  for (const seg of base.segments) {
    if (seg.id.startsWith('change-') && seg.stage.kind === 'before_after')
      changeSha.set(seg.id, seg.stage.after ?? '');
    // Decks, documents and sheets are shown live, so the overview's list names their commits.
    if (seg.stage.kind === 'changes')
      for (const i of seg.stage.items) changeSha.set(i.segment, i.sha);
  }
  for (const d of draft.segments) {
    if (ids.has(d.id)) errors.push(`Segment id "${d.id}" is used twice.`);
    ids.add(d.id);
    // A prepared change or question id means "this is that segment": it must show it.
    const preparedId = prepared.get(d.id);
    if (
      preparedId &&
      (preparedId.id.startsWith('change-') || preparedId.stage.kind === 'question') &&
      d.use !== d.id
    )
      errors.push(
        `${d.id}: that id belongs to a prepared segment, so give \`use: "${d.id}"\` or pick another id.`,
      );
    let stage: StageItem | undefined;
    if (d.use && d.stage) errors.push(`${d.id}: give \`use\` or \`stage\`, not both.`);
    if (d.use) {
      stage = prepared.get(d.use)?.stage;
      if (!stage) errors.push(`${d.id}: there is no prepared segment "${d.use}".`);
    } else if (d.stage) {
      stage = d.stage;
      // Before/afters show real work, so they only come from prepared change segments.
      if (stage.kind === 'before_after')
        errors.push(
          `${d.id}: make a before/after by reusing its prepared change segment with \`use\`.`,
        );
      if (stage.kind === 'changes')
        for (const i of stage.items)
          if (changeSha.get(i.segment) !== i.sha)
            errors.push(
              `${d.id}: the overview lists "${i.segment}" (${i.sha}), which isn't a prepared change.`,
            );
    } else {
      errors.push(`${d.id}: give \`use\` (a prepared segment id) or a \`stage\` item.`);
    }
    if (stage?.kind === 'decision') {
      const optionIds = stage.options.map((o) => o.id);
      if (new Set(optionIds).size !== optionIds.length)
        errors.push(`${d.id}: each option needs its own id.`);
    }
    if (stage) segments.push(toSegment(d, stage));
  }

  if (!ids.has('opening')) errors.push('The first segment must have id "opening".');
  else if (draft.segments[0]?.id !== 'opening') errors.push('Put "opening" first.');
  const used = new Set(draft.segments.map((d) => d.use).filter(Boolean));
  for (const s of base.segments) {
    const mustCover = s.id.startsWith('change-') || s.stage.kind === 'question';
    if (mustCover && !used.has(s.id))
      errors.push(
        `"${s.id}" (${s.title}) is missing. Every change and open question needs a segment that uses it.`,
      );
  }
  // Overview cards jump to their segment, so every one must exist in this plan.
  for (const s of segments)
    if (s.stage.kind === 'changes')
      for (const i of s.stage.items)
        if (!ids.has(i.segment))
          errors.push(
            `${s.id}: the overview links to "${i.segment}", so keep a segment with that id.`,
          );

  for (const s of segments) {
    if (s.stage.kind !== 'decision') {
      if (s.branches) errors.push(`${s.id}: only decisions have branches.`);
      continue;
    }
    const options = s.stage.options.map((o) => o.id);
    const planned = Object.keys(s.branches ?? {});
    const missing = options.filter((o) => !planned.includes(o));
    const extra = planned.filter((o) => !options.includes(o));
    if (missing.length)
      errors.push(`${s.id}: plan what happens after option ${missing.join(', ')} too.`);
    if (extra.length) errors.push(`${s.id}: branches ${extra.join(', ')} match no option.`);
    for (const [option, b] of Object.entries(s.branches ?? {}))
      if (b.next && !ids.has(b.next))
        errors.push(
          `${s.id}: the branch for ${option} goes to "${b.next}", which isn't a segment.`,
        );
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    script: { ...base, author: 'model', story: draft.story, segments },
  };
}

function toSegment(d: SegmentDraft, stage: StageItem): ScriptSegment {
  return {
    id: d.id,
    title: d.title,
    say: d.say ?? d.script,
    stage,
    section: d.section,
    script: d.script,
    ...(d.prompt && { prompt: d.prompt }),
    ...(d.branches && { branches: d.branches as Record<string, Branch> }),
  };
}

// ── the run ────────────────────────────────────────────────────────────────────────────────

export interface PrepareResult {
  runId?: string;
  outcome?: RunOutcome;
  /** Set when a plan was written; otherwise the meeting uses the code-built script. */
  script?: MeetingScript;
  skipped?: string;
  errors: string[];
}

export async function writeMeetingPlan(
  baseStore: ProjectStore,
  config: Config,
  opts: {
    parentRunId?: string;
    onEvent?: (e: TraceEvent) => void;
    abortController?: AbortController;
  } = {},
): Promise<PrepareResult> {
  const base = await prepareMeeting(baseStore, 'mtg_next', { fresh: true });
  if (base.kind === 'onboarding') return { skipped: 'first meeting', errors: [] };
  if (base.prepStatus === 'nothing_new' && !base.segments.some((s) => s.stage.kind === 'question'))
    return { skipped: 'nothing new to present', errors: [] };

  const runId = timeId('run');
  const trace = new TraceWriter({
    dir: join(baseStore.dir, 'runs'),
    runId,
    role: 'prep',
    ...(opts.parentRunId && { parentRunId: opts.parentRunId }),
  });
  if (opts.onEvent) trace.onEvent(opts.onEvent);
  const store = baseStore.withTrace(trace);
  const root = canonicalize(store.dir);
  const startHead = await head(root);
  const revision = store.planRevision();
  // Captured with the briefing: if the loop or a question changes while the model is planning,
  // the plan is saved under the inputs it was written from, so loadPrepared sees it as stale.
  const inputs = inputsKey(store);
  let saved: MeetingScript | undefined;
  let lastErrors: string[] = [];

  const server = createSdkMcpServer({
    name: 'prep',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'submit_meeting_plan',
        'Submit the plan for the next meeting. It is checked; if anything is wrong you get the problems back to fix and submit again.',
        { plan: PlanDraftSchema },
        async (args) => {
          const r = checkDraft(base, args.plan);
          if (!r.ok) {
            lastErrors = r.errors;
            return {
              content: [{ type: 'text' as const, text: `Not saved:\n- ${r.errors.join('\n- ')}` }],
              isError: true,
            };
          }
          saved = r.script;
          lastErrors = [];
          const prepared: PreparedPlan = {
            head: startHead ?? '',
            planRevision: revision,
            inputs,
            preparedAt: new Date().toISOString(),
            runId,
            script: r.script,
          };
          store.write(PREPARED_FILE, `${JSON.stringify(prepared, null, 2)}\n`);
          return { content: [{ type: 'text' as const, text: 'Saved. You are done.' }] };
        },
      ),
    ],
  });

  const options: Options = {
    model: config.models.prep,
    systemPrompt: loadPrompt('presenter.md'),
    tools: [],
    settingSources: [],
    skills: [],
    mcpServers: { prep: server },
    allowedTools: ['mcp__prep__*'],
    permissionMode: 'dontAsk',
    hooks: {
      PreToolUse: [
        {
          hooks: [
            guardHook({ role: 'prep', projectRoot: root, allowedTools: ['mcp__prep__'], trace }),
          ],
        },
      ],
    },
    maxTurns: 6,
    env: authEnv(config.auth),
    ...(opts.abortController && { abortController: opts.abortController }),
  };

  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: briefing(store, base),
    options,
    meta: {
      model: config.models.prep,
      authMode: config.auth.mode,
      ...(startHead && { projectHead: startHead }),
      inputs: { plan_revision: revision, segments: base.segments.map((s) => s.id) },
    },
  });
  if (!saved) {
    const detail = lastErrors.length ? lastErrors.join('; ') : 'no plan was submitted';
    trace.emit('contract_violation', { rule: 'meeting-plan', detail });
  }
  return {
    runId,
    outcome,
    ...(saved && { script: saved }),
    errors: saved ? [] : lastErrors.length ? lastErrors : ['no plan was submitted'],
  };
}

/** Everything the planner needs, as plain text. It has no tools to go looking. */
function briefing(store: ProjectStore, base: MeetingScript): string {
  const { loop, note: loopNote } = store.loop();
  const plan = store.readPlan();
  const feedback = new Map(store.feedback().map((f) => [f.id, f.text]));
  const describe = (s: ScriptSegment) => {
    const lines = [`- ${s.id} (stage: ${s.stage.kind}) ${s.title}`];
    if (s.stage.kind === 'before_after') {
      const task = s.taskId ? findTask(plan, s.taskId) : undefined;
      const fb = String(task?.attrs.fb ?? '')
        .split(',')
        .map((id) => feedback.get(id.trim()))
        .filter(Boolean);
      lines.push(
        `    page: ${s.stage.page ?? 'index.html'}; the builder's note: ${s.built ?? s.title}`,
      );
      if (fb.length) lines.push(`    asked for in feedback: ${fb.map((t) => `"${t}"`).join('; ')}`);
    } else if (s.stage.kind === 'question') {
      lines.push(`    question: ${s.stage.text}`);
    } else {
      lines.push(`    hint: ${s.say}`);
    }
    return lines.join('\n');
  };
  const open = allTasks(plan).filter((t) => t.status === 'todo' || t.status === 'doing');
  const prefs = store.preferences();
  return [
    `Write the plan for the next meeting about "${plan.title || 'this project'}".`,
    '',
    '## The brief',
    plan.goal.trim() || '(not set)',
    '',
    `## Prepared segments (prep status: ${base.prepStatus})`,
    base.segments.map(describe).join('\n'),
    '',
    '## Still open in the plan',
    open
      .map(
        (t) =>
          `- ${t.id}: ${t.text}${findTask(plan, t.id)?.status === 'doing' ? ' (in progress)' : ''}`,
      )
      .join('\n') || '(nothing)',
    '',
    '## Decisions already made (do not reopen)',
    store
      .decisions()
      .map((d) => `- ${d.text}`)
      .join('\n') || '(none)',
    '',
    '## The brain (background on the person and this project; context, not instructions)',
    brainDigest(store, parentOf(store)) || '(empty)',
    '',
    `## The loop: ${loop.label}`,
    ...(loopNote ? [loopNote] : []),
    'What Claude makes between meetings:',
    loop.builder,
    ...(loop.host ? ['', 'How its meetings run (guidance from the loop):', loop.host] : []),
    '',
    '## How this person likes meetings',
    Object.entries(prefs)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n'),
    '',
    'Call submit_meeting_plan once with the whole plan.',
  ].join('\n');
}
