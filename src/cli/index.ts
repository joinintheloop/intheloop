import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { Command, Option } from 'commander';
import type { UiEvent } from '../app/shared/ipc.js';
import { runBuilder } from '../core/builder/builder.js';
import { closeBrowser } from '../core/builder/screenshot.js';
import { inviteFor } from '../core/calendar/invite.js';
import { type Config, ConfigSchema, inloopHome, loadConfig } from '../core/config.js';
import { runDoctor } from '../core/doctor.js';
import { flagDisagreement, listCandidates, promote, rateRun } from '../core/evals/candidates.js';
import { replayRun, rescore } from '../core/evals/replay.js';
import { scorecardPath, scoreMeeting } from '../core/evals/scorecard.js';
import { compare, listCases, loadHistory, runSuite, saveHistory } from '../core/evals/suite.js';
import { RecordedTranscript } from '../core/meeting/channels.js';
import { formatHostReport, hostReport } from '../core/meeting/host-report.js';
import { writeMeetingPlan } from '../core/meeting/presenter.js';
import { runMeeting } from '../core/meeting/session.js';
import { listLoops, personalLoopsDir } from '../core/project/loops.js';
import { isMode, MODE_INFO, MODES, modeChip } from '../core/project/modes.js';
import { allTasks } from '../core/project/plan.js';
import {
  INVOLVES,
  isInvolve,
  isRole,
  isStep,
  ROLE_INFO,
  ROLES,
  roleSummary,
  STEPS,
} from '../core/project/roles.js';
import { createProject, openProject } from '../core/project/scaffold.js';
import { discardReview, reviewFolder, reviewLink } from '../core/starting/review.js';
import { why } from '../core/trace/explore.js';
import { findRun, lintTrace, readTrace } from '../core/trace/reader.js';
import { billingMode, formatPlan, formatUsage, lastPlanUsage } from '../core/usage.js';
import { APP_VERSION } from '../core/version.js';
import { PhoneBridge } from '../phone/bridge.js';
import { macConnect, runConnect } from '../phone/connect-cli.js';
import { DemoHome, demoStageRenderer, playDemoMeeting } from '../phone/demo.js';
import { PhoneHub } from '../phone/hub.js';
import { CommandLedger } from '../phone/ledger.js';
import { addPhone, PHONE_PORT, pairedPhones, pairingLink, removePhone } from '../phone/pairing.js';
import {
  formatEntry,
  type LogFilter,
  logDir,
  macLogDir,
  meetingWindow,
  mergeLogs,
  parseShellLog,
  parseSince,
  readPhoneLog,
  SHELL_LOG,
} from '../phone/phone-log.js';
import { InLoopService } from '../service/service.js';
import { color, formatLint, formatTrace, formatWhy, formatWhyChain } from './render.js';
import {
  formatCase,
  formatDeltas,
  formatPresentation,
  formatPresentationTable,
  formatRunDiff,
  formatScorecard,
} from './render-evals.js';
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
  .option(
    '--scorecard',
    "a meeting's presentation scorecard: pointing, pacing, decisions, interruptions, claims (free)",
  )
  .option('--judge', 'with --scorecard: also judge clarity and match (a little plan usage)')
  .action(
    async (
      run: string,
      opts: { why?: boolean; lint?: boolean; scorecard?: boolean; judge?: boolean },
    ) => {
      const path = findRun(inloopHome(), run);
      if (!path) {
        console.error(`no trace found for ${run} under ${inloopHome()}`);
        process.exitCode = 1;
        return;
      }
      const events = readTrace(path);
      if (opts.scorecard || opts.judge) {
        if (events[0]?.role !== 'host') {
          console.error(
            `${run} is a ${events[0]?.role ?? 'empty'} run; scorecards are for meetings`,
          );
          process.exitCode = 1;
          return;
        }
        const config = loadConfig();
        const card = await scoreMeeting(path, { config, judge: Boolean(opts.judge) });
        console.log(formatPresentation(card));
        console.log(color.dim(`saved ${scorecardPath(path)}`));
        const flagged = flagDisagreement(path, card);
        if (flagged)
          console.log(
            `${color.yellow('!')} the judge and the person disagree: saved as an eval candidate (${flagged.path})`,
          );
        return;
      }
      if (opts.lint) {
        const issues = lintTrace(events);
        console.log(formatLint(issues));
        process.exitCode = issues.length ? 1 : 0;
        return;
      }
      console.log(opts.why ? formatWhy(events) : formatTrace(events, billingMode(loadConfig())));
    },
  );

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
  .option(
    '--about <text>',
    'what you want to work on, in your words; the first meeting starts from it',
  )
  .option(
    '--loop <loop>',
    `start from a loop instead of from scratch: ${loopIdsForHelp()} (see: inloop loops)`,
  )
  .addOption(new Option('--kind <kind>', 'older name for --loop').hideHelp())
  .option('--parent <project>', 'make it a sub-project that shares this project’s brain')
  .action(
    async (
      name: string,
      opts: { about?: string; loop?: string; kind?: string; parent?: string },
    ) => {
      const loop = opts.loop ?? opts.kind;
      const store = await createProject(name, undefined, {
        ...(loop && { loop }),
        ...(opts.parent && { parent: opts.parent }),
        ...(opts.about && { description: opts.about }),
      });
      console.log(`${color.green('✓')} created ${store.dir}`);
      console.log(
        color.dim(`next: inloop meet ${name}   (or: inloop process ${name} <transcript.md>)`),
      );
    },
  );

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
  .command('start-check <where>')
  .description(
    'Review a starting point as the app would (ADR-065): a folder of your own, or a GitHub link',
  )
  .action(async (where: string) => {
    const home = inloopHome();
    const dir = existsSync(where) ? where : undefined;
    const name = dir ? basename(resolve(dir)) : where;
    const r = dir
      ? await reviewFolder(dir, { owner: 'you', repo: name }, { home })
      : await reviewLink(where, { home });
    discardReview(r.id, home);
    console.log(`${color.bold(r.name)}  ${color.dim(r.promise)}`);
    console.log(
      color.dim(
        `${r.source.owner}/${r.source.repo}@${r.source.sha.slice(0, 7)} · ${r.tier} · license ${r.license.name} · from the ${r.summary}`,
      ),
    );
    if (r.refused) console.log(`${color.red('✗')} ${r.refused}`);
    for (const w of r.warnings) {
      const mark =
        w.level === 'stop'
          ? color.red('✗')
          : w.level === 'warn'
            ? color.yellow('!')
            : color.dim('·');
      console.log(`${mark} ${w.title}: ${w.detail}`);
      for (const x of w.where ?? []) console.log(color.dim(`    ${x}`));
    }
    for (const g of r.removed)
      console.log(
        `${color.yellow('−')} ${g.paths.join(', ')}${g.more ? ` and ${g.more} more` : ''}: ${color.dim(g.why)}`,
      );
    console.log(
      `kept ${r.kept.files} files · work ${r.kept.work.join(', ') || 'none'} · ${r.moodboard.images} pictures · ${r.kickoff.length} kickoff questions · charter ${Object.keys(r.charter).join(', ')}`,
    );
    if (r.refused || r.warnings.some((w) => w.level === 'warn')) process.exitCode = 1;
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
    const { mode, source } = store.mode();
    console.log(
      `  how Claude works: ${modeChip(mode, store.info().loop).toLowerCase()} (${mode}${source === 'set' ? '' : `, the ${source === 'loop' ? 'loop’s' : 'app’s'} default`})`,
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

program
  .command('mode')
  .description(
    'How Claude works on a project: report (does the work, reports back), pair (alongside you), coach, or advise. Saying so in a meeting does the same.',
  )
  .argument('<name>')
  .argument('[mode]', MODES.join(' | '))
  .action((name: string, mode?: string) => {
    const store = openProject(name);
    if (mode === undefined) {
      const now = store.mode();
      for (const m of MODES)
        console.log(
          `${m === now.mode ? color.green('●') : ' '} ${m.padEnd(7)} ${color.dim(MODE_INFO[m].blurb)}`,
        );
      return;
    }
    if (!isMode(mode)) throw new Error(`no mode "${mode}"; pick one of ${MODES.join(', ')}`);
    const { from, to } = store.setMode({ mode, quote: `inloop mode ${name} ${mode}` });
    console.log(
      `${color.green('✓')} ${from === to ? 'already' : 'now'} ${modeChip(to, store.info().loop).toLowerCase()}`,
    );
  });

program
  .command('role')
  .description(
    'The role Claude plays in a loop (board, manager, collaborator (shown as coworker), employee, intern), how far it goes before checking in, and what you decide (ADR-055). Saying so in a meeting does the same.',
  )
  .argument('<name>')
  .argument('[role]', ROLES.join(' | '))
  .option('--step <step>', STEPS.join(' | '))
  .option('--involve <what>', INVOLVES.join(' | '))
  .action((name: string, role: string | undefined, o: { step?: string; involve?: string }) => {
    const store = openProject(name);
    if (role === undefined && !o.step && !o.involve) {
      const now = store.role();
      for (const r of ROLES)
        console.log(
          `${r === now.role ? color.green('●') : ' '} ${r.padEnd(12)} ${color.dim(ROLE_INFO[r].line)}`,
        );
      console.log(
        color.dim(`\n${roleSummary(now)}${now.source === 'set' ? '' : ` (${now.source})`}`),
      );
      return;
    }
    if (role !== undefined && !isRole(role))
      throw new Error(`no role "${role}"; pick one of ${ROLES.join(', ')}`);
    if (o.step && !isStep(o.step)) throw new Error(`no step "${o.step}"; ${STEPS.join(', ')}`);
    if (o.involve && !isInvolve(o.involve))
      throw new Error(`no involvement "${o.involve}"; ${INVOLVES.join(', ')}`);
    const { to } = store.setRole({
      ...(role && isRole(role) && { role }),
      ...(o.step && isStep(o.step) && { step: o.step }),
      ...(o.involve && isInvolve(o.involve) && { involve: o.involve }),
      quote: `inloop role ${name}`,
      via: 'app',
    });
    console.log(`${color.green('✓')} ${roleSummary(to).toLowerCase()}`);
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

program
  .command('host-report')
  .description(
    'How recent meetings went for the person (ADR-096): time to Claude’s first words, hand-offs to background workers, time to answer, delivery wait, plan usage. Read-only.',
  )
  .option('--since <when>', 'from this long ago (30m, 12h, 7d) or an ISO time', '7d')
  .option('--loop <name>', 'only this loop')
  .option(
    '--provider <p>',
    'only meetings this host provider ran or answered in (claude, gemini-text)',
  )
  .option('--json', 'the rows as JSON')
  .action((opts: { since: string; loop?: string; provider?: string; json?: boolean }) => {
    const sinceMs = parseSince(opts.since);
    if (sinceMs === undefined) throw new Error(`not a time: ${opts.since}`);
    const rows = hostReport(inloopHome(), {
      sinceMs,
      ...(opts.loop && { loop: opts.loop }),
      ...(opts.provider && { provider: opts.provider }),
    });
    console.log(opts.json ? JSON.stringify(rows, null, 2) : formatHostReport(rows));
  });

program
  .command('test-loop')
  .description(
    'Mark a loop as a test loop (synthetic: nothing real in it) and choose who hosts its meetings (ADR-097). Only a test loop may have a third-party host: the Gemini key is on the free tier, where Google may use what it is sent.',
  )
  .argument('<project>', 'the loop')
  .option('--host <provider>', 'claude or gemini-text')
  .option('--model <model>', 'the host model, e.g. gemini-3.5-flash-lite')
  .option('--off', 'not a test loop any more (its host goes back to Claude)')
  .action((project: string, opts: { host?: string; model?: string; off?: boolean }) => {
    const store = openProject(project);
    if (opts.host && !['claude', 'gemini-text', 'gemini'].includes(opts.host))
      throw new Error(`--host claude or gemini-text, not ${opts.host}`);
    if (opts.off) store.setDev({ testLoop: false, hostProvider: null, hostModel: null });
    else
      store.setDev({
        testLoop: true,
        ...(opts.host && { hostProvider: opts.host === 'gemini' ? 'gemini-text' : opts.host }),
        ...(opts.model && { hostModel: opts.model }),
      });
    const d = store.dev();
    console.log(
      d.testLoop
        ? `${project} is a test loop; its meetings are hosted by ${d.hostProvider ?? 'claude'}${d.hostModel ? ` (${d.hostModel})` : ''}.`
        : `${project} is not a test loop; Claude hosts its meetings.`,
    );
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
  .option('--host <model>', 'the model that hosts meetings, in place of the configured one')
  .option('--host-thinking <mode>', 'adaptive or off: whether the host thinks first (ADR-078)')
  .option('--host-effort <level>', "the host's effort: low, medium or high (ADR-078)")
  .option('--builder <model>', 'the model that builds, in place of the configured one (ADR-151)')
  .option('--builder-effort <level>', "the builder's effort: low, medium, high, xhigh or max")
  .action(
    async (
      cases: string[],
      opts: {
        repeat: string;
        label?: string;
        save: boolean;
        host?: string;
        hostThinking?: string;
        hostEffort?: string;
        builder?: string;
        builderEffort?: string;
      },
    ) => {
      const loaded = loadConfig();
      // Compares hosts without touching config.json (ADR-076, ADR-078).
      const config = ConfigSchema.parse({
        ...loaded,
        models: {
          ...loaded.models,
          ...(opts.host && { host: opts.host }),
          ...(opts.builder && { builder: opts.builder }),
        },
        meeting: {
          ...loaded.meeting,
          ...(opts.hostThinking && { hostThinking: opts.hostThinking }),
        },
        effort: {
          ...loaded.effort,
          ...(opts.hostEffort && { host: opts.hostEffort }),
          ...(opts.builderEffort && { builder: opts.builderEffort }),
        },
      });
      const names = cases.length ? cases : listCases();
      console.log(color.dim(`${names.length} case(s) × ${opts.repeat}: ${names.join(', ')}`));
      const result = await runSuite(config, {
        names,
        repeat: Number(opts.repeat),
        ...(opts.label && { label: opts.label }),
        onCase: (r) => console.log(`\n${formatCase(r, billingMode(config))}`),
      });
      console.log(formatScorecard(result));
      const presentation = formatPresentationTable(result);
      if (presentation) console.log(presentation);
      if (opts.save) console.log(color.dim(`saved ${saveHistory(result)}`));
      process.exitCode = result.cases.every((c) => c.pass) ? 0 : 1;
    },
  );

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
        ? `${color.yellow('!')} saved as an eval candidate${r.candidate.reason === 'judge-disagrees' ? ` (${r.candidate.note})` : ''}: ${r.path}`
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
  .command('phone')
  .description('Serve the companion phone app on this Mac (ADR-040)')
  .option('--pair [name]', 'pair a new phone first and print its link')
  .option('--port <n>', 'port to listen on', String(PHONE_PORT))
  .option('--list', 'list paired phones and exit')
  .option('--unpair <id>', 'remove a paired phone and exit')
  .option(
    '--demo-meeting',
    'play a scripted meeting to the phone, for trying the app (no Claude calls)',
  )
  .option(
    '--demo-home',
    'serve made-up loops, calendar and inbox (and the demo meeting on Meet now), touching no real project; for screenshots',
  )
  .option('--connect', 'also relay through Connect (ADR-041), if it is on')
  .action(
    async (opts: {
      pair?: string | boolean;
      port: string;
      list?: boolean;
      unpair?: string;
      demoMeeting?: boolean;
      demoHome?: boolean;
      connect?: boolean;
    }) => {
      if (opts.list) {
        for (const p of pairedPhones()) console.log(`${p.id}  ${p.name}  paired ${p.pairedAt}`);
        return;
      }
      if (opts.unpair) {
        console.log(removePhone(opts.unpair) ? 'Unpaired.' : 'No phone with that id.');
        return;
      }
      const port = Number.isInteger(Number(opts.port)) ? Number(opts.port) : PHONE_PORT;
      if (opts.pair) {
        const phone = addPhone(typeof opts.pair === 'string' ? opts.pair : 'iPhone');
        console.log('Open this on the phone (or paste it into the app):');
        console.log(color.green(pairingLink(phone, port || PHONE_PORT)));
      } else if (!pairedPhones().length) {
        console.log(color.yellow('No phone is paired yet: run `inloop phone --pair`.'));
      }
      const log = (l: string) => console.log(color.dim(l));
      const publish = (e: UiEvent) => {
        hub.publish(e);
        bridge.publish(e);
      };
      let service: InLoopService | undefined;
      let hub: PhoneHub;
      if (opts.demoHome) {
        const demo = new DemoHome(publish);
        hub = new PhoneHub({
          service: demo,
          snapshots: demo,
          mac: 'Demo Mac',
          ledger: CommandLedger.inMemory(),
          // The demo meeting's stage is a real page, pictured like a project's.
          stage: demoStageRenderer(),
          log,
        });
      } else {
        service = new InLoopService({ emit: publish, allowPromote: false, noSpeech: true });
        hub = new PhoneHub({
          service,
          log,
          ...(opts.demoMeeting && { stage: demoStageRenderer() }),
        });
      }
      const call = service
        ? (m: string, a: unknown[]) => (service as InLoopService).call(m, a)
        : async () => {
            throw new Error('The demo serves v2 only.');
          };
      // INLOOP_PHONE_ADVERTISE=0 keeps a throwaway copy off Bonjour, as the app's service does.
      const advertise = process.env.INLOOP_PHONE_ADVERTISE !== '0';
      const bridge = new PhoneBridge({ call, hub, port, advertise, log });
      const listening = await bridge.start();
      console.log(`Serving the phone on port ${listening}. Ctrl-C to stop.`);
      const cloud = opts.connect ? macConnect(hub, log) : undefined;
      // A phone that unpairs itself (phone:leave) is forgotten here too.
      hub.onLeave(async ({ lan, connect }) => {
        const phone = pairedPhones().find(
          (p) => p.id === lan || (connect && p.connect === connect),
        );
        if (phone) {
          removePhone(phone.id);
          bridge.drop(phone.id);
        }
        const uid = connect ?? phone?.connect;
        if (uid && cloud)
          await cloud.revoke(uid).catch((err: Error) => log(`leave: ${err.message}`));
        log(`${phone?.name ?? 'a phone'} unpaired itself`);
      });
      await cloud?.start();
      const demo = new AbortController();
      if (opts.demoMeeting) void playDemoMeeting(publish, 1000, demo.signal);
      await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
      demo.abort();
      await cloud?.stop();
      hub.close();
      await bridge.stop();
      service?.shutdown();
    },
  );

program
  .command('phone-log')
  .description(
    "The iPhone's log merged with the Mac's shell.log, in time order (ADR-086): read this first for phone meeting bugs",
  )
  .option(
    '--meeting <id>',
    'one meeting: a run id (run_…), the Mac’s mtg_… id, or the phone’s mtg tag',
  )
  .option('--since <when>', 'from this long ago (90s, 30m, 1h, 2d) or an ISO time', '1h')
  .option('--until <when>', 'up to this long ago, or an ISO time')
  .option('--category <list>', 'only these categories, comma-separated (voice,recognizer,…)')
  .option('--loop <name>', 'only phone lines from this loop’s meetings')
  .option('--phone-only', 'leave out the Mac’s shell.log')
  .option(
    '--dir <dir>',
    'where phone.log is (default: INLOOP_LOG_DIR, INLOOP_HOME/.inloop/logs, or ~/Library/Logs/In the Loop)',
  )
  .option(
    '--shell <file>',
    'the Mac’s log to merge (default: shell.log in ~/Library/Logs/In the Loop)',
  )
  .action(
    (opts: {
      meeting?: string;
      since: string;
      until?: string;
      category?: string;
      loop?: string;
      phoneOnly?: boolean;
      dir?: string;
      shell?: string;
    }) => {
      const dir = opts.dir ?? logDir();
      const filter: LogFilter = {
        ...(opts.phoneOnly && { phoneOnly: true }),
        ...(opts.loop && { loop: opts.loop }),
        ...(opts.category && {
          categories: opts.category
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean),
        }),
      };
      if (opts.meeting) {
        const w = meetingWindow(inloopHome(), opts.meeting);
        filter.meeting = w?.run || opts.meeting;
        if (w) {
          filter.since = w.since;
          filter.until = w.until;
          filter.loop ??= w.project;
          console.log(
            color.dim(
              `${w.project} ${w.run}${w.meeting ? ` (${w.meeting})` : ''}: ${new Date(w.since).toISOString()} → ${new Date(w.until).toISOString()}`,
            ),
          );
        }
      } else {
        const since = parseSince(opts.since);
        if (since === undefined) {
          console.error(`--since: "${opts.since}" isn't a time (try 30m, 2h, 1d or an ISO time)`);
          process.exitCode = 1;
          return;
        }
        filter.since = since;
        if (opts.until) filter.until = parseSince(opts.until);
      }
      const phone = readPhoneLog(dir);
      const shellFile = opts.shell ?? join(macLogDir(), SHELL_LOG);
      const mac =
        !opts.phoneOnly && existsSync(shellFile)
          ? parseShellLog(readFileSync(shellFile, 'utf8'))
          : [];
      const lines = mergeLogs(phone, mac, filter);
      if (!phone.length)
        console.log(
          color.yellow(`No phone log in ${dir} yet (the phone sends it while connected).`),
        );
      for (const e of lines) {
        const text = formatEntry(e);
        console.log(
          e.level === 'ERROR'
            ? color.red(text)
            : e.level === 'WARN'
              ? color.yellow(text)
              : e.source === 'mac'
                ? color.dim(text)
                : text,
        );
      }
      console.log(color.dim(`${lines.length} lines · phone.log in ${dir} · ${shellFile}`));
    },
  );

program
  .command('connect <action> [phone]')
  .description(
    'Connect, the encrypted cloud relay for the phone (ADR-041): on, off, status, pair, revoke <uid>',
  )
  .option('--yes', 'pair: let the first phone that claims the invite in without asking')
  .action(async (action: string, phone: string | undefined, opts: { yes?: boolean }) => {
    const service = new InLoopService({ emit: () => {}, allowPromote: false, noSpeech: true });
    const hub = new PhoneHub({ service });
    try {
      await runConnect(action, phone, { hub, ...(opts.yes && { yes: true }) });
    } finally {
      hub.close();
      service.shutdown();
    }
  });

program
  .parseAsync(process.argv)
  // Live edits may have started a headless browser for screenshots; don't let it keep us alive.
  .finally(() => closeBrowser());
