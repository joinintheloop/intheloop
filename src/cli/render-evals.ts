import type { RunSummary } from '../core/evals/replay.js';
import type { CaseResult } from '../core/evals/runner.js';
import { type CheckDelta, type SuiteResult, summarize } from '../core/evals/suite.js';
import { color } from './render.js';

const pct = (n: number) => `${Math.round(n * 100)}%`.padStart(4);

const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);

export function formatCase(r: CaseResult, billing: 'subscription' | 'api' = 'api'): string {
  const spend = billing === 'api' ? `est. $${r.costUsd.toFixed(2)}` : `${tok(r.tokens)} tokens`;
  const head = `${r.pass ? color.green('PASS') : color.red('FAIL')} ${color.bold(r.name)}  ${r.passed}/${r.total} checks  ${spend}  ${(r.durationMs / 1000).toFixed(0)}s`;
  const lines = r.checks.map(
    (c) =>
      `   ${c.pass ? color.green('✓') : color.red('✗')} ${c.label}${color.dim(`: ${c.detail.slice(0, 160)}`)}`,
  );
  if (r.error) lines.unshift(`   ${color.red(`error: ${r.error}`)}`);
  lines.push(color.dim(`   runs: ${r.runIds.join(', ')}  project: ${r.projectDir}`));
  return [head, ...lines].join('\n');
}

export function formatScorecard(result: SuiteResult): string {
  const rows = summarize(result);
  const lines = [
    color.bold(
      `\nScorecard  prompts ${result.prompts.hash}${result.prompts.dirty ? '*' : ''}  host ${result.models.host} · builder ${result.models.builder} · grader ${result.models.grader}`,
    ),
    `${'case'.padEnd(32)} runs  pass  checks  ${result.billing === 'subscription' ? 'avg tokens' : 'avg est. cost'}`,
  ];
  for (const r of rows) {
    lines.push(
      `${r.name.padEnd(32)} ${String(r.runs).padStart(4)}  ${pct(r.passRate)}  ${pct(r.checkPassRate).padStart(6)}  ${result.billing === 'subscription' ? tok(r.avgTokens) : `$${r.avgCost.toFixed(2)}`}`,
    );
  }
  if (result.billing === 'subscription') {
    lines.push(
      color.dim(
        `total ${tok(result.cases.reduce((s, c) => s + (c.tokens ?? 0), 0))} tokens on the Claude plan (no per-call charge)`,
      ),
    );
  } else {
    lines.push(
      color.dim(`total est. $${result.cases.reduce((s, c) => s + c.costUsd, 0).toFixed(2)}`),
    );
  }
  return lines.join('\n');
}

export function formatDeltas(deltas: CheckDelta[]): string {
  if (!deltas.length) return color.dim('no check changed');
  return deltas
    .map((d) => {
      const before = d.before === undefined ? '  — ' : pct(d.before);
      const after = d.after === undefined ? '  — ' : pct(d.after);
      const better = (d.after ?? 0) > (d.before ?? 0);
      return `${better ? color.green('▲') : color.red('▼')} ${d.caseName}: ${d.label}  ${before} → ${after}`;
    })
    .join('\n');
}

/** Side by side: what the agent did then vs. now. */
export function formatRunDiff(a: RunSummary, b: RunSummary, la: string, lb: string): string {
  const cov = (r: RunSummary) =>
    r.reasons.total ? `${r.reasons.covered}/${r.reasons.total}` : 'n/a';
  const rows: [string, string, string][] = [
    ['run', a.runId, b.runId],
    [
      'tokens',
      tok(a.tokens.input + a.tokens.output + a.tokens.cached),
      tok(b.tokens.input + b.tokens.output + b.tokens.cached),
    ],
    ['ended in', a.endedIn ?? '-', b.endedIn ?? '-'],
    ['feedback', String(a.feedback), String(b.feedback)],
    ['decisions', String(a.decisions), String(b.decisions)],
    ['questions', String(a.questions), String(b.questions)],
    ['tasks done', String(a.tasksDone), String(b.tasksDone)],
    ['commits', String(a.commits), String(b.commits)],
    ['denials', String(a.denials), String(b.denials)],
    ['edits explained', cov(a), cov(b)],
    ['lint issues', String(a.lintIssues), String(b.lintIssues)],
  ];
  const tools = [...new Set([...Object.keys(a.tools), ...Object.keys(b.tools)])].sort();
  for (const t of tools)
    rows.push([
      `  ${t.replace(/^mcp__\w+__/, '')}`,
      String(a.tools[t] ?? 0),
      String(b.tools[t] ?? 0),
    ]);
  const lines = [color.bold(`${''.padEnd(26)}${la.padEnd(34)}${lb}`)];
  for (const [k, x, y] of rows) {
    const changed = x !== y && k !== 'run';
    lines.push(`${k.padEnd(26)}${x.padEnd(34)}${changed ? color.yellow(y) : y}`);
  }
  return lines.join('\n');
}
