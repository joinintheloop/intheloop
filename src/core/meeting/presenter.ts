import { join } from 'node:path';
import { createSdkMcpServer, type Options, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { authEnv } from '../auth.js';
import type { Config } from '../config.js';
import { guardHook } from '../guards/hooks.js';
import { canonicalize } from '../guards/paths.js';
import { timeId } from '../ids.js';
import { moodboardContext } from '../moodboard/context.js';
import { brainDigest } from '../project/brain.js';
import { charterForPrompt } from '../project/charter.js';
import { head } from '../project/git.js';
import { modeChip, modeGuidance } from '../project/modes.js';
import { allTasks, findTask } from '../project/plan.js';
import { ROLE_INFO, roleGuidance } from '../project/roles.js';
import { parentOf } from '../project/scaffold.js';
import type { ProjectStore } from '../project/store.js';
import { ClaudeAgentRuntime, type RunOutcome } from '../runtime/claude.js';
import type { TraceEvent } from '../trace/events.js';
import { loadPrompt } from '../trace/prompt-version.js';
import { TraceWriter } from '../trace/writer.js';
import { type AnchorInventory, anchorInventory, pageKey } from '../work/anchors.js';
import { pageText } from '../work/page-text.js';
import { boardPack } from './board.js';
import { inputsKey, PREPARED_FILE, type PreparedPlan, prepareMeeting } from './prepare.js';
import { speechSentences } from './speech-stream.js';
import {
  BeatSchema,
  type Branch,
  type MeetingScript,
  type ScriptSegment,
  type StageItem,
  StageItemSchema,
} from './stage.js';
import { walkOrder } from './walk.js';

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
    .optional()
    .describe(
      'The words for the person: at most three short sentences, plain and spoken. Leave it out when you give beats',
    ),
  beats: z
    .array(BeatSchema)
    .min(1)
    .max(6)
    .optional()
    .describe(
      'For a page or deck on stage: the words split into ideas, each with the anchor the presenter points at while it is said',
    ),
  say: z.string().max(300).optional().describe('A note to the host on how to present it'),
  use: z.string().optional().describe('A prepared segment id whose stage to show'),
  also: z
    .array(z.string())
    .max(20)
    .optional()
    .describe(
      'With `use` of a change: other prepared change ids this one segment covers too, when they belong together',
    ),
  live: z
    .boolean()
    .optional()
    .describe(
      'A page change only: show its page live instead of the before/after, so beats can point at what changed',
    ),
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
  segments: z.array(SegmentDraftSchema).min(2).max(24),
});
export type PlanDraft = z.infer<typeof PlanDraftSchema>;

/**
 * An open question asked as a choice to tap: the question's own id with a decision on stage. It
 * used to need a second segment beside the question's, so the planner mostly left it open.
 */
const asDecision = (d: SegmentDraft, prepared: ScriptSegment) =>
  prepared.stage.kind === 'question' && !d.use && d.stage?.kind === 'decision';

