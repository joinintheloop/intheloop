import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../config.js';
import type { PromptManifestT } from '../trace/events.js';
import { promptManifest } from '../trace/prompt-version.js';
import { type Billing, billingMode } from '../usage.js';
import { PACKAGE_ROOT } from '../version.js';
import { loadCase } from './case.js';
import { type CaseResult, runCase } from './runner.js';

export const CASES_DIR = join(PACKAGE_ROOT, 'evals', 'cases');
export const HISTORY_DIR = join(PACKAGE_ROOT, 'evals', 'history');

export interface SuiteResult {
  at: string;
  prompts: PromptManifestT;
  models: Config['models'];
  /** Set from ADR-151 on; older files didn't record it. */
  effort?: Config['effort'];
  billing: Billing;
  label?: string;
  cases: CaseResult[];
}

export function listCases(dir = CASES_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'case.json')))
    .map((d) => d.name)
    .sort();
}

/**
 * Runs cases one after another (each case's builder takes the project lock, and sequential runs
 * keep costs and logs readable). `repeat` runs each case several times: model behavior varies,
 * so one pass proves little.
 */
export async function runSuite(
  config: Config,
  opts: {
    names?: string[];
    repeat?: number;
    label?: string;
    onCase?: (r: CaseResult) => void;
  } = {},
): Promise<SuiteResult> {
  const names = opts.names?.length ? opts.names : listCases();
  const cases: CaseResult[] = [];
  for (const name of names) {
    const c = loadCase(join(CASES_DIR, name));
    for (let i = 0; i < (opts.repeat ?? 1); i++) {
      const r = await runCase(c, config);
      cases.push(r);
      opts.onCase?.(r);
    }
  }
  return {
    at: new Date().toISOString(),
    prompts: promptManifest(),
    models: config.models,
    effort: config.effort,
    billing: billingMode(config),
    ...(opts.label && { label: opts.label }),
    cases,
  };
}

/** Saves a run as `evals/history/<time>-<prompt hash>.json`, committed so prompt versions compare. */
export function saveHistory(result: SuiteResult): string {
  mkdirSync(HISTORY_DIR, { recursive: true });
  const stamp = result.at.replace(/[:.]/g, '-').slice(0, 19);
  const file = join(
    HISTORY_DIR,
    `${stamp}-${result.prompts.hash}${result.label ? `-${result.label}` : ''}.json`,
  );
  // Temp project paths are machine-specific noise in a committed file.
  const portable = { ...result, cases: result.cases.map(({ projectDir: _p, ...c }) => c) };
  // So is the home folder, which a check's detail can name; this repo's history is published.
  writeFileSync(file, `${JSON.stringify(portable, null, 2).replaceAll(homedir(), '~')}\n`);
  return file;
}

export function loadHistory(file: string): SuiteResult {
  const path = existsSync(file) ? file : join(HISTORY_DIR, file);
  return JSON.parse(readFileSync(path, 'utf8')) as SuiteResult;
}

export interface CaseSummary {
  name: string;
  runs: number;
  passRate: number;
  checkPassRate: number;
  avgCost: number;
  avgTokens: number;
  checks: Record<string, number>;
}

/** Collapses repeats: per case, how often it passed and how often each check passed. */
export function summarize(result: SuiteResult): CaseSummary[] {
  const byName = new Map<string, CaseResult[]>();
  for (const c of result.cases) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
  return [...byName].map(([name, runs]) => {
    const checks: Record<string, number> = {};
    for (const r of runs)
      for (const ch of r.checks)
        checks[ch.label] = (checks[ch.label] ?? 0) + (ch.pass ? 1 : 0) / runs.length;
    const totalChecks = runs.reduce((s, r) => s + r.total, 0);
    return {
      name,
      runs: runs.length,
      passRate: runs.filter((r) => r.pass).length / runs.length,
      checkPassRate: totalChecks ? runs.reduce((s, r) => s + r.passed, 0) / totalChecks : 0,
      avgCost: runs.reduce((s, r) => s + r.costUsd, 0) / runs.length,
      avgTokens: runs.reduce((s, r) => s + (r.tokens ?? 0), 0) / runs.length,
      checks,
    };
  });
}

export interface CheckDelta {
  caseName: string;
  label: string;
  before: number | undefined;
  after: number | undefined;
}

/** Which checks changed between two runs: the question to ask after every prompt change. */
export function compare(a: SuiteResult, b: SuiteResult): CheckDelta[] {
  const sa = new Map(summarize(a).map((s) => [s.name, s]));
  const deltas: CheckDelta[] = [];
  for (const sb of summarize(b)) {
    const prev = sa.get(sb.name);
    const labels = new Set([...Object.keys(prev?.checks ?? {}), ...Object.keys(sb.checks)]);
    for (const label of labels) {
      const before = prev?.checks[label];
      const after = sb.checks[label];
      if (before !== after) deltas.push({ caseName: sb.name, label, before, after });
    }
  }
  return deltas;
}
