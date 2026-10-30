import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command, Option } from 'commander';
import { runBuilder } from '../core/builder/builder.js';
import { closeBrowser } from '../core/builder/screenshot.js';
import { inviteFor } from '../core/calendar/invite.js';
import { type Config, inloopHome, loadConfig } from '../core/config.js';
import { runDoctor } from '../core/doctor.js';
import { listCandidates, promote, rateRun } from '../core/evals/candidates.js';
import { replayRun, rescore } from '../core/evals/replay.js';
import { compare, listCases, loadHistory, runSuite, saveHistory } from '../core/evals/suite.js';
import { RecordedTranscript } from '../core/meeting/channels.js';
import { writeMeetingPlan } from '../core/meeting/presenter.js';
import { runMeeting } from '../core/meeting/session.js';
import { listLoops, personalLoopsDir } from '../core/project/loops.js';
import { allTasks } from '../core/project/plan.js';
import { createProject, openProject } from '../core/project/scaffold.js';
import { why } from '../core/trace/explore.js';
import { findRun, lintTrace, readTrace } from '../core/trace/reader.js';
import { billingMode, formatPlan, formatUsage, lastPlanUsage } from '../core/usage.js';
import { APP_VERSION } from '../core/version.js';
import { color, formatLint, formatTrace, formatWhy, formatWhyChain } from './render.js';
import { formatCase, formatDeltas, formatRunDiff, formatScorecard } from './render-evals.js';
import { TerminalChannel } from './terminal-channel.js';

/** The usage line for finished runs: plan usage on a subscription, estimated dollars on an API key. */
function usage(
  config: ReturnType<typeof loadConfig>,
  tracePaths: string[],
  estUsd: number,
): string {
  const events = tracePaths.filter((p) => existsSync(p)).flatMap((p) => readTrace(p));
  return formatUsage(config, events, estUsd);
}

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
    console.log(`  ${usage(config, [r.tracePath], r.outcome.totalCostUsd)}`);
    console.log(color.dim(`  trace ${r.tracePath}`));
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
    console.log(opts.why ? formatWhy(events) : formatTrace(events, billingMode(loadConfig())));
  });

/** For `--help`: never lets a broken personal loop stop the CLI from starting. */
function loopIdsForHelp(): string {
  try {
    return listLoops({ onProblem: () => {} })
      .map((l) => l.id)
      .join(', ');
  } catch {
    return 'website, event, business, hobby, coaching';
  }
}

program
  .command('new')
  .description('Create a project: a git repo under ~/InTheLoop/<name>')
  .argument('<name>', 'lowercase-with-dashes')
  .option('--loop <loop>', `which loop to start from: ${loopIdsForHelp()} (see: inloop loops)`)
  .addOption(new Option('--kind <kind>', 'older name for --loop').hideHelp())
  .option('--parent <project>', 'make it a sub-project that shares this project’s brain')
  .action(async (name: string, opts: { loop?: string; kind?: string; parent?: string }) => {
    const loop = opts.loop ?? opts.kind;
    const store = await createProject(name, undefined, {
      ...(loop && { loop }),
      ...(opts.parent && { parent: opts.parent }),
    });
    console.log(`${color.green('✓')} created ${store.dir}`);
    console.log(
      color.dim(`next: inloop meet ${name}   (or: inloop process ${name} <transcript.md>)`),
    );
  });

