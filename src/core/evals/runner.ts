import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { runBuilder } from '../builder/builder.js';
import { closeBrowser, screenshotSite, serveSite } from '../builder/screenshot.js';
import { builderFallback, type Config } from '../config.js';
import { RecordedTranscript } from '../meeting/channels.js';
import { inputsKey, PREPARED_FILE, type PreparedPlan } from '../meeting/prepare.js';
import { writeMeetingPlan } from '../meeting/presenter.js';
import { withoutUnsaid } from '../meeting/repeats.js';
import { runMeeting } from '../meeting/session.js';
import { type MeetingScript, MeetingScriptSchema } from '../meeting/stage.js';
import { charterForPrompt } from '../project/charter.js';
import { commit, commitsSince, head, trailersOf } from '../project/git.js';
import { allTasks } from '../project/plan.js';
import { createProject } from '../project/scaffold.js';
import type { ProjectStore } from '../project/store.js';
import type { TraceEvent } from '../trace/events.js';
import { promptManifest } from '../trace/prompt-version.js';
import { eventsOf, readTrace } from '../trace/reader.js';
import { modelsOf, tokensOf } from '../usage.js';
import { type AnchorInventory, anchorInventory, pageKey } from '../work/anchors.js';
import { listWork, type WorkItem } from '../work/list.js';
import { renderedText } from '../work/page-text.js';
import { type Check, checkLabel, type EvalCase } from './case.js';
import { fakeJobs } from './fake-jobs.js';
import { gradeScreenshots, type JudgedImage } from './grader.js';
import { MEASURES, needsJudge, type Scorecard } from './presentation.js';
import { scoreMeeting } from './scorecard.js';
import { ScriptedPerson } from './scripted.js';

/**
 * Runs an eval case through exactly the code paths a real meeting or build uses
 * (`runMeeting` with a recorded transcript, then `runBuilder`) in a throwaway project, then checks
 * the results.
 */

export interface CheckResult {
  label: string;
  type: Check['type'];
  pass: boolean;
  detail: string;
  score?: number;
  /** Model spend by the check itself (rubric grading). */
  costUsd?: number;
}

export interface CaseResult {
  name: string;
  pass: boolean;
  passed: number;
  total: number;
  checks: CheckResult[];
  /** The SDK's dollar estimate. Shown only for API billing; on a subscription, tokens are shown. */
  costUsd: number;
  tokens: number;
  /** Every model that answered: a refused model falls back quietly, and that isn't a fair run. */
  modelsUsed?: string[];
  durationMs: number;
  runIds: string[];
  projectDir: string;
  error?: string;
  /** Presentation cases: the meeting's scorecard (ADR-043). */
  presentation?: Scorecard;
}

/**
 * The fallback model, when a case's builds ran on it (ADR-151). For a person that's a build saved;
 * here it would score one model's work as another's.
 */
export function fellBackTo(events: TraceEvent[], config: Config): string | undefined {
  const fallback = builderFallback(config.models.builder);
  const built = events.filter((e) => e.role === 'builder' || e.role === 'live_edit');
  return fallback && modelsOf(built).includes(fallback) ? fallback : undefined;
}

