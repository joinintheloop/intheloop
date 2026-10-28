import { spawnSync } from 'node:child_process';
import { Command } from 'commander';
import { runBuilder } from '../core/builder/builder.js';
import { closeBrowser } from '../core/builder/screenshot.js';
import { inloopHome, loadConfig } from '../core/config.js';
import { runDoctor } from '../core/doctor.js';
import { allTasks } from '../core/project/plan.js';
import { createProject, openProject } from '../core/project/scaffold.js';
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

program
  .command('new')
  .description('Create a project: a git repo under ~/InTheLoop/<name>')
  .argument('<name>', 'lowercase-with-dashes')
  .action(async (name: string) => {
    const store = await createProject(name);
    console.log(`${color.green('✓')} created ${store.dir}`);
    console.log(
      color.dim(`next: inloop meet ${name}   (or: inloop process ${name} <transcript.md>)`),
    );
  });

program
  .command('status')
  .description('Show where a project stands')
  .argument('<name>')
  .action((name: string) => {
    const store = openProject(name);
    const plan = store.readPlan();
    const tasks = allTasks(plan);
    const count = (s: string) => tasks.filter((t) => t.status === s).length;
    console.log(color.bold(plan.title));
    console.log(
      `  tasks: ${count('done')} done, ${count('doing')} doing, ${count('todo')} todo, ${count('blocked')} blocked`,
    );
    console.log(
      `  open feedback: ${store.feedback().filter((f) => f.status === 'todo').length}   open questions: ${store.questions().filter((q) => q.status === 'todo').length}`,
    );
    const next = store.meetings().find((m) => m.status === 'scheduled');
    console.log(`  next meeting: ${next?.scheduled_for ?? 'not scheduled'}`);
    console.log(color.dim('  The builder only works while In the Loop is running on this Mac.'));
  });

program
  .command('build')
  .description('Run the builder on the plan now (normally this happens after each meeting)')
  .argument('<name>')
  .option('--task <ids...>', 'start with these task ids')
  .action(async (name: string, opts: { task?: string[] }) => {
    const store = openProject(name);
    const config = loadConfig();
    console.log(
      color.dim(
        `builder: ${config.models.builder}, budget $${config.caps.build.maxBudgetUsd}, ${config.caps.build.maxTurns} turns`,
      ),
    );
    const r = await runBuilder(store, config, {
      kind: 'build',
      ...(opts.task && { taskIds: opts.task }),
    });
    await closeBrowser();
    console.log(r.outcome.result?.trim() ?? r.outcome.errors.join('; '));
    console.log(
      `\n${r.state.commits.length} commit(s), ${r.state.questions.length} question(s), est. $${r.outcome.totalCostUsd.toFixed(2)}`,
    );
    for (const v of r.violations) console.log(color.red(`! contract: ${v}`));
    console.log(color.dim(`trace: inloop trace ${r.runId}`));
  });

program.parseAsync(process.argv);