program
  .command('loops')
  .description('The loops you can start a project from: shipped, and your own in ~/InTheLoop/loops')
  .action(() => {
    const problems: string[] = [];
    const loops = listLoops({
      onProblem: (p, e) => problems.push(`${p}: ${e.message}`),
    });
    for (const l of loops) {
      const by = l.author ? ` by ${l.author}` : '';
      const where = l.source === 'personal' ? color.dim(' (yours)') : '';
      console.log(
        `${color.bold(l.id.padEnd(12))} ${l.label}${by}${where}\n${' '.repeat(13)}${color.dim(l.blurb)}`,
      );
    }
    for (const p of problems) console.log(`${color.yellow('!')} skipped ${p}`);
    console.log(
      color.dim(`\nWrite your own in ${personalLoopsDir()}; see templates/loops/README.md.`),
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
    console.log(
      `  next meeting: ${next?.scheduled_for ?? 'not scheduled'}${next?.invite ? color.dim(`  (invite: ${join(store.dir, next.invite)})`) : ''}`,
    );
    const config = loadConfig();
    if (billingMode(config) === 'subscription')
      console.log(`  plan usage: ${formatPlan(lastPlanUsage())}`);
    console.log(color.dim('  The builder only works while In the Loop is running on this Mac.'));
  });

/** After a build: plan the next meeting (ADR-016). The fixed script is the fallback. */
async function planNextMeeting(
  store: ReturnType<typeof openProject>,
  config: Config,
  parentRunId?: string,
) {
  console.log(color.dim(`\nplanning the next meeting (${config.models.prep})…`));
  const r = await writeMeetingPlan(store, config, parentRunId ? { parentRunId } : {});
  if (r.skipped) console.log(color.dim(`  skipped: ${r.skipped}`));
  else if (r.script)
    console.log(
      `meeting plan: ${r.script.segments.length} segments · ${r.script.story ?? ''}${r.outcome ? ` · ${usage(config, r.runId ? [join(store.dir, 'runs', `${r.runId}.jsonl`)] : [], r.outcome.totalCostUsd)}` : ''}`,
    );
  else
    console.log(
      color.red(`! no meeting plan, the fixed script will be used: ${r.errors.join('; ')}`),
    );
  if (r.runId) console.log(color.dim(`trace: inloop trace ${r.runId}`));
}

program
  .command('prepare')
  .description('Plan the next meeting now: story, words, stage and a path for every decision')
  .argument('<name>')
  .action(async (name: string) => {
    await planNextMeeting(openProject(name), loadConfig());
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
        `builder: ${config.models.builder}, up to ${config.caps.build.maxTurns} turns${billingMode(config) === 'api' ? `, budget $${config.caps.build.maxBudgetUsd}` : ''}`,
      ),
    );
    const r = await runBuilder(store, config, {
      kind: 'build',
      ...(opts.task && { taskIds: opts.task }),
    });
    await closeBrowser();
    console.log(r.outcome.result?.trim() ?? r.outcome.errors.join('; '));
    console.log(
      `\n${r.state.commits.length} commit(s), ${r.state.questions.length} question(s) · ${usage(config, [r.tracePath], r.outcome.totalCostUsd)}`,
    );
    for (const v of r.violations) console.log(color.red(`! contract: ${v}`));
    console.log(color.dim(`trace: inloop trace ${r.runId}`));
    await planNextMeeting(store, config, r.runId);
  });

program
  .command('process')
  .description(
    'Turn a recorded meeting transcript into feedback, plan, decisions and questions, then build',
  )
  .argument('<name>')
  .argument('<transcript>', 'markdown file of "Speaker: text" lines')
  .option('--no-build', 'skip the builder run after processing')
  .action(async (name: string, file: string, opts: { build: boolean }) => {
    const store = openProject(name);
    const config = loadConfig();
    const channel = RecordedTranscript.fromFile(file);
    console.log(color.dim(`host: ${config.models.host}, ${channel.lines.length} transcript lines`));
    const m = await runMeeting(store, config, channel);
    console.log(channel.said.at(-1)?.trim() ?? '');
    console.log(
      `\n${color.bold('meeting')} ${m.meetingId} ended in ${m.endedIn} · ${usage(config, [m.tracePath], m.outcome.totalCostUsd)}`,
    );
    console.log(color.dim(`trace: inloop trace ${m.runId}`));
    if (!opts.build) return;
    console.log(color.dim(`\nbuilder: ${config.models.builder}...`));
    const b = await runBuilder(store, config, { kind: 'build', parentRunId: m.runId });
    await closeBrowser();
    console.log(b.outcome.result?.trim() ?? b.outcome.errors.join('; '));
    console.log(
      `\n${b.state.commits.length} commit(s), ${b.state.questions.length} question(s) · ${usage(config, [b.tracePath], b.outcome.totalCostUsd)}`,
    );
    for (const v of b.violations) console.log(color.red(`! contract: ${v}`));
    console.log(color.dim(`trace: inloop trace ${b.runId}`));
    await planNextMeeting(store, config, b.runId);
  });