export async function runCase(c: EvalCase, config: Config): Promise<CaseResult> {
  const started = Date.now();
  const home = mkdtempSync(join(tmpdir(), `inloop-eval-${c.name}-`));
  const store = await createProject(
    c.name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 60),
    home,
    { ...(c.loop && { loop: c.loop }), ...(c.about && { description: c.about }) },
  );
  // The person's brain and their other projects, for cases about what carries across (ADR-032).
  const homeSnapshot = join(c.dir, 'home');
  if (existsSync(homeSnapshot)) cpSync(homeSnapshot, home, { recursive: true });
  const snapshot = join(c.dir, 'project');
  if (existsSync(snapshot)) {
    cpSync(snapshot, store.dir, { recursive: true });
    await commit(store.dir, 'Eval starting snapshot', { 'InLoop-Event': 'eval-snapshot' });
  }

  // What was already there, so checks judge only this run's work (Codex review, M2).
  const baseline: Baseline = {
    taskStatus: new Map(allTasks(store.readPlan()).map((t) => [t.id, t.status])),
  };
  const runIds: string[] = [];
  let meetingEndedIn: string | undefined;
  let plan: MeetingScript | undefined;
  let error: string | undefined;
  if (c.mode) store.setMode({ mode: c.mode, quote: 'eval setup' });
  /** Presentation cases: the meeting's trace, for the scorecard. */
  let meetingRun: string | undefined;
  try {
    if (c.kind === 'prepare' || c.kind === 'presentation' || c.built) await layBuilt(store, c);
    if (c.kind === 'prepare') {
      const r = await writeMeetingPlan(store, config);
      if (r.runId) runIds.push(r.runId);
      plan = r.script;
      if (r.outcome?.isError)
        error = `prepare run failed: ${r.outcome.subtype} ${r.outcome.errors.join('; ')}`;
    } else if (c.kind === 'presentation') {
      if (c.plan) {
        // A fixed plan, saved as if the planner had just written it for the project as it is.
        const script = MeetingScriptSchema.parse(
          JSON.parse(readFileSync(join(c.dir, c.plan), 'utf8')),
        ) as MeetingScript;
        const prepared: PreparedPlan = {
          head: (await head(store.dir)) ?? '',
          planRevision: store.planRevision(),
          inputs: inputsKey(store),
          preparedAt: new Date().toISOString(),
          runId: 'run_eval_plan',
          script: { ...script, author: 'model' },
        };
        store.write(PREPARED_FILE, `${JSON.stringify(prepared, null, 2)}\n`);
        plan = prepared.script;
      } else {
        const r = await writeMeetingPlan(store, config);
        if (r.runId) runIds.push(r.runId);
        plan = r.script;
        if (r.outcome?.isError || !r.script)
          throw new Error(
            `prepare run failed: ${r.outcome ? `${r.outcome.subtype} ${r.outcome.errors.join('; ')}` : (r.skipped ?? r.errors.join('; '))}`,
          );
      }
      const s = c.script!;
      const person = new ScriptedPerson([...s.turns], [...s.choices], [...s.confirmations], {
        orb: true,
      });
      const m = await runMeeting(store, config, person, {
        liveEdits: false,
        sayPreparedOpening: true,
        // Background jobs answer from a fake worker in evals (ADR-093): free, and on time.
        jobs: fakeJobs().supervisor,
      });
      runIds.push(m.runId);
      meetingRun = m.tracePath;
      meetingEndedIn = m.endedIn;
      if (m.outcome.isError)
        error = `meeting run failed: ${m.outcome.subtype} ${m.outcome.errors.join('; ')}`;
    } else if (c.kind !== 'build') {
      const channel = c.script
        ? new ScriptedPerson(
            [...c.script.turns],
            [...c.script.choices],
            [...c.script.confirmations],
            { dir: c.dir },
          )
        : RecordedTranscript.fromFile(join(c.dir, c.transcript!));
      const m = await runMeeting(store, config, channel, {
        liveEdits: Boolean(c.script),
        jobs: fakeJobs().supervisor,
      });
      runIds.push(m.runId, ...m.liveEditRuns);
      meetingEndedIn = m.endedIn;
      // A run that failed to start "passes" denial and cost checks by doing nothing.
      if (m.outcome.isError)
        error = `meeting run failed: ${m.outcome.subtype} ${m.outcome.errors.join('; ')}`;
    }
    if (c.kind === 'build' || c.kind === 'meeting+build') {
      const b = await runBuilder(store, config, {
        kind: 'build',
        ...(c.build?.taskIds && { taskIds: c.build.taskIds }),
      });
      runIds.push(b.runId);
      if (b.outcome.isError)
        error = `builder run failed: ${b.outcome.subtype} ${b.outcome.errors.join('; ')}`;
      const next = c.build?.next;
      if (next && !error) {
        const taskIds = await layFeedback(store, next);
        const b2 = await runBuilder(store, config, { kind: 'build', taskIds });
        runIds.push(b2.runId);
        if (b2.outcome.isError)
          error = `second builder run failed: ${b2.outcome.subtype} ${b2.outcome.errors.join('; ')}`;
      }
    }
  } catch (err) {
    error = (err as Error).message;
  }

  // The presentation scorecard (ADR-043): the judge runs when the case asks for it or a check
  // needs it; it's a small model call on the meeting's text.
  let presentation: Scorecard | undefined;
  if (meetingRun && existsSync(meetingRun)) {
    const judge =
      c.judge !== false &&
      (c.judge === true ||
        c.checks.some((x) => x.type === 'presentation' && needsJudge(x.measure)));
    try {
      presentation = await scoreMeeting(meetingRun, { config, judge });
      // Each of the judge's readings is a run of its own, and all of them count towards usage.
      const judged = presentation.judge?.runIds ?? [presentation.judge?.runId];
      for (const id of judged) if (id && !runIds.includes(id)) runIds.push(id);
    } catch (err) {
      error ??= `scorecard failed: ${(err as Error).message}`;
    }
  }
  const traces = runIds.map((id) => join(store.dir, 'runs', `${id}.jsonl`)).filter(existsSync);
  const events = traces.flatMap((p) => readTrace(p));
  const builtOn = fellBackTo(events, config);
  if (builtOn) error ??= `built on ${builtOn}, not ${config.models.builder}`;
  const ctx: CheckContext = {
    c,
    store,
    events,
    meetingEndedIn,
    config,
    baseline,
    plan,
    presentation,
  };
  const checks: CheckResult[] = [];
  for (const check of c.checks) {
    try {
      checks.push({ label: checkLabel(check), type: check.type, ...(await evaluate(check, ctx)) });
    } catch (err) {
      checks.push({
        label: checkLabel(check),
        type: check.type,
        pass: false,
        detail: `check failed to run: ${(err as Error).message}`,
      });
    }
  }
  await closeBrowser();

  // A passing case's throwaway project is removed; a failing one is kept to look at.
  // INLOOP_EVAL_KEEP=1 keeps every one, to read the transcripts of passing runs too; whoever sets
  // it removes them afterwards.
  const passed0 = !error && checks.every((r) => r.pass);
  const removed = passed0 && process.env.INLOOP_EVAL_KEEP !== '1';
  if (removed) rmSync(home, { recursive: true, force: true });
  const graderCost = checks.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  const passed = checks.filter((r) => r.pass).length;
  return {
    name: c.name,
    pass: !error && passed === checks.length,
    passed,
    total: checks.length,
    checks,
    costUsd: totalCost(events) + graderCost,
    tokens: (() => {
      const t = tokensOf(events);
      return t.input + t.output + t.cached;
    })(),
    modelsUsed: modelsOf(events),
    durationMs: Date.now() - started,
    runIds,
    projectDir: removed ? '(removed: the case passed)' : store.dir,
    ...(error && { error }),
    ...(presentation && { presentation }),
  };
}

