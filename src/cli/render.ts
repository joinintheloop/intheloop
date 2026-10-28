import type { TraceEvent } from '../core/trace/events.js';
import type { FeedbackOrigin, Why } from '../core/trace/explore.js';
import { dataOf, type LintIssue } from '../core/trace/reader.js';
import { formatTokens, tokensOf } from '../core/usage.js';

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;

export const color = { dim, bold, red, green, yellow };

const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const usd = (n: number) => `$${n.toFixed(4)}`;

/** One line per meaningful event. Raw SDK messages are skipped; they're for replay, not people. */
export function formatTrace(events: TraceEvent[], billing: 'subscription' | 'api' = 'api'): string {
  const t0 = events[0] ? Date.parse(events[0].ts) : 0;
  const lines: string[] = [];
  for (const e of events) {
    const at = dim(`+${((Date.parse(e.ts) - t0) / 1000).toFixed(1).padStart(6)}s`);
    const line = formatEvent(e, billing);
    if (line) lines.push(`${at} ${line}`);
  }
  return lines.join('\n');
}

function formatEvent(e: TraceEvent, billing: 'subscription' | 'api'): string | undefined {
  switch (e.type) {
    case 'run.start': {
      const d = dataOf(e, 'run.start');
      return bold(
        `▶ ${e.role} run ${e.run_id}  model=${d.model}  prompts=${d.prompts.hash}${d.prompts.dirty ? '*' : ''}`,
      );
    }
    case 'session.init': {
      const d = dataOf(e, 'session.init');
      return dim(`  session ${d.session_id}  auth=${d.api_key_source}  tools=${d.tools.length}`);
    }
    case 'input': {
      const d = dataOf(e, 'input');
      return `  ${yellow(`[${d.source}]`)} ${clip(d.text)}`;
    }
    case 'assistant.text':
      return `  ${clip(dataOf(e, 'assistant.text').text.replace(/\s+/g, ' '))}`;
    case 'tool.call': {
      const d = dataOf(e, 'tool.call');
      const why = d.reason ? dim(` — ${clip(d.reason, 90)}`) : red(' — (no reason)');
      return `  → ${bold(d.name)}${why}`;
    }
    case 'tool.result': {
      const d = dataOf(e, 'tool.result');
      return d.is_error ? `    ${red('✗')} ${clip(d.content, 120)}` : undefined;
    }
    case 'permission': {
      const d = dataOf(e, 'permission');
      return d.decision === 'deny'
        ? `  ${red('⛔ denied')} ${d.tool} (${d.mechanism}): ${d.reason}`
        : undefined;
    }
    case 'phase.transition': {
      const d = dataOf(e, 'phase.transition');
      return d.accepted
        ? `  ${green('◆')} phase ${d.from} → ${d.to}`
        : `  ${yellow('◇')} phase ${d.from} → ${d.to} rejected: missing ${d.missing.join(', ')}`;
    }
    case 'feedback.captured': {
      const d = dataOf(e, 'feedback.captured');
      return `  ${green('✎')} ${d.feedback_id} ${clip(d.text, 100)}`;
    }
    case 'task.status': {
      const d = dataOf(e, 'task.status');
      return `  ${green('☑')} ${d.task_id} ${d.from ?? '?'} → ${d.to}`;
    }
    case 'question.queued':
      return `  ${yellow('?')} ${clip(dataOf(e, 'question.queued').text, 110)}`;
    case 'decision.recorded': {
      const d = dataOf(e, 'decision.recorded');
      return `  ${green('✔')} decided ${d.decision_id}: ${clip(d.choice, 80)} (${d.via})`;
    }
    case 'git.commit': {
      const d = dataOf(e, 'git.commit');
      return `  ${green('●')} commit ${d.sha.slice(0, 8)} ${clip(d.message.split('\n')[0] ?? '', 90)}`;
    }
    case 'builder.spawn': {
      const d = dataOf(e, 'builder.spawn');
      return `  ⇢ ${d.kind} ${d.child_run_id}`;
    }
    case 'contract_violation': {
      const d = dataOf(e, 'contract_violation');
      return `  ${red('! contract')} ${d.rule}: ${d.detail}`;
    }
    case 'usage.plan': {
      const d = dataOf(e, 'usage.plan');
      const p = (n?: number) => (n === undefined ? '?' : `${Math.round(n * 100)}%`);
      return dim(`  plan usage: 5-hour ${p(d.five_hour)} · week ${p(d.week)}`);
    }
    case 'error':
      return `  ${red('error')} ${dataOf(e, 'error').message}`;
    case 'run.end': {
      const d = dataOf(e, 'run.end');
      const status = d.is_error ? red(d.subtype) : green(d.subtype);
      return bold(
        `■ ${status}  turns=${d.num_turns}  ${billing === 'api' ? `est.cost=${usd(d.total_cost_usd)}` : formatTokens(tokensOf([e]))}  ${(d.duration_ms / 1000).toFixed(1)}s  denials=${d.permission_denials}`,
      );
    }
    default:
      return undefined;
  }
}

