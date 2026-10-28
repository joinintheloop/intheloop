import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { inloopHome, loadConfig } from '../core/config.js';
import { runDoctor } from '../core/doctor.js';
import { findRun, lintTrace, readTrace } from '../core/trace/reader.js';
import { APP_VERSION } from '../core/version.js';
import { color, formatLint, formatTrace, formatWhy } from './render.js';

const program = new Command()
  .name('inloop')
  .description('Work with Claude in scheduled meetings instead of chat.')
  .version(APP_VERSION);

program
  .command('doctor')
  .description('Check auth, the Agent SDK, tracing, and the screenshot browser')
  .option('--install', 'install the Chromium build Playwright uses for screenshots')
  .action(async (opts: { install?: boolean }) => {
    const config = loadConfig();
    console.log(color.dim(`home: ${inloopHome()}  auth mode: ${config.auth.mode}`));
    const r = await runDoctor(config);
    const ok = !r.outcome.isError;
    console.log(
      `${ok ? color.green('✓') : color.red('✗')} agent call: ${r.outcome.subtype} (${r.outcome.result?.trim() ?? r.outcome.errors.join('; ')})`,
    );
    console.log(
      `  model ${r.model ?? '?'}  claude code ${r.claudeCodeVersion ?? '?'}  credential ${r.apiKeySource ?? '?'}`,
    );
    console.log(`  est. cost $${r.outcome.totalCostUsd.toFixed(4)}  trace ${r.tracePath}`);
    if (r.chromium.installed) {
      console.log(`${color.green('✓')} chromium for screenshots`);
    } else if (opts.install) {
      spawnSync('npx', ['playwright', 'install', 'chromium'], { stdio: 'inherit' });
    } else {
      console.log(`${color.yellow('!')} chromium missing: run \`inloop doctor --install\``);
    }
    process.exitCode = ok ? 0 : 1;
  });

program
  .command('trace')
  .description('Show a run: timeline (default), the why view, or lint results')
  .argument('<run>', 'run id (run_…) or path to a .jsonl trace')
  .option('--why', "list the agent's stated reasons in order")
  .option('--lint', 'check the trace against the harness invariants')
  .action((run: string, opts: { why?: boolean; lint?: boolean }) => {
    const path = findRun(inloopHome(), run);
    if (!path) {
      console.error(`no trace found for ${run} under ${inloopHome()}`);
      process.exitCode = 1;
      return;
    }
    const events = readTrace(path);
    if (opts.lint) {
      const issues = lintTrace(events);
      console.log(formatLint(issues));
      process.exitCode = issues.length ? 1 : 0;
      return;
    }
    console.log(opts.why ? formatWhy(events) : formatTrace(events));
  });

program.parseAsync(process.argv);