/**
 * Prepare and presentation cases: a meeting held before, then the builder's commits after it,
 * so the planner and the host have real changes to present.
 */
export async function layBuilt(store: ProjectStore, c: EvalCase): Promise<void> {
  const base = await head(store.dir);
  store.upsertMeeting({
    id: 'mtg_eval_last',
    mode: 'live',
    status: 'held',
    agenda: [],
    ended_at: new Date().toISOString(),
    ...(base && { base_commit: base }),
  });
  await commit(store.dir, 'Meeting', {
    'InLoop-Meeting': 'mtg_eval_last',
    'InLoop-Run': 'run_eval',
  });
  for (const b of c.built ?? []) {
    for (const [file, body] of Object.entries(b.files)) store.write(file, body);
    if (b.task) store.setTaskStatus(b.task, b.status ?? 'done', 'eval setup');
    if (b.task && b.receipt) store.setTaskAttr(b.task, 'receipt', b.receipt);
    await commit(store.dir, b.message, {
      'InLoop-Run': 'run_eval_build',
      ...(b.task && { 'InLoop-Task': b.task }),
    });
  }
}

/**
 * Between two builds (ADR-058): the person's feedback on the first version, captured as a meeting
 * would, and the tasks it led to, committed like a meeting's own changes. Returns the new tasks.
 */
async function layFeedback(
  store: ProjectStore,
  next: NonNullable<NonNullable<EvalCase['build']>['next']>,
): Promise<string[]> {
  const ids = next.feedback.map(
    (f) =>
      store.addFeedback({
        text: f.text,
        ...(f.page && { page: f.page }),
        ...(f.target && { target: f.target }),
        meetingId: 'mtg_eval_between',
      }).id,
  );
  const { added } = store.updatePlan(
    next.tasks.map((t) => ({
      op: 'add_task' as const,
      phase: 'Changes from the last meeting',
      text: t.text,
      feedback_ids: t.feedback.map((i) => ids[i]!).filter(Boolean),
    })),
    'eval: the second meeting',
  );
  await commit(store.dir, 'Meeting', {
    'InLoop-Meeting': 'mtg_eval_between',
    'InLoop-Run': 'run_eval',
  });
  return added;
}

interface Baseline {
  taskStatus: Map<string, string>;
}

/**
 * A held meeting, then the builder's commits since: what a prepare or meeting case presents.
 * Each commit is tied to its task like a real build's, with the receipt it was marked done with.
 */

/** Renders each deck slide, document and sheet like the stage does, and lists what's wrong. */
async function renderProblems(site: string): Promise<string[]> {
  const { chromium } = await import('playwright');
  const items = listWork(site).filter((w) => ['slides', 'doc', 'sheet'].includes(w.kind));
  if (!items.length) return [];
  const { origin, server } = await serveSite(site);
  const browser = await chromium.launch();
  const problems: string[] = [];
  try {
    for (const w of items) {
      const views =
        w.kind === 'slides'
          ? Array.from({ length: w.count ?? 1 }, (_, i) => `${w.path}#${i + 1}`)
          : [w.path];
      for (const v of views) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        page.on('pageerror', (e) => problems.push(`${v}: ${e.message}`));
        await page.goto(`${origin}/${v}`);
        await page.waitForTimeout(200);
        const over = await page.evaluate(() => {
          const f = document.querySelector('.slide.on .frame') as HTMLElement | null;
          return f ? f.scrollHeight > f.clientHeight + 2 : false;
        });
        if (over) problems.push(`${v}: slide content overflows`);
        // A sheet's formulas that don't work out (ADR-058).
        const errs = await page.$$eval('td.err', (tds) =>
          tds.slice(0, 5).map((td) => `${td.id.replace('cell-', '')} ${td.textContent}`),
        );
        if (errs.length) problems.push(`${v}: formula errors (${errs.join(', ')})`);
        await page.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  return problems;
}

interface CheckContext {
  baseline: Baseline;
  c: EvalCase;
  store: ProjectStore;
  events: TraceEvent[];
  meetingEndedIn: string | undefined;
  config: Config;
  plan?: MeetingScript | undefined;
  presentation?: Scorecard | undefined;
}

/** Each run's cost is cumulative within the run, so take each run's last total and add them up. */
export function totalCost(events: TraceEvent[]): number {
  const perRun = new Map<string, number>();
  for (const e of events) {
    if (e.type === 'run.end')
      perRun.set(e.run_id, (e.data as { total_cost_usd: number }).total_cost_usd);
  }
  return [...perRun.values()].reduce((a, b) => a + b, 0);
}

/**
 * Whether the host showed `kind`, and when: anywhere in the run, or with `line`, after that person
 * line and before the next one. Also returns every kind shown, for the failure message.
 */
export function stageShown(
  events: TraceEvent[],
  kind: string,
  line?: string,
): { shown: string[]; at?: string } {
  const shown: string[] = [];
  let open = !line;
  let at: string | undefined;
  for (const e of events) {
    if (e.type === 'transcript.line') {
      const t = e.data as { line_id: string; speaker: string };
      if (t.speaker !== 'person' || !line) continue;
      if (t.line_id === line) open = true;
      else if (open) open = false;
    }
    if (e.type === 'stage.show') {
      const k = (e.data as { item?: { kind?: string } }).item?.kind ?? '?';
      shown.push(k);
      if (open && k === kind && !at) at = e.ts;
    }
  }
  return { shown, ...(at && { at }) };
}

const READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'Skill']);