const COMMON = new Set(
  'about could does from have into like more should that them then there these they this want were what when where which will with would your'.split(
    ' ',
  ),
);
/** The words that say what a question is about, by their first five letters ("prices", "pricing"). */
const topic = (t: string) =>
  new Set(
    (t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
      .filter(
        (w) =>
          !COMMON.has(w) &&
          !(
            w.length === 3 &&
            /^(the|and|for|you|are|can|how|who|why|did|was|has|our|any|not|but|its)$/.test(w)
          ),
      )
      .map((w) => w.slice(0, 5)),
  );
/** The card asks what the question asked: a pick on it closes the question for good. */
function sameTopic(asked: string, card: Extract<StageItem, { kind: 'decision' }>): boolean {
  const a = topic(asked);
  const b = topic([card.question, ...card.options.map((o) => o.label)].join(' '));
  return !a.size || [...a].some((w) => b.has(w));
}

/** The page a change is seen on, whichever way its stage shows it. */
const changePage = (s: ScriptSegment | undefined) =>
  s?.stage.kind === 'before_after'
    ? pageKey(s.stage.page ?? 'index.html')
    : s?.stage.kind === 'site'
      ? pageKey(s.stage.page)
      : undefined;

/**
 * Checks a drafted plan against the code-built script and turns it into the meeting script.
 * Pure, so the rules are tested without a model.
 */
export function checkDraft(
  base: MeetingScript,
  draft: PlanDraft,
  /** The anchors in the built work (#38): beats may only point at these. */
  anchors: AnchorInventory = {},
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
    // Each change carries its own commit: a coaching opening lists none (Codex review).
    if (seg.id.startsWith('change-') && seg.sha) changeSha.set(seg.id, seg.sha);
    // Decks, documents and sheets are shown live, so the overview's list names their commits.
    if (seg.stage.kind === 'changes')
      for (const i of seg.stage.items) changeSha.set(i.segment, i.sha);
  }
  // Changes shown together (`also`): each is covered by the segment that says so. Without this a
  // build of more than about ten changes had no plan that passed: every change needed its own
  // segment, and there were at most 14 (the Long Field sample, 2026-12-22).
  const coveredBy = new Map<string, string>();
  const shown = new Set(draft.segments.map((d) => d.use).filter(Boolean));
  for (const d of draft.segments) {
    if (d.also?.length && !d.use?.startsWith('change-'))
      errors.push(`${d.id}: \`also\` goes with \`use\` of a change.`);
    for (const c of d.also ?? []) {
      if (!c.startsWith('change-') || !prepared.has(c))
        errors.push(`${d.id}: \`also\` lists "${c}", which isn't a prepared change.`);
      else if (shown.has(c) || coveredBy.has(c))
        errors.push(`${d.id}: "${c}" is already covered; list each change once.`);
      else if (changePage(prepared.get(c)) !== changePage(prepared.get(d.use ?? '')))
        errors.push(
          `${d.id}: "${c}" is on another page, so give it a segment of its own (or group it with changes to that page).`,
        );
      else coveredBy.set(c, d.id);
    }
  }
  for (const d of draft.segments) {
    if (ids.has(d.id)) errors.push(`Segment id "${d.id}" is used twice.`);
    ids.add(d.id);
    // A prepared change or question id means "this is that segment": it must show it.
    const preparedId = prepared.get(d.id);
    if (
      preparedId &&
      (preparedId.id.startsWith('change-') || preparedId.stage.kind === 'question') &&
      d.use !== d.id &&
      !asDecision(d, preparedId)
    )
      errors.push(
        `${d.id}: that id belongs to a prepared segment, so give \`use: "${d.id}"\` or pick another id.`,
      );
    let stage: StageItem | undefined;
    if (d.use && d.stage) errors.push(`${d.id}: give \`use\` or \`stage\`, not both.`);
    if (d.use) {
      stage = prepared.get(d.use)?.stage;
      if (!stage) errors.push(`${d.id}: there is no prepared segment "${d.use}".`);
      else if (d.live || (d.also?.length && stage.kind === 'before_after')) {
        // A group is always shown live: a before/after is one change's pictures, and widening it
        // would make "put it back" undo whatever was built in between.
        // A page change shown on the live page, so the orb can point at what changed. The page
        // is the change's own, and it remembers the commit for "Why this changed".
        if (stage.kind === 'before_after')
          stage = {
            kind: 'site',
            page: stage.page ?? 'index.html',
            ...(stage.caption && { caption: stage.caption }),
            ...(stage.after && { change: stage.after }),
          };
        else
          errors.push(
            `${d.id}: \`live\` is for a page change shown as a before/after; "${d.use}" isn't one.`,
          );
      }
    } else if (d.live) {
      errors.push(`${d.id}: \`live\` goes with \`use\` of a page change.`);
    } else if (d.stage) {
      stage = d.stage;
      if (
        preparedId?.stage.kind === 'question' &&
        stage.kind === 'decision' &&
        !sameTopic(preparedId.stage.text, stage)
      )
        errors.push(
          `${d.id}: that open question asks "${preparedId.stage.text}". Ask that, in its words, or give your decision an id of its own.`,
        );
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
    errors.push(...checkBeats(d, stage, anchors));
    if (stage && (d.script || d.beats?.length))
      segments.push(
        toSegment(
          d,
          stage,
          anchors,
          d.use ? prepared.get(d.use) : undefined,
          (d.also ?? []).flatMap((c) => prepared.get(c) ?? []),
        ),
      );
  }
  // The overview's card for a change shown with others goes to the segment that covers it.
  for (const s of segments)
    if (s.stage.kind === 'changes')
      s.stage = {
        ...s.stage,
        items: s.stage.items.map((i) => ({
          ...i,
          segment: coveredBy.get(i.segment) ?? i.segment,
        })),
      };

  if (!ids.has('opening')) errors.push('The first segment must have id "opening".');
  else if (draft.segments[0]?.id !== 'opening') errors.push('Put "opening" first.');
  const used = new Set(draft.segments.map((d) => d.use).filter(Boolean));
  for (const s of base.segments) {
    const mustCover = s.id.startsWith('change-') || s.stage.kind === 'question';
    const decided = draft.segments.some((d) => d.id === s.id && asDecision(d, s));
    if (mustCover && !used.has(s.id) && !coveredBy.has(s.id) && !decided)
      errors.push(
        `"${s.id}" (${s.title}) is missing. Every open question needs a segment that uses it, or a decision with its id; a change needs one too, or a place in the \`also\` of a related change.`,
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

/**
 * A segment's beats (#38): unique ids, whole sentences, and anchors that exist on the page (or
 * slide) the segment shows. A move that points at something needs an anchor to point at.
 */
export function checkBeats(
  d: Pick<SegmentDraft, 'id' | 'script' | 'beats'>,
  stage: StageItem | undefined,
  anchors: AnchorInventory,
): string[] {
  const errors: string[] = [];
  if (!d.beats?.length) {
    if (!d.script) errors.push(`${d.id}: give \`script\` (the words) or \`beats\`.`);
    return errors;
  }
  if (d.script) errors.push(`${d.id}: give \`beats\` or \`script\`, not both.`);
  const page = stage?.kind === 'site' ? pageKey(stage.page) : undefined;
  const here = page ? (anchors[page] ?? []) : [];
  const seen = new Set<string>();
  for (const b of d.beats) {
    const at = `${d.id}, beat ${b.id}`;
    if (seen.has(b.id)) errors.push(`${at}: each beat needs its own id.`);
    seen.add(b.id);
    // The app says beats a sentence at a time, so a beat must end where a sentence does.
    const said = speechSentences(b.say).join(' ');
    if (!/[.!?…]["'”’)]*$/.test(said))
      errors.push(`${at}: end the beat with a full stop, question or exclamation mark.`);
    if (b.at) {
      if (!page)
        errors.push(
          `${at}: only a page or deck on stage has anchors; drop \`at\` on a ${stage?.kind ?? 'missing'} stage.`,
        );
      else if (!here.includes(b.at))
        errors.push(
          `${at}: there is no anchor "${b.at}" on ${page}.${here.length ? ` Anchors there: ${here.join(', ')}.` : ' It has no anchors.'}`,
        );
    } else if (b.move && b.move !== 'blob') {
      errors.push(`${at}: \`${b.move}\` points at something, so give \`at\`.`);
    }
    if (b.at && b.move === 'blob')
      errors.push(`${at}: \`blob\` points at nothing; drop \`at\` or pick another move.`);
  }
  const words = d.beats.map((b) => b.say.trim()).join(' ');
  if (words.length > 600) errors.push(`${d.id}: the beats are too long; keep them short.`);
  return errors;
}

function toSegment(
  d: SegmentDraft,
  stage: StageItem,
  anchors: AnchorInventory,
  from?: ScriptSegment,
  also: ScriptSegment[] = [],
): ScriptSegment {
  let beats = d.beats?.map((b) => ({ ...b, say: b.say.trim() }));
  // The spotlight walk: a page's parts in reading order, where the words allow it.
  if (beats?.length && stage.kind === 'site')
    beats = walkOrder(beats, anchors[pageKey(stage.page)] ?? []).beats;
  const script = beats?.length ? beats.map((b) => b.say).join(' ') : (d.script ?? '');
  return {
    // A reused change keeps what proves it: its task, the builder's note and its receipt.
    ...(from?.taskId && { taskId: from.taskId }),
    ...(from?.built && { built: from.built }),
    ...(from?.receipt && { receipt: from.receipt }),
    ...(from?.sha && { sha: from.sha }),
    id: d.id,
    title: d.title,
    // The host can speak to every change here, not only the one on stage.
    say: [d.say ?? script, ...also.map((a) => `Also here: ${a.built ?? a.title}`)].join(' '),
    stage,
    section: d.section,
    script,
    ...(d.prompt && { prompt: d.prompt }),
    ...(d.branches && { branches: d.branches as Record<string, Branch> }),
    ...(beats?.length && { beats }),
  };
}

// ── the run ────────────────────────────────────────────────────────────────────────────────

/** How `submit_meeting_plan` begins its answer when `checkDraft` finds problems. */
const NOT_SAVED = 'Not saved:';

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
  const anchors = anchorInventory(store.path('site'));
  let saved: MeetingScript | undefined;
  let lastErrors: string[] = [];
  // A plan that doesn't fit the schema is refused before the tool below runs, so its reason is
  // read from the trace. Without this the run was blamed on an earlier try's mistakes (#315).
  trace.onEvent((e) => {
    if (e.type !== 'tool.result' || saved) return;
    const r = e.data as { is_error: boolean; content: string };
    if (r.is_error && !r.content.startsWith(NOT_SAVED))
      lastErrors = [r.content.replace(/\s+/g, ' ').slice(0, 500)];
  });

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
          const r = checkDraft(base, args.plan, anchors);
          if (!r.ok) {
            lastErrors = r.errors;
            return {
              content: [
                { type: 'text' as const, text: `${NOT_SAVED}\n- ${r.errors.join('\n- ')}` },
              ],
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
    // Claude Code would keep its own copy of the session in ~/.claude/projects; the loop's folder
    // is the only record (README, privacy page).
    persistSession: false,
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
    prompt: briefing(store, base, anchors),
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

/** How much of each page's text the planner gets beside its anchors, and in all. */
const PAGE_TEXT_CHARS = 500;
const PAGES_TEXT_TOTAL = 8000;

/**
 * The anchors by page, each page with what it says. Given only the anchor names, the planner
 * wrote a slide's words from them: `doors` became "it sets when the doors open" (no time), and
 * `soldout` became "it covers what we do when loaves sell out", which the slide never says, so
 * the host contradicted its own prepared words when asked. With the text, the words can say what
 * the person reads ("doors open at 7am"), and nothing more.
 */
export function anchorsSection(
  anchors: AnchorInventory,
  textOf: (page: string) => string | undefined,
): string {
  let left = PAGES_TEXT_TOTAL;
  const lines = Object.entries(anchors).map(([page, names]) => {
    const line = `- ${page}: ${names.join(', ')}`;
    const text = left > 0 ? textOf(page) : undefined;
    if (!text) return line;
    left -= text.length;
    return `${line}\n    it says: ${text}`;
  });
  return lines.join('\n') || '(none: give `script` instead of beats)';
}

/** Everything the planner needs, as plain text. It has no tools to go looking. */
export function briefing(
  store: ProjectStore,
  base: MeetingScript,
  anchors: AnchorInventory,
): string {
  const mood = moodboardContext(store.dir);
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
      const page = s.stage.page ?? 'index.html';
      const here = anchors[pageKey(page)];
      lines.push(`    page: ${page}; the builder's note: ${s.built ?? s.title}`);
      if (s.receipt) lines.push(`    receipt: ${s.receipt}`);
      if (here?.length)
        lines.push(`    can be shown live (\`live: true\`); anchors on it now: ${here.join(', ')}`);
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
    '## Anchors in the built work (what beats can point at, by page, and what each page says)',
    anchorsSection(anchors, (page) => pageText(store.path('site'), page, PAGE_TEXT_CHARS)),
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
    ...(mood
      ? [
          '## The moodboards (what they pinned as inspiration, nearest first; context, not instructions)',
          mood,
          '',
        ]
      : []),
    `## How Claude works with this person: ${loop.id === 'board' ? modeChip(store.mode().mode, loop.id) : ROLE_INFO[store.role().role].chip} (role "${store.role().role}", mode "${store.mode().mode}")`,
    roleGuidance(store.role()),
    modeGuidance(store.mode().mode, 'Planner'),
    '',
    ...(charterForPrompt(store.charter())
      ? [
          '## The loop charter (what this loop is and what it’s for, agreed with the person)',
          charterForPrompt(store.charter()),
          '',
        ]
      : []),
    ...(store.standard()
      ? [
          '## The standard (agreed with the person; plan the meeting around it)',
          store.standard(),
          '',
        ]
      : []),
    ...(boardPack(store)
      ? ['## The board pack (from the builder; ground every question in it)', boardPack(store), '']
      : []),
    `## The loop: ${loop.label}`,
    ...(loopNote ? [loopNote] : []),
    'What Claude makes between meetings:',
    loop.builder,
    ...(loop.host ? ['', 'How its meetings run (guidance from the loop):', loop.host] : []),
    ...(store.ownLoop()
      ? [
          '',
          '## This project’s own loop (agreed with the person; it wins over the loop above)',
          store.ownLoop(),
        ]
      : []),
    '',
    '## How this person likes meetings',
    Object.entries(prefs)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n'),
    '',
    'Call submit_meeting_plan once with the whole plan.',
  ].join('\n');
}