program
  .command('meet')
  .description(
    'Hold a meeting in the terminal. Type to talk; /point <selector> | <text> to point; /bye to leave.',
  )
  .argument('<name>')
  .option('--voice', 'speak host replies with macOS say')
  .option('--live-edits', 'let the builder make small changes during the meeting')
  .option('--no-build', "don't start the builder after the meeting")
  .option('--no-open', "don't open the site in the browser")
  .action(
    async (
      name: string,
      opts: { voice?: boolean; liveEdits?: boolean; build: boolean; open: boolean },
    ) => {
      const store = openProject(name);
      const config = loadConfig();
      const channel = new TerminalChannel(store.dir, {
        voice: Boolean(opts.voice),
        openBrowser: opts.open,
      });
      console.log(
        color.dim(
          `host ${config.models.host} · live edits ${(opts.liveEdits ?? config.meeting.liveEdits) ? 'on' : 'off'} · /point <selector> | <text> · /bye to leave`,
        ),
      );
      const liveEdits = opts.liveEdits ?? config.meeting.liveEdits;
      const m = await runMeeting(store, config, channel, { liveEdits });
      channel.close();
      // Before/after screenshots may have started a headless browser.
      await closeBrowser();
      console.log(
        `\n${color.bold('meeting')} ${m.meetingId} ended in ${m.endedIn}${m.liveEditRuns.length ? `, ${m.liveEditRuns.length} live edit(s)` : ''} · ${usage(config, [m.tracePath, ...m.liveEditRuns.map((id) => join(store.dir, 'runs', `${id}.jsonl`))], m.outcome.totalCostUsd)}`,
      );
      console.log(color.dim(`transcript: ${m.transcriptPath}   trace: inloop trace ${m.runId}`));
      const booked = store.meetings().find((b) => b.id === `mtg_next_${m.meetingId.slice(4)}`);
      if (booked?.invite && booked.scheduled_for) {
        console.log(
          `next meeting ${new Date(booked.scheduled_for).toLocaleString()} · add it to your calendar: open ${join(store.dir, booked.invite)}`,
        );
        console.log(color.dim(`  or Google Calendar: ${inviteFor(store, booked).googleUrl}`));
      }
      if (!opts.build) return;
      console.log(
        color.dim(
          `\nbuilding until the next meeting (${config.models.builder})… This only runs while this process is alive.`,
        ),
      );
      const b = await runBuilder(store, config, {
        kind: 'build',
        parentRunId: m.runId,
        meetingId: m.meetingId,
      });
      await closeBrowser();
      console.log(b.outcome.result?.trim() ?? b.outcome.errors.join('; '));
      console.log(
        `\n${b.state.commits.length} commit(s), ${b.state.questions.length} question(s) · ${usage(config, [b.tracePath], b.outcome.totalCostUsd)}`,
      );
      for (const v of b.violations) console.log(color.red(`! contract: ${v}`));
      await planNextMeeting(store, config, b.runId);
    },
  );

program
  .command('why')
  .description(
    'Why does this change exist? A commit leads back to the task, feedback and words behind it; a feedback id leads to its commits',
  )
  .argument('<project>')
  .argument('<ref>', 'a commit sha (7+ characters) or a feedback id (fb_…)')
  .action(async (project: string, ref: string) => {
    const store = openProject(project);
    const w = await why(store.dir, ref);
    console.log(formatWhyChain(w, billingMode(loadConfig())));
    if (!w.commits.length && !w.feedback) process.exitCode = 1;
  });