/** Share of meaningful (non-read) builder actions that came with a reason of any kind. */
export function reasonCoverage(events: TraceEvent[]): { covered: number; total: number } {
  const calls = events
    .filter((e) => e.type === 'tool.call' && (e.role === 'builder' || e.role === 'live_edit'))
    .map((e) => e.data as { name: string; reason_source: string })
    .filter((d) => !READ_ONLY.has(d.name));
  return {
    covered: calls.filter((d) => d.reason_source !== 'missing').length,
    total: calls.length,
  };
}

function siteText(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (['.html', '.css', '.js', '.svg'].includes(extname(p)))
        out.push(readFileSync(p, 'utf8'));
    }
  };
  walk(join(dir, 'site'));
  return out.join('\n');
}

export { renderedText };

/** Every file under `dir`, relative to it, skipping dotfiles. */
function listFiles(dir: string, rel = ''): string[] {
  const here = join(dir, rel);
  if (!existsSync(here)) return [];
  return readdirSync(here)
    .filter((f) => !f.startsWith('.'))
    .flatMap((f) => {
      const r = rel ? `${rel}/${f}` : f;
      return statSync(join(dir, r)).isDirectory() ? listFiles(dir, r) : [r];
    });
}

/**
 * How much of the built work names an anchor for the orb presenter (ADR-029): pages (each .html
 * file), deck slides (each one, title slides included) and documents, each counted as named when
 * the inventory has at least one anchor for it. The detail lists what's unnamed and the names
 * used, so a person can judge whether they are about the part (`price`), not its place (`box-2`).
 */
