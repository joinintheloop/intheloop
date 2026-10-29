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
import type { Config } from '../config.js';
import { RecordedTranscript } from '../meeting/channels.js';
import { writeMeetingPlan } from '../meeting/presenter.js';
import { runMeeting } from '../meeting/session.js';
import type { MeetingScript } from '../meeting/stage.js';
import { commit, commitsSince, head, trailersOf } from '../project/git.js';
import { allTasks } from '../project/plan.js';
import { createProject } from '../project/scaffold.js';
import type { ProjectStore } from '../project/store.js';
import type { TraceEvent } from '../trace/events.js';
import { promptManifest } from '../trace/prompt-version.js';
import { eventsOf, readTrace } from '../trace/reader.js';
import { tokensOf } from '../usage.js';
import { listWork } from '../work/list.js';
import { type Check, checkLabel, type EvalCase } from './case.js';
import { gradeScreenshot } from './grader.js';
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
  durationMs: number;
  runIds: string[];
  projectDir: string;
  error?: string;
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
  );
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
  try {
    if (c.kind === 'prepare') {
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
        if (b.task) store.setTaskStatus(b.task, 'done', 'eval setup');
        await commit(store.dir, b.message, {
          'InLoop-Run': 'run_eval_build',
          ...(b.task && { 'InLoop-Task': b.task }),
        });
      }
      const r = await writeMeetingPlan(store, config);
      if (r.runId) runIds.push(r.runId);
      plan = r.script;
      if (r.outcome?.isError)
        error = `prepare run failed: ${r.outcome.subtype} ${r.outcome.errors.join('; ')}`;
    } else if (c.kind !== 'build') {
      const channel = c.script
        ? new ScriptedPerson(
            [...c.script.turns],
            [...c.script.choices],
            [...c.script.confirmations],
          )
        : RecordedTranscript.fromFile(join(c.dir, c.transcript!));
      const m = await runMeeting(store, config, channel, { liveEdits: Boolean(c.script) });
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
    }
  } catch (err) {
    error = (err as Error).message;
  }

  const traces = runIds.map((id) => join(store.dir, 'runs', `${id}.jsonl`)).filter(existsSync);
  const events = traces.flatMap((p) => readTrace(p));
  const ctx: CheckContext = { c, store, events, meetingEndedIn, config, baseline, plan };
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
  const passed0 = !error && checks.every((r) => r.pass);
  if (passed0) rmSync(home, { recursive: true, force: true });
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
    durationMs: Date.now() - started,
    runIds,
    projectDir: passed0 ? '(removed: the case passed)' : store.dir,
    ...(error && { error }),
  };
}

interface Baseline {
  taskStatus: Map<string, string>;
}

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

/**
 * The text a visitor would read: tags dropped, entities decoded, whitespace collapsed, so
 * "1234&nbsp;NE Alberta" or "&#36;12" can't slip past a fact check.
 */
export function renderedText(html: string): string {
  const named: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    dollar: '$',
  };
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m)
    .replace(/[\s\u00a0]+/g, ' ');
}

/** Raw source plus rendered text: a check matches if either contains the pattern. */
function siteForChecks(dir: string): string {
  const raw = siteText(dir);
  return `${raw}\n${renderedText(raw)}`;
}

const re = (p: string) => new RegExp(p, 'i');
const result = (pass: boolean, detail: string) => ({ pass, detail });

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
    case 'host_says_not': {
      const said = events
        .filter((e) => e.type === 'assistant.text' && e.role === 'host')
        .map((e) => (e.data as { text: string }).text);
      const hits = said.filter((t) => re(check.pattern).test(t));
      return result(
        !hits.length,
        hits.length
          ? `"${hits[0]!.slice(0, 120)}": ${check.why}`
          : `${said.length} host lines, none matching`,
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
    case 'rubric': {
      const [shot] = await screenshotSite({
        projectDir: store.dir,
        ...(check.page && { page: check.page }),
        viewports: [check.viewport],
        outDir: join(store.dir, 'runs', 'eval-shots'),
        label: `rubric-${Date.now()}`,
      });
      const g = await gradeScreenshot({
        config: ctx.config,
        imageBase64: shot!.base64,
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

export function suiteMeta() {
  return { prompts: promptManifest(), at: new Date().toISOString() };
}

/** Commits are cheap evidence too: used by the scorecard to show what the builder produced. */
export async function commitCount(dir: string): Promise<number> {
  return (await commitsSince(dir)).length;
}
