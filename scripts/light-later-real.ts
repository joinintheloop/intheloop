// Live check of the Later queue (B46, ticket #286) against a REAL Claude Code session: nothing
// here plays Claude. It makes a throwaway project, queues a Later item asking for `npm install`
// before the session starts, then starts `light/bin/loop --permission-mode bypassPermissions` in
// a pseudo terminal (expect, which answers Claude Code's startup questions) with
// LOOP_LATER_IDLE_MIN=0, and opens the side panel in Playwright's Chromium. It checks:
//   - the SessionStart hook marks the new session idle: the item starts with nothing typed,
//     sooner than the 60-second idle notice could have started it;
//   - the PreToolUse guard holds `npm install` even under bypassPermissions, and the panel shows
//     the prompt with Allow / Not now; Not now there answers it and nothing is installed;
//   - the status line pass-through saves plan.json and still prints the person's own status line
//     (whatever their ~/.claude/settings.json runs), seen in the terminal's output.
//
//   npx tsx scripts/light-later-real.ts [shots-dir]
//
// Spends a little plan usage (one short turn). Needs `expect` (macOS has it). The throwaway
// folders go when it passes and stay (path printed) when it fails.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const shots = resolve(process.argv[2] || join(root, 'scratch/laterreal'));
mkdirSync(shots, { recursive: true });
writeFileSync(join(shots, 'run.log'), '');
// The real path: the channel server keys the queue by its cwd, which on macOS is /private/var/…
// for a folder under /var/….
const work = realpathSync(mkdtempSync(join(tmpdir(), 'inloop-later-real-')));
const project = join(work, 'project');
const stateDir = join(work, 'state');
const profile = join(work, 'chrome');
const termLog = join(work, 'terminal.log');
mkdirSync(project);
mkdirSync(stateDir);

const t0 = Date.now();
const log = (line: string) => {
  const stamped = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`;
  console.log(stamped);
  appendFileSync(join(shots, 'run.log'), `${stamped}\n`);
};
let failed = false;
const check = (ok: unknown, what: string) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: () => T | Promise<T>, ms: number, every = 500): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await what();
    if (value) return value;
    await sleep(every);
  }
  return null;
}
const CURSOR_MOVE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[CG]`, 'g');
// The terminal's output with the escapes out, so words can be looked for.
const terminal = () => {
  try {
    // Claude Code places words with cursor moves rather than spaces: those become a space.
    return stripVTControlCharacters(readFileSync(termLog, 'utf8').replace(CURSOR_MOVE, ' '));
  } catch {
    return '';
  }
};

// The project: a git repository with a package.json and nothing to install, so an `npm install`
// that got through would only write package-lock.json.
writeFileSync(
  join(project, 'package.json'),
  `${JSON.stringify({ name: 'later-check', version: '1.0.0', private: true }, null, 2)}\n`,
);
writeFileSync(
  join(project, 'index.html'),
  '<!doctype html>\n<title>Later check</title>\n<h1 id="title">Hello</h1>\n',
);
const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
git('init', '-q');
git('add', '.');
git('-c', 'user.email=later@check', '-c', 'user.name=later check', 'commit', '-qm', 'init');

// The page the panel's tab shows.
const site = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(readFileSync(join(project, 'index.html')));
}).listen(0, '127.0.0.1');
await new Promise((r) => site.once('listening', r));
const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

// The Later item, queued before the session exists, as the panel's Later button would.
const later = await import(join(root, 'light/server/later.mjs'));
const note =
  'Run `npm install` in this folder now, with the Bash tool, so package-lock.json exists. It ' +
  'will ask for permission; that is expected, so ask rather than skipping it. If it is refused, ' +
  'say so with the reply tool and stop.';
const added = later.add(stateDir, project, { note, url: siteUrl });
check(added.item, `queued a Later item before the session started (${added.item?.id})`);
const itemState = () =>
  later.load(stateDir, project).find((i: { id: string }) => i.id === added.item.id);

// Claude Code in a pseudo terminal. expect answers the startup questions (trust this folder,
// bypass permissions, development channels) and then only watches; nothing is typed after.
const script = join(work, 'loop.exp');
writeFileSync(
  script,
  `set timeout 60
log_file -noappend ${termLog}
spawn ${join(root, 'light/bin/loop')} --permission-mode bypassPermissions
stty rows 45 columns 120 < $spawn_out(slave,name)
expect {
  -re "Quick" { expect -re "confirm"; sleep 6; send "\\033\\[B"; sleep 0.5; send "\\r"; exp_continue }
  -re "Bypass" { expect -re "confirm"; sleep 6; send "\\033\\[B"; sleep 0.5; send "\\r"; exp_continue }
  -re "Channels:" { expect -re "confirm"; sleep 6; send "\\r" }
  timeout { exit 3 }
}
set timeout -1
expect eof
`,
);
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LOOP_STATE_DIR: stateDir,
  LOOP_PORT_FIRST: '47900',
  LOOP_LATER_IDLE_MIN: '0',
  LOOP_REVIEW: 'off',
};
delete env.LOOP_STATUSLINE;
delete env.LOOP_RUN;
const started = Date.now();
const claude: ChildProcess = spawn('expect', [script], {
  cwd: project,
  env,
  stdio: 'ignore',
  detached: true,
});
log(`started loop in ${project}`);

declare const chrome: {
  tabs: { query(q: { url: string }): Promise<{ id: number }[]> };
  windows: { create(o: Record<string, unknown>): Promise<unknown> };
};