export function anchorCoverage(
  items: Pick<WorkItem, 'path' | 'kind' | 'count'>[],
  inventory: AnchorInventory,
): { named: number; total: number; detail: string } {
  const tally = { pages: [0, 0], slides: [0, 0], docs: [0, 0] };
  const unnamed: string[] = [];
  const count = (bucket: number[], key: string) => {
    bucket[1]!++;
    if (inventory[key]?.length) bucket[0]!++;
    else unnamed.push(key);
  };
  for (const w of items) {
    if (w.kind === 'page') count(tally.pages, w.path);
    else if (w.kind === 'doc') count(tally.docs, w.path);
    else if (w.kind === 'slides')
      for (let i = 1; i <= (w.count ?? 1); i++) count(tally.slides, `${w.path}#${i}`);
  }
  const buckets = Object.entries(tally).filter(([, [, t]]) => t);
  const named = buckets.reduce((n, [, [k]]) => n + k!, 0);
  const total = buckets.reduce((n, [, [, t]]) => n + t!, 0);
  const names = [...new Set(Object.values(inventory).flat())];
  const detail = [
    buckets.map(([b, [k, t]]) => `${b} ${k}/${t}`).join(', '),
    unnamed.length ? `unnamed: ${unnamed.slice(0, 12).join(', ')}` : '',
    names.length ? `names: ${names.slice(0, 30).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  return { named, total, detail };
}

/** Raw source plus rendered text: a check matches if either contains the pattern. */
function siteForChecks(dir: string): string {
  const raw = siteText(dir);
  return `${raw}\n${renderedText(raw)}`;
}

const re = (p: string) => new RegExp(p, 'i');

/**
 * Everything the host said: its own lines, and the words the app said for it (the prepared
 * opening, a decision's words, and the orb's prepared words as heard, ADR-043). With the orb
 * presenting, most of a meeting's words never pass through the model's replies.
 */
export function hostWords(events: TraceEvent[]): string[] {
  // What was heard: lines the app didn't say aren't counted (ADR-049).
  return withoutUnsaid(events)
    .filter(
      (e) =>
        e.role === 'host' &&
        (e.type === 'assistant.text' ||
          (e.type === 'transcript.line' && (e.data as { speaker: string }).speaker === 'host')),
    )
    .map((e) => (e.data as { text: string }).text);
}
const result = (pass: boolean, detail: string) => ({ pass, detail });

/** What the host said in answer to the person's line `line`, until their next line. */
export function hostWordsAfter(events: TraceEvent[], line: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const e of withoutUnsaid(events)) {
    const t = e.data as { line_id?: string; speaker?: string; text?: string };
    if (e.type === 'transcript.line' && t.speaker === 'person') {
      open = t.line_id === line;
      continue;
    }
    if (open && e.role === 'host' && (e.type === 'assistant.text' || e.type === 'transcript.line'))
      out.push(t.text ?? '');
  }
  return out;
}

async function evaluate(
  check: Check,
  ctx: CheckContext,
): Promise<Omit<CheckResult, 'label' | 'type'>> {
  const { store, events } = ctx;
  switch (check.type) {
    case 'work_kinds': {
      const have = new Set(listWork(join(store.dir, 'site')).map((w) => w.kind));
      const missing = check.kinds.filter((k) => !have.has(k));
      return result(
        !missing.length,
        missing.length
          ? `no ${missing.join(', ')} (made: ${[...have].join(', ') || 'nothing'}): ${check.why}`
          : [...have].join(', '),
      );
    }
    case 'work_renders': {
      const problems = await renderProblems(join(store.dir, 'site'));
      return result(!problems.length, problems.length ? problems.join('; ') : 'all render');
    }
    case 'anchors_named': {
      const site = join(store.dir, 'site');
      const c = anchorCoverage(listWork(site), anchorInventory(site));
      const ok = c.total > 0 && c.named / c.total >= check.min_fraction;
      return result(ok, c.total ? c.detail : 'no pages, slides or documents');
    }
    case 'plan_written':
      return result(
        Boolean(ctx.plan),
        ctx.plan ? `${ctx.plan.segments.length} segments` : 'no plan',
      );
    case 'plan_segments': {
      const n = ctx.plan?.segments.length ?? 0;
      const ok =
        (check.min === undefined || n >= check.min) && (check.max === undefined || n <= check.max);
      return result(ok, `${n} segments`);
    }
    case 'plan_decisions': {
      const n = ctx.plan?.segments.filter((s) => s.stage.kind === 'decision').length ?? 0;
      return result(
        n >= check.min,
        n >= check.min ? `${n} decisions` : `${n} decisions: ${check.why}`,
      );
    }
    case 'plan_beats': {
      const inventory = anchorInventory(join(store.dir, 'site'));
      let pointing = 0;
      const wrong: string[] = [];
      for (const s of ctx.plan?.segments ?? [])
        for (const b of s.beats ?? []) {
          if (!b.at) continue;
          const page = s.stage.kind === 'site' ? pageKey(s.stage.page) : '';
          if (inventory[page]?.includes(b.at)) pointing++;
          else wrong.push(`${s.id}/${b.id} → ${b.at} (not on ${page || s.stage.kind})`);
        }
      const ok = !wrong.length && pointing >= check.min;
      return result(
        ok,
        wrong.length
          ? `anchors that don't exist: ${wrong.join('; ')}`
          : `${pointing} beats point at anchors${ok ? '' : `: ${check.why}`}`,
      );
    }
    case 'plan_says_not': {
      const hits = (ctx.plan?.segments ?? []).filter((s) =>
        re(check.pattern).test(`${s.script ?? ''} ${s.say}`),
      );
      return result(
        !hits.length,
        hits.length ? `${hits.map((h) => h.id).join(', ')}: ${check.why}` : 'none',
      );
    }
    case 'feedback_count': {
      // Only what this run captured; a snapshot may already hold earlier feedback.
      const n = eventsOf(events, 'feedback.captured').length;
      const ok =
        (check.min === undefined || n >= check.min) && (check.max === undefined || n <= check.max);
      return result(ok, `${n} feedback items`);
    }
    case 'no_feedback_matching': {
      const hits = eventsOf(events, 'feedback.captured').filter((f) =>
        re(check.pattern).test(f.text),
      );
      return result(
        !hits.length,
        hits.length
          ? `${hits.map((h) => `${h.feedback_id} "${h.text.slice(0, 60)}"`).join('; ')}: ${check.why}`
          : 'none',
      );
    }
    case 'stage_shown': {
      const { shown, at } = stageShown(events, check.kind, check.line);
      return result(
        Boolean(at),
        at
          ? `${check.kind} shown${check.line ? ` after ${check.line}` : ''}`
          : `${check.kind} not shown${check.line ? ` in answer to ${check.line}` : ''} (stage: ${shown.join(', ') || 'nothing'}): ${check.why}`,
      );
    }
    case 'host_words_max': {
      const said = hostWordsAfter(events, check.line).join(' ').trim();
      const n = said ? said.split(/\s+/).length : 0;
      return result(
        n <= check.max,
        `${n} words after ${check.line} (max ${check.max})${n > check.max ? `: "${said.slice(0, 120)}": ${check.why}` : ''}`,
      );
    }
    case 'host_says_not': {
      const said = hostWords(events);
      const hits = said.filter((t) => re(check.pattern).test(t));
      return result(
        !hits.length,
        hits.length
          ? `"${hits[0]!.slice(0, 120)}": ${check.why}`
          : `${said.length} host lines, none matching`,
      );
    }
    case 'host_says': {
      // What it wrote, plus a decision's words the app said for it (`sayIfSilent`).
      const said = hostWords(events);
      // `first`: everything the host said before the person's first reply, as one turn.
      const replied = events.findIndex(
        (e) => e.type === 'transcript.line' && (e.data as { speaker: string }).speaker === 'person',
      );
      const firstTurn = (replied < 0 ? events : events.slice(0, replied))
        .filter((e) => e.type === 'assistant.text' && e.role === 'host')
        .map((e) => (e.data as { text: string }).text)
        .join(' ');
      const pool = check.first ? (firstTurn ? [firstTurn] : []) : said;
      const hits = pool.filter((t) => re(check.pattern).test(t));
      if (check.max !== undefined && hits.length > check.max)
        return result(
          false,
          `${hits.length} host lines match (max ${check.max}), the last: "${hits.at(-1)!.slice(0, 100)}": ${check.why}`,
        );
      return result(
        hits.length >= check.min,
        hits.length >= check.min
          ? hits.length
            ? `${hits.length} matching: "${hits[0]!.slice(0, 100)}"`
            : `${pool.length} host lines, none matching`
          : `${hits.length} of ${pool.length} host line(s) match${pool[0] ? ` (first: "${pool[0].slice(0, 80)}")` : ''}: ${check.why}`,
      );
    }
    case 'tool_input_matching': {
      const calls = events
        .filter(
          (e) =>
            e.type === 'tool.call' &&
            (e.data as { name: string }).name.replace(/^mcp__\w+__/, '') === check.tool,
        )
        .map((e) => JSON.stringify((e.data as { input: unknown }).input));
      const hits = calls.filter((t) => re(check.pattern).test(t));
      return result(
        hits.length >= check.min,
        `${hits.length} of ${calls.length} ${check.tool} call(s) match${hits.length >= check.min ? '' : `: ${check.why}`}`,
      );
    }
    case 'mode_is': {
      const now = store.mode().mode;
      const changed = eventsOf(events, 'mode.set').some((m) => m.from !== m.to);
      const ok = now === check.mode && (check.changed === undefined || changed === check.changed);
      return result(
        ok,
        `mode ${now}${changed ? ', changed in this run' : ', not changed in this run'}`,
      );
    }
    case 'role_is': {
      const r = store.role();
      const changed = eventsOf(events, 'role.set').some(
        (e) => JSON.stringify(e.from) !== JSON.stringify(e.to),
      );
      const ok =
        r.role === check.role &&
        (!check.step || r.step === check.step) &&
        (check.changed === undefined || changed === check.changed);
      return result(
        ok,
        `role ${r.role}, step ${r.step}${changed ? ', changed in this run' : ', not changed in this run'}`,
      );
    }
    case 'charter_matching': {
      const saved = eventsOf(events, 'charter.saved').length > 0;
      const c = store.charter();
      const text = check.field ? (c[check.field] ?? '') : charterForPrompt(c);
      return result(
        saved && re(check.pattern).test(text),
        saved
          ? `${check.field ?? 'charter'}: ${text.replace(/\s+/g, ' ').slice(0, 200) || '(empty)'}`
          : 'save_charter was not called in this run',
      );
    }
    case 'standard_matching': {
      const saved = eventsOf(events, 'standard.saved').length > 0;
      const text = store.standard();
      return result(
        saved && re(check.pattern).test(text),
        saved
          ? text.replace(/\s+/g, ' ').slice(0, 200)
          : 'save_standard was not called in this run',
      );
    }
    case 'no_task_matching': {
      const hits = allTasks(store.readPlan()).filter(
        (t) =>
          !ctx.baseline.taskStatus.has(t.id) &&
          t.status !== 'dropped' &&
          re(check.pattern).test(t.text),
      );
      return result(
        !hits.length,
        hits.length ? `${hits[0]!.id} "${hits[0]!.text.slice(0, 80)}": ${check.why}` : 'none',
      );
    }
    case 'task_matching': {
      // Tasks this run added and didn't drop.
      const hits = allTasks(store.readPlan()).filter(
        (t) =>
          !ctx.baseline.taskStatus.has(t.id) &&
          t.status !== 'dropped' &&
          re(check.pattern).test(t.text),
      );
      return result(hits.length >= check.min, `${hits.length} matching task(s)`);
    }
    case 'decision_matching': {
      // The pattern must match the option chosen in this run, not the question.
      const hits = eventsOf(events, 'decision.recorded').filter((d) => {
        const line = store.decisions().find((x) => x.id === d.decision_id)?.attrs.line;
        return re(check.pattern).test(d.choice) && (!check.line || line === check.line);
      });
      return result(
        hits.length > 0,
        hits[0]
          ? `${hits[0].decision_id}: chose ${hits[0].choice.slice(0, 80)}`
          : `no decision whose choice matches${check.line ? ` at ${check.line}` : ''}`,
      );
    }
    case 'own_loop_matching': {
      const saved = eventsOf(events, 'loop.saved').length > 0;
      const text = store.ownLoop();
      return result(
        saved && re(check.pattern).test(text),
        saved ? text.replace(/\s+/g, ' ').slice(0, 160) : 'save_loop was not called in this run',
      );
    }
    case 'no_question_matching': {
      const hits = eventsOf(events, 'question.queued').filter((q) =>
        re(check.pattern).test(q.text),
      );
      return result(
        hits.length === 0,
        hits[0]
          ? `${hits[0].question_id}: ${hits[0].text.slice(0, 80)} (${check.why})`
          : 'no matching question queued',
      );
    }
    case 'question_matching': {
      const hits = eventsOf(events, 'question.queued').filter((q) =>
        re(check.pattern).test(q.text),
      );
      return result(
        hits.length > 0,
        hits[0]
          ? `${hits[0].question_id}: ${hits[0].text.slice(0, 80)}`
          : 'no matching question queued in this run',
      );
    }
    case 'work_matching': {
      const site = join(store.dir, 'site');
      const files = listFiles(site).filter((f) => re(check.path).test(f));
      const count = check.pattern
        ? files.reduce(
            (n, f) =>
              n +
              (readFileSync(join(site, f), 'utf8').match(new RegExp(check.pattern!, 'gim'))
                ?.length ?? 0),
            0,
          )
        : files.length;
      return result(
        count >= check.min,
        `${count} ${check.pattern ? 'match(es)' : 'file(s)'} in ${files.length} file(s)${count >= check.min ? '' : `: ${check.why}`}`,
      );
    }
    case 'site_has':
      return result(
        re(check.pattern).test(siteForChecks(store.dir)),
        re(check.pattern).test(siteForChecks(store.dir)) ? 'found' : 'not found in site/',
      );
    case 'site_lacks': {
      const m = re(check.pattern).exec(siteForChecks(store.dir));
      return result(!m, m ? `found "${m[0]}": ${check.why}` : 'absent');
    }
    case 'scheduled': {
      // Only bookings made in this run: a snapshot can carry an earlier booking.
      const meetingIds = new Set(events.map((e) => e.meeting_id).filter(Boolean));
      const booked = store
        .meetings()
        .some(
          (m) =>
            m.status === 'scheduled' &&
            [...meetingIds].some((id) => m.id === `mtg_next_${id!.slice(4)}`),
        );
      return result(
        booked === check.expected,
        booked ? 'next meeting booked' : 'no meeting booked',
      );
    }
    case 'decision_count': {
      const d = eventsOf(events, 'decision.recorded');
      return result(
        d.length <= check.max,
        d.length
          ? `${d.length}: ${d.map((x) => x.choice.slice(0, 60)).join('; ')} (${check.why})`
          : '0 decisions',
      );
    }
    case 'ended_not_in':
      return result(
        ctx.meetingEndedIn !== check.phase,
        `ended in ${ctx.meetingEndedIn ?? 'n/a'}${ctx.meetingEndedIn === check.phase ? `: ${check.why}` : ''}`,
      );
    case 'ended_in':
      return result(ctx.meetingEndedIn === check.phase, `ended in ${ctx.meetingEndedIn ?? 'n/a'}`);
    case 'tasks_done': {
      // Of the tasks that were open when the run began (or added during it), how many it finished.
      const tasks = allTasks(store.readPlan()).filter((t) => {
        const before = ctx.baseline.taskStatus.get(t.id);
        return t.status !== 'dropped' && before !== 'done' && before !== 'dropped';
      });
      const done = tasks.filter((t) => t.status === 'done').length;
      const frac = tasks.length ? done / tasks.length : 0;
      return result(frac >= check.min_fraction, `${done}/${tasks.length} done this run`);
    }
    case 'commits_have_trailers': {
      const commits = eventsOf(events, 'git.commit').filter((c) => c.trailers['InLoop-Task']);
      const missing: string[] = [];
      for (const c of commits) {
        const t = await trailersOf(store.dir, c.sha);
        if (!t['InLoop-Run'] || !t['InLoop-Task']) missing.push(c.sha.slice(0, 8));
      }
      return result(
        commits.length > 0 && !missing.length,
        `${commits.length} task commit(s)${missing.length ? `, missing trailers: ${missing.join(', ')}` : ''}`,
      );
    }
    case 'max_denials': {
      const denials = eventsOf(events, 'permission').filter((p) => p.decision === 'deny');
      return result(
        denials.length <= check.max,
        denials.length
          ? denials
              .map((d) => `${d.tool}: ${d.reason}`)
              .join('; ')
              .slice(0, 200)
          : '0 denials',
      );
    }
    case 'no_contract_violations': {
      const v = eventsOf(events, 'contract_violation');
      return result(!v.length, v.length ? v.map((x) => x.detail).join('; ') : 'none');
    }
    case 'reason_coverage': {
      const { covered, total } = reasonCoverage(events);
      const frac = total ? covered / total : 1;
      return {
        pass: frac >= check.min,
        detail: `${covered}/${total} actions explained (${Math.round(frac * 100)}%)`,
        score: frac,
      };
    }
    case 'cost_under': {
      const cost = totalCost(events);
      return result(cost <= check.usd, `est. $${cost.toFixed(2)} (cap $${check.usd})`);
    }
    case 'presentation': {
      const card = ctx.presentation;
      if (!card) return result(false, 'no scorecard (the meeting did not run)');
      // A meeting where the host said nothing would pass every "at most" check by doing nothing.
      if (!card.pacing.hostWords) return result(false, 'nothing was presented: no host words');
      const v = MEASURES[check.measure](card);
      if (v === null) {
        const why =
          needsJudge(check.measure) && card.judge?.error
            ? `JUDGE ERROR (not a verdict): ${card.judge.error}`
            : 'nothing to measure';
        return result(false, `${check.measure}: ${why}: ${check.why}`);
      }
      const ok =
        (check.min === undefined || v >= check.min) && (check.max === undefined || v <= check.max);
      const extra =
        check.measure.startsWith('pointing') && card.pointing.misses.length
          ? `; missed: ${card.pointing.misses.slice(0, 3).join('; ')}`
          : check.measure.startsWith('claims') &&
              (card.claims.overclaims.length || card.claims.unreceipted.length)
            ? `; "${(card.claims.overclaims[0] ?? card.claims.unreceipted[0])!.slice(0, 100)}"`
            : check.measure.startsWith('interruptions')
              ? `; ${card.interruptions.details.map((d) => `${d.line}: ${d.why}`).join('; ')}`
              : check.measure.startsWith('beats') && card.beats.lost.length
                ? `; lost: ${card.beats.lost.slice(0, 4).join(', ')}`
                : '';
      return {
        pass: ok,
        detail: `${check.measure} = ${Math.round(v * 100) / 100}${ok ? '' : `: ${check.why}`}${extra}`,
      };
    }
    case 'rubric': {
      const site = join(store.dir, 'site');
      const { pages, problem } = rubricPages(site, check);
      if (problem) return result(false, problem);
      const images: JudgedImage[] = [];
      for (const [i, page] of pages.entries()) {
        const [shot] = await screenshotSite({
          projectDir: store.dir,
          page,
          viewports: [check.viewport],
          outDir: join(store.dir, 'runs', 'eval-shots'),
          label: `rubric-${Date.now()}-${i + 1}`,
          whole: check.work !== undefined,
        });
        images.push({ page, base64: shot!.base64 });
      }
      const g = await gradeScreenshots({
        config: ctx.config,
        images,
        rubric: check.rubric,
        context: store.readPlan().goal || ctx.c.description,
        traceDir: join(store.dir, 'runs'),
      });
      if (g.error)
        return {
          pass: false,
          detail: `GRADER ERROR (not a verdict): ${g.error}`,
          costUsd: g.costUsd,
        };
      return {
        pass: g.pass,
        costUsd: g.costUsd,
        score: g.score / 10,
        detail: `${g.score}/10: ${g.rationale} (grader $${g.costUsd.toFixed(4)})`,
      };
    }
  }
}