/** The "why" view: the agent's stated reasons, in order, next to what it did. */
export function formatWhy(events: TraceEvent[]): string {
  return events
    .filter((e) => e.type === 'tool.call')
    .map((e, i) => {
      const d = dataOf(e, 'tool.call');
      return `${String(i + 1).padStart(3)}. ${bold(d.name)}  ${d.reason ?? red('(no reason)')}`;
    })
    .join('\n');
}

export function formatLint(issues: LintIssue[]): string {
  if (!issues.length) return green('trace lint: ok');
  return [
    red(`trace lint: ${issues.length} issue(s)`),
    ...issues.map((i) => `  #${i.seq} [${i.rule}] ${i.detail}`),
  ].join('\n');
}

/** `inloop why`: from a commit back to the words that asked for it, or from feedback forward. */
export function formatWhyChain(w: Why, billing: 'subscription' | 'api'): string {
  const out: string[] = [];
  const said = (f: FeedbackOrigin) =>
    f.said
      ? `  ${yellow('said')}     "${clip(f.said.text, 110)}"${f.said.lineId ? dim(` (${f.said.lineId}${f.said.match === 'nearest' ? ', nearest line' : ''})`) : ''}`
      : `  ${yellow('said')}     ${dim('(no transcript line recorded)')}`;
  const feedback = (f: FeedbackOrigin) => [
    said(f),
    `  ${green('feedback')} ${f.feedbackId} ${clip(f.text, 100)}${f.target ? dim(` at ${f.target}`) : ''}`,
    dim(`           in meeting run ${f.meetingRunId}`),
  ];
  if (!w.commits.length) {
    if (w.feedback)
      out.push(...feedback(w.feedback), '', dim('  No commit has addressed this feedback yet.'));
    else out.push(red(`nothing found for ${w.ref}`));
    return out.join('\n');
  }
  for (const c of w.commits) {
    out.push(
      bold(`${green('●')} ${c.sha.slice(0, 8)} ${clip(c.message.split('\n')[0] ?? '', 100)}`),
    );
    for (const f of c.feedback) out.push(...feedback(f));
    if (c.spawnedBy)
      out.push(
        dim(
          `  started by ${c.spawnedBy.role} run ${c.spawnedBy.runId} as a ${(c.spawnedBy.kind ?? 'run').replace('_', ' ')}`,
        ),
      );
    if (c.taskId)
      out.push(`  ${green('task')}     ${c.taskId} ${c.taskText ? clip(c.taskText, 100) : ''}`);
    out.push(`  ${green('run')}      ${c.role} ${c.runId}`);
    c.steps.forEach((s, i) => {
      const why = s.denied
        ? red(`denied: ${s.denied}`)
        : s.reason
          ? dim(clip(s.reason, 90))
          : s.readOnly
            ? ''
            : red('(no reason)');
      out.push(
        `    ${String(i + 1).padStart(2)}. ${s.tool}${s.target ? ` ${dim(s.target)}` : ''}  ${why}`,
      );
    });
    if (c.files.length) out.push(`  ${green('files')}    ${c.files.join(', ')}`);
    const u = c.usage;
    out.push(
      dim(
        `  ${u.turns} turns${u.durationMs ? `, ${(u.durationMs / 1000).toFixed(0)}s` : ''}, ${billing === 'api' ? `est. ${usd(u.estUsd)}, ` : ''}${formatTokens(u.tokens)} for the whole run`,
      ),
    );
    out.push('');
  }
  return out.join('\n').trimEnd();
}
