import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Config, inloopHome } from './config.js';
import type { TraceEvent } from './trace/events.js';

/**
 * How usage is shown depends on how the person pays.
 *
 * - **Subscription** (their own Claude login): nothing is charged per call, so dollar figures
 *   would mislead. Show plan usage instead: how much of the 5-hour and weekly windows is used
 *   (reported by the SDK's rate_limit_event), plus tokens per run.
 * - **API key / gateway**: show estimated dollars.
 *
 * Plan usage is account-wide, so it also counts the builder's work between meetings, which is
 * where most usage goes. Traces still record the SDK's dollar estimate for budget guards.
 */

export type Billing = 'subscription' | 'api';

export function billingMode(config: Config): Billing {
  return config.auth.mode === 'inherit-local-cli' ? 'subscription' : 'api';
}

export interface PlanWindow {
  utilization: number;
  resetsAt?: number;
}

export interface PlanUsage {
  fiveHour?: PlanWindow;
  week?: PlanWindow;
  status?: string;
  /**
   * The limit that refused work, with its reset (B6): any of the plan's limits (a model's own
   * weekly one too), and reported even without a utilization.
   */
  refused?: { type?: string; resetsAt: number };
  at: string;
}

const usageFile = () => join(inloopHome(), '.inloop', 'plan-usage.json');

/** Reads the SDK's rate_limit_event shape (its window details aren't in the published types). */
export function planUsageFromEvent(info: unknown): PlanUsage | undefined {
  const i = info as {
    status?: string;
    unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>;
    rateLimitType?: string;
    utilization?: number;
    resetsAt?: number;
  };
  const w = i?.unifiedWindows;
  const win = (x?: { utilization?: number; resetsAt?: number }) =>
    x?.utilization === undefined
      ? undefined
      : { utilization: x.utilization, ...(x.resetsAt && { resetsAt: x.resetsAt }) };
  const fiveHour = win(w?.five_hour) ?? (i?.rateLimitType === 'five_hour' ? win(i) : undefined);
  const week = win(w?.seven_day) ?? (i?.rateLimitType === 'seven_day' ? win(i) : undefined);
  const refused =
    i?.status === 'rejected' && typeof i.resetsAt === 'number'
      ? { ...(i.rateLimitType && { type: i.rateLimitType }), resetsAt: i.resetsAt }
      : undefined;
  if (!fiveHour && !week && !refused) return undefined;
  return {
    ...(fiveHour && { fiveHour }),
    ...(week && { week }),
    ...(i.status && { status: i.status }),
    ...(refused && { refused }),
    at: new Date().toISOString(),
  };
}

/** Used up: the plan's own report rounds, so a window at 98% has stopped work before. */
const FULL = 0.98;
/** The weekly window is the longest; a reset further off than that is a bad report. */
const LONGEST = 8 * 86_400_000;

/**
 * When a plan limit that stopped a build lifts (B6), in epoch milliseconds: the reset of the
 * window that's used up, or the later one when both are. Undefined when the last report shows
 * neither used up (and the plan didn't refuse), or its reset is past or more than a week off.
 */
export function limitResetAt(u: PlanUsage | undefined, now = Date.now()): number | undefined {
  if (!u) return undefined;
  // The plan said which limit refused, and when it resets: that's the one to wait for.
  const r = u.refused?.resetsAt ? u.refused.resetsAt * 1000 : 0;
  if (r > now && r - now <= LONGEST) return r;
  const windows = [u.fiveHour, u.week].flatMap((w) =>
    w?.resetsAt && w.resetsAt * 1000 > now && w.resetsAt * 1000 - now <= LONGEST
      ? [{ utilization: w.utilization, at: w.resetsAt * 1000 }]
      : [],
  );
  const full = windows.filter((w) => w.utilization >= FULL);
  if (full.length) return Math.max(...full.map((w) => w.at));
  // Refused with neither window reported full: the fullest one is what stopped it.
  if (u.status === 'rejected' && windows.length)
    return windows.reduce((a, b) => (b.utilization > a.utilization ? b : a)).at;
  return undefined;
}

export function savePlanUsage(u: PlanUsage): void {
  mkdirSync(dirname(usageFile()), { recursive: true });
  writeFileSync(usageFile(), `${JSON.stringify(u, null, 2)}\n`);
}

export function lastPlanUsage(): PlanUsage | undefined {
  try {
    return existsSync(usageFile())
      ? (JSON.parse(readFileSync(usageFile(), 'utf8')) as PlanUsage)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface Tokens {
  input: number;
  output: number;
  cached: number;
}

/** Tokens across every model a set of runs used, from each run's final model_usage. */
export function tokensOf(events: TraceEvent[]): Tokens {
  const t: Tokens = { input: 0, output: 0, cached: 0 };
  for (const e of events) {
    if (e.type !== 'run.end') continue;
    const mu =
      (e.data as { model_usage?: Record<string, Record<string, number>> }).model_usage ?? {};
    for (const m of Object.values(mu)) {
      t.input += (m.inputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0);
      t.output += m.outputTokens ?? 0;
      t.cached += m.cacheReadInputTokens ?? 0;
    }
  }
  return t;
}

/** The models that answered in a set of runs, which a fallback can make differ from the one asked. */
export function modelsOf(events: TraceEvent[]): string[] {
  const names = events.flatMap((e) =>
    e.type === 'run.end'
      ? Object.keys((e.data as { model_usage?: Record<string, unknown> }).model_usage ?? {})
      : [],
  );
  return [...new Set(names)].sort();
}

const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const pct = (u: number) => `${Math.round(u * 100)}%`;

function resets(at?: number): string {
  if (!at) return '';
  const d = new Date(at * 1000);
  return ` (resets ${d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })})`;
}

export function formatPlan(u: PlanUsage | undefined): string {
  if (!u) return 'plan usage not reported yet';
  const parts: string[] = [];
  if (u.fiveHour)
    parts.push(`5-hour window ${pct(u.fiveHour.utilization)}${resets(u.fiveHour.resetsAt)}`);
  if (u.week) parts.push(`week ${pct(u.week.utilization)}${resets(u.week.resetsAt)}`);
  return parts.join(' · ');
}

export function formatTokens(t: Tokens): string {
  return `${k(t.input + t.output + t.cached)} tokens (${k(t.output)} out, ${k(t.cached)} cached)`;
}

/** One line for a finished run or set of runs, in the right currency for how the person pays. */
export function formatUsage(config: Config, events: TraceEvent[], estUsd: number): string {
  if (billingMode(config) === 'api')
    return `est. $${estUsd.toFixed(2)} · ${formatTokens(tokensOf(events))}`;
  return `${formatTokens(tokensOf(events))} · plan: ${formatPlan(lastPlanUsage())}`;
}