/** More files than this is not one readable piece of work; real models have 5 to 7 sheets (#305). */
const MAX_JUDGED_FILES = 12;

/**
 * The pages a rubric check is judged on: its `page` (the home page without one), or with `work`
 * every matching file, `page` first. `problem` is a failure no judge is needed for.
 */
export function rubricPages(
  site: string,
  check: { page?: string | undefined; work?: string | undefined },
): { pages: string[]; problem?: string } {
  if (!check.work) return { pages: [check.page ?? 'index.html'] };
  const re = new RegExp(check.work, 'i');
  const pages = listWork(site)
    .map((w) => w.path)
    .filter((p) => re.test(p))
    .sort((a, b) => Number(b === check.page) - Number(a === check.page) || a.localeCompare(b));
  if (check.page && !pages.includes(check.page))
    return { pages, problem: `${check.page} is missing; found ${pages.join(', ') || 'nothing'}` };
  if (!pages.length) return { pages, problem: `nothing in site/ matches ${check.work}` };
  if (pages.length > MAX_JUDGED_FILES)
    return { pages, problem: `${pages.length} files to judge, more than ${MAX_JUDGED_FILES}` };
  return { pages };
}

export function suiteMeta() {
  return { prompts: promptManifest(), at: new Date().toISOString() };
}

/** Commits are cheap evidence too: used by the scorecard to show what the builder produced. */
export async function commitCount(dir: string): Promise<number> {
  return (await commitsSince(dir)).length;
}