const evalCmd = program
  .command('eval')
  .description(
    'Run eval cases from evals/cases and print a scorecard (results saved to evals/history)',
  )
  .argument('[cases...]', 'case names (default: all)')
  .option('--repeat <n>', 'run each case n times', '1')
  .option('--label <label>', 'tag the history file, e.g. the prompt change being tested')
  .option('--no-save', "don't write to evals/history")
  .action(async (cases: string[], opts: { repeat: string; label?: string; save: boolean }) => {
    const config = loadConfig();
    const names = cases.length ? cases : listCases();
    console.log(color.dim(`${names.length} case(s) × ${opts.repeat}: ${names.join(', ')}`));
    const result = await runSuite(config, {
      names,
      repeat: Number(opts.repeat),
      ...(opts.label && { label: opts.label }),
      onCase: (r) => console.log(`\n${formatCase(r, billingMode(config))}`),
    });
    console.log(formatScorecard(result));
    if (opts.save) console.log(color.dim(`saved ${saveHistory(result)}`));
    process.exitCode = result.cases.every((c) => c.pass) ? 0 : 1;
  });

evalCmd
  .command('candidates')
  .description('List badly rated runs waiting to become eval cases')
  .action(() => {
    const list = listCandidates();
    if (!list.length)
      console.log(color.dim('no candidates. Rate runs with: inloop rate <run> <1-5> "note"'));
    for (const c of list) console.log(`${c.runId}  ${c.role}  ${c.score}/5  ${c.note}`);
  });

evalCmd
  .command('promote')
  .description(
    'Turn a run into an eval case skeleton (transcript + starting snapshot); you write the checks',
  )
  .argument('<run>')
  .argument('<name>', 'case name, e.g. host-books-without-asking')
  .option('--note <note>', 'why this case exists', '')
  .action(async (run: string, name: string, opts: { note: string }) => {
    const path = findRun(inloopHome(), run);
    if (!path) throw new Error(`no trace for ${run}`);
    const dir = await promote(path, name, opts.note);
    console.log(
      `${color.green('✓')} ${dir}\n${color.dim(`next: write the checks in case.json, then npm run eval -- ${name}`)}`,
    );
  });

evalCmd
  .command('compare')
  .description('Show which checks changed between two history files')
  .argument('<before>')
  .argument('<after>')
  .action((a: string, b: string) => {
    const before = loadHistory(a);
    const after = loadHistory(b);
    console.log(color.dim(`prompts ${before.prompts.hash} → ${after.prompts.hash}`));
    console.log(formatDeltas(compare(before, after)));
  });

program
  .command('rate')
  .description('Rate a meeting or build, 1-5. Ratings of 2 or less become candidate eval cases.')
  .argument('<run>')
  .argument('<score>')
  .argument('[note...]')
  .action((run: string, score: string, note: string[]) => {
    const path = findRun(inloopHome(), run);
    if (!path) throw new Error(`no trace for ${run}`);
    const r = rateRun(path, Number(score), note.join(' '));
    console.log(
      r.candidate
        ? `${color.yellow('!')} saved as an eval candidate: ${r.path}`
        : color.dim(`rated, saved to ${r.path}`),
    );
  });

program
  .command('replay')
  .description(
    'Re-run a past meeting or builder run against the current prompts and tools, and compare',
  )
  .argument('<run>', 'run id (run_…) or path to a .jsonl trace')
  .option('--rescore', 'offline: re-map the recorded messages with the current trace code (free)')
  .action(async (run: string, opts: { rescore?: boolean }) => {
    const path = findRun(inloopHome(), run);
    if (!path) {
      console.error(`no trace found for ${run} under ${inloopHome()}`);
      process.exitCode = 1;
      return;
    }
    if (opts.rescore) {
      const r = rescore(path);
      console.log(formatRunDiff(r.before, r.after, 'recorded', 'rescored'));
      console.log(color.dim(`rescored trace: ${r.path}`));
      return;
    }
    const r = await replayRun(path, loadConfig());
    console.log(formatRunDiff(r.before, r.after, 'original', 'replay'));
    console.log(color.dim(`replay project: ${r.projectDir}  runs: ${r.newRunIds.join(', ')}`));
  });

program
  .parseAsync(process.argv)
  // Live edits may have started a headless browser for screenshots; don't let it keep us alive.
  .finally(() => closeBrowser());