let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null;
try {
  const session = await until(() => {
    const name = readdirSync(stateDir).find((f) => /^\d+\.json$/.test(f));
    return name ? JSON.parse(readFileSync(join(stateDir, name), 'utf8')) : null;
  }, 90_000);
  if (!session) throw new Error('the session never started its channel server');
  log(`channel server on port ${session.port}`);

  // 1. SessionStart marks the session idle: the item starts with nothing typed.
  const running = await until(() => itemState()?.state !== 'waiting' && itemState(), 120_000);
  const startedIn = (Date.now() - started) / 1000;
  check(
    running && startedIn < 55,
    `the item started on its own ${startedIn.toFixed(0)}s after launch (state ${running?.state}); the idle notice would take 60s or more`,
  );

  // 2. The panel.
  const extension = join(root, 'light/extension');
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.LOOP_CHROMIUM
      ? { executablePath: process.env.LOOP_CHROMIUM }
      : { channel: 'chromium' }),
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [
      ...(process.env.LOOP_CHROMIUM ? ['--headless=new'] : []),
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(siteUrl);
  const tabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` });
    return tab?.id;
  }, siteUrl);
  const [panel] = await Promise.all([
    context.waitForEvent('page'),
    worker.evaluate(
      ({ id, port }) =>
        chrome.windows.create({
          url: `panel.html?tab=${id}&port=${port}`,
          type: 'popup',
          width: 390,
          height: 760,
        }),
      { id: tabId, port: session.port },
    ),
  ]);
  await panel.setViewportSize({ width: 390, height: 760 });
  await panel.waitForSelector('#session:not([hidden])', { timeout: 15_000 });
  log(`panel found session: ${await panel.textContent('#session-name')}`);

  // 3. The guard holds npm install, under bypassPermissions, and the panel shows it.
  const ask = await panel
    .waitForSelector('.ask:has(.allow)', { timeout: 240_000 })
    .catch(() => null);
  const askText = ask ? ((await ask.textContent()) ?? '').replace(/\s+/g, ' ').trim() : '';
  check(ask, `the panel shows a permission prompt: ${JSON.stringify(askText.slice(0, 400))}`);
  check(/npm install/.test(askText), 'the prompt is for npm install');
  check(
    ask && (await panel.locator('.ask .deny').first().textContent())?.trim() === 'Not now',
    'it offers Allow and Not now',
  );
  await panel.screenshot({ path: join(shots, '1-panel-asks.png') });
  const inTerminal = terminal().replace(/\s+/g, ' ');
  check(
    /In the Loop: a Later item is running while you/.test(inTerminal) ||
      /proceed/i.test(inTerminal),
    'the terminal holds the same call for a click (bypassPermissions did not wave it through)',
  );
  check(!existsSync(join(project, 'package-lock.json')), 'nothing ran while it waited');

  // 4. Not now in the panel answers it.
  if (ask) await panel.locator('.ask .deny').first().click();
  log('pressed Not now');
  const replied = await panel
    .waitForSelector('.msg.claude', { timeout: 180_000 })
    .catch(() => null);
  log(
    `Claude replied: ${replied ? ((await replied.textContent()) ?? '').trim().slice(0, 300) : '(nothing)'}`,
  );
  const finished = await until(
    () => ['done', 'stopped'].includes(itemState()?.state) && itemState(),
    180_000,
  );
  check(
    finished,
    `the item finished (${finished?.state}${finished?.why ? `: ${finished.why}` : ''})`,
  );
  check(!existsSync(join(project, 'package-lock.json')), 'npm install never ran after Not now');
  await panel.waitForTimeout(800);
  await panel.screenshot({ path: join(shots, '2-panel-after.png'), fullPage: true });

  // 5. The status line pass-through.
  const plan = (() => {
    try {
      return JSON.parse(readFileSync(join(stateDir, 'plan.json'), 'utf8'));
    } catch {
      return null;
    }
  })();
  check(
    plan?.week && Number.isFinite(plan.week.used),
    `plan.json saved: ${plan ? JSON.stringify(plan.week) : 'missing'}`,
  );
  const own = (() => {
    try {
      const line = JSON.parse(
        readFileSync(join(process.env.HOME ?? '', '.claude/settings.json'), 'utf8'),
      ).statusLine;
      return line?.type === 'command' ? String(line.command) : null;
    } catch {
      return null;
    }
  })();
  if (own) {
    // The person's own status line, run by hand on the same kind of input, and its first word.
    const output = execFileSync('/bin/sh', ['-c', own], {
      cwd: project,
      input: JSON.stringify({ cwd: project, workspace: { current_dir: project } }),
      encoding: 'utf8',
    });
    const sample = stripVTControlCharacters(output).trim();
    const word = sample.split(/\s+/).find((w) => /^[a-z]{3,}$/i.test(w)) ?? sample.slice(0, 8);
    check(
      terminal().includes(word),
      `the terminal shows the person's own status line (${own}: ${JSON.stringify(sample)}, looked for ${JSON.stringify(word)})`,
    );
  } else {
    log('no status line of their own in ~/.claude/settings.json; pass-through not checked');
  }
} catch (error) {
  check(false, String(error instanceof Error ? error.message : error));
} finally {
  writeFileSync(join(shots, 'terminal.txt'), terminal());
  await context?.close().catch(() => {});
  site.close();
  try {
    if (claude.pid) process.kill(-claude.pid, 'SIGTERM');
  } catch {
    // Gone already.
  }
  await sleep(1500);
  try {
    if (claude.pid) process.kill(-claude.pid, 'SIGKILL');
  } catch {
    // Gone.
  }
  if (failed) {
    log(`FAILED; kept ${work}`);
  } else {
    rmSync(work, { recursive: true, force: true });
    log('passed');
  }
}
process.exit(failed ? 1 : 0);
