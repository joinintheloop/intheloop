import type { Scorecard } from '../core/evals/presentation.js';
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
  if (r.presentation)
    lines.push(
      formatPresentation(r.presentation)
        .split('\n')
        .map((l) => `   ${l}`)
        .join('\n'),
    );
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

const n10 = (v: number | null) => (v === null ? '  – ' : v.toFixed(1).padStart(4));

/** One meeting's presentation scorecard (ADR-043), the person's rating beside it. */
export function formatPresentation(card: Scorecard): string {
  const s = card.scores;
  const p = card.pointing;
  const pace = card.pacing;
  const d = card.decisions;
  const lines = [
    color.bold(
      `Presentation  overall ${card.overall === null ? '–' : `${card.overall}/10`}${card.rating ? `   person ${card.rating.score}/5${card.rating.note ? ` "${card.rating.note}"` : ''} (not in the score)` : '   person: no rating'}`,
    ),
    `  decided    ${n10(s.decided)}  ${d.reached} reached of ${Math.max(d.asked, d.planned ?? 0)} (asked ${d.asked}${d.planned === null ? '' : `, planned ${d.planned}`})${d.firstSeconds === null ? '' : `, first at ${Math.round(d.firstSeconds)}s`}`,
    `  matched    ${n10(s.matched)}  ${card.claims.count} claim(s), ${card.claims.unreceipted.length} without a commit, ${card.claims.overclaims.length} calling partial work done${card.judge && !card.judge.error ? `; judge ${card.judge.matched}/10` : ''}`,
    `  clarity    ${n10(s.clarity)}  ${card.judge ? (card.judge.error ? color.red(`judge error: ${card.judge.error}`) : 'judge') : color.dim('not judged (--judge)')}`,
    `  pointing   ${n10(s.pointing)}  ${p.hits}/${p.anchored} beats on their anchor${p.onScreen === null ? color.dim(' (on screen not checked)') : ''}; orb presented ${p.segmentsPresented}/${p.segmentsWithBeats} segments with beats`,
    `  pacing     ${n10(s.pacing)}  ${pace.hostWords} words, ${pace.wordsPerMinute ?? '–'} wpm, ${pace.medianSecondsPerSegment ?? '–'}s per segment (median), longest monologue ${pace.longestMonologue} words, longest wait ${pace.longestWaitSeconds ?? '–'}s (median ${pace.medianWaitSeconds ?? '–'}s)${card.simulated ? color.dim(' (clock: scripted, speech estimated)') : ''}`,
    `  interrupts ${n10(s.interruptions)}  ${card.interruptions.yielded}/${card.interruptions.count} yielded${card.interruptions.details.length ? ` (${card.interruptions.details.map((x) => `${x.line}: ${x.why}`).join('; ')})` : ''}`,
    `  beats      ${card.beats.heard}/${card.beats.queued} heard${card.beats.lost.length ? `, never heard: ${card.beats.lost.slice(0, 5).join(', ')}` : ''}`,
  ];
  for (const m of p.misses.slice(0, 5)) lines.push(color.yellow(`  ! missed ${m}`));
  for (const c of card.claims.overclaims.slice(0, 3))
    lines.push(color.yellow(`  ! partial work called done: "${c.slice(0, 120)}"`));
  for (const c of card.claims.unreceipted.slice(0, 3))
    lines.push(color.yellow(`  ! claim with no commit behind it: "${c.slice(0, 120)}"`));
  if (card.judge?.rationale)
    lines.push(color.dim(`  judge: ${card.judge.rationale.replace(/\s+/g, ' ').slice(0, 400)}`));
  return lines.join('\n');
}

/** Per case, the scorecards' averages over repeats: the presentation baseline. */
export function formatPresentationTable(result: SuiteResult): string {
  const byName = new Map<string, Scorecard[]>();
  for (const c of result.cases)
    if (c.presentation) byName.set(c.name, [...(byName.get(c.name) ?? []), c.presentation]);
  if (!byName.size) return '';
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const lines = [
    color.bold('\nPresentation scorecard (averages over runs; the rating is never in it)'),
    `${'case'.padEnd(34)} runs overall decided matched clarity pointing pacing interrupts`,
  ];
  for (const [name, cards] of byName) {
    const col = (f: (c: Scorecard) => number | null) => n10(avg(cards.map(f))).padStart(7);
    lines.push(
      `${name.padEnd(34)} ${String(cards.length).padStart(4)} ${col((c) => c.overall)} ${col((c) => c.scores.decided)} ${col((c) => c.scores.matched)} ${col((c) => c.scores.clarity)} ${col((c) => c.scores.pointing).padStart(8)} ${col((c) => c.scores.pacing).padStart(6)} ${col((c) => c.scores.interruptions).padStart(10)}`,
    );
  }
  return lines.join('\n');
}
