#!/usr/bin/env node
// In the Loop for Chrome's small commands (help, sessions, send, extension). Starting Claude Code itself is the
// shell script beside this file, `loop`.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, '../extension');
const stateDir = process.env.LOOP_STATE_DIR || join(homedir(), '.intheloop');
const [command, ...rest] = process.argv.slice(2);
// A path as one shell word, for a hook's command line.
const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

const sessions = () => {
  if (!existsSync(stateDir)) return [];
  const live = [];
  for (const name of readdirSync(stateDir)) {
    if (!/^\d+\.json$/.test(name)) continue;
    const file = join(stateDir, name);
    try {
      const session = JSON.parse(readFileSync(file, 'utf8'));
      process.kill(session.pid, 0);
      live.push(session);
    } catch {
      // Left by a session that was killed before it could tidy up.
      rmSync(file, { force: true });
    }
  }
  return live;
};

if (command === 'files') {
  // For `loop` (the shell script), before it starts Claude Code: the channel server for
  // --mcp-config, and the hooks for --settings that report when Claude is working.
  const dir = rest[0] || stateDir;
  const node = process.execPath;
  const hook = (state) => ({
    hooks: [
      {
        type: 'command',
        command: `${quote(node)} ${quote(join(here, 'hook.mjs'))} ${state}`,
        timeout: 5,
      },
    ],
  });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(dir, 'mcp.json'),
    `${JSON.stringify({
      mcpServers: { loop: { command: node, args: [resolve(here, '../server/channel.mjs')] } },
    })}\n`,
  );
  writeFileSync(
    join(dir, 'settings.json'),
    `${JSON.stringify({
      // The reply tool only sends a message to the side panel. Without this, Claude Code asks for
      // permission on the first reply of every session, and the change looks stuck in the panel
      // until someone answers (seen in a real session, ticket #251).
      permissions: { allow: ['mcp__loop__reply'] },
      hooks: {
        UserPromptSubmit: [hook('busy')],
        Stop: [hook('idle')],
        StopFailure: [hook('idle')],
        // An interrupted turn has no Stop; the idle notice a minute later sets it right.
        Notification: [{ matcher: 'idle_prompt', ...hook('idle') }],
      },
    })}\n`,
  );
} else if (command === 'help' || command === '--help' || command === '-h') {
  console.log(`loop: point at your site in Chrome, tell Claude Code.

  loop [claude args]     start Claude Code here with In the Loop on (try: loop --continue)
  loop sessions          the sessions the side panel can reach right now
  loop send "<note>"     send a note to the session in this folder, without the browser
  loop extension         where the Chrome extension is, and how to load it
  loop review            the morning review: what went wrong in this folder's sessions since the
                         last one, with a proposed CLAUDE.md line or test for each (it also runs
                         on its own at the first \`loop\` of the day; \`loop review off\` stops that)`);
} else if (command === 'extension') {
  console.log(`The extension is at:\n  ${extension}\n
Load it once: open chrome://extensions, turn on Developer mode, choose "Load unpacked",
and pick that folder. Then click the In the Loop icon to open the side panel.`);
} else if (command === 'sessions') {
  const list = sessions();
  if (list.length === 0) console.log('No sessions. Run `loop` in a project folder.');
  for (const session of list) console.log(`${session.port}  ${session.cwd}`);
} else if (command === 'send') {
  const note = rest.join(' ').trim();
  const session = sessions().find((s) => s.cwd === process.cwd()) ?? sessions()[0];
  if (!note || !session) {
    console.error(note ? 'No session to send to. Run `loop` first.' : 'Usage: loop send "<note>"');
    process.exit(1);
  }
  const res = await fetch(`http://127.0.0.1:${session.port}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loop': 'cli' },
    body: JSON.stringify({ note }),
  });
  console.log(res.ok ? `Sent to ${session.cwd}` : `Failed: ${res.status}`);
  process.exit(res.ok ? 0 : 1);
} else if (command === 'review') {
  await reviewCommand(rest);
} else {
  // Starting Claude Code is `light/bin/loop`, a shell script that execs `claude` so the terminal
  // sees Claude Code itself. This file holds the small commands.
  console.error(
    'Run `loop` (light/bin/loop) to start Claude Code with In the Loop on; `loop help` lists the rest.',
  );
  process.exit(1);
}

// The morning review (server/review.mjs). `loop` runs `review --auto` before it starts Claude
// Code: at the first start of the day it reviews the sessions since the last review, in the
// background, so the page is ready in the side panel by the time anything is sent.
async function reviewCommand(args) {
  const { latest, review, reviewDir } = await import('../server/review.mjs');
  const cwd = process.cwd();
  const offFile = join(stateDir, 'review-off');
  if (args[0] === 'off' || args[0] === 'on') {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    if (args[0] === 'off') writeFileSync(offFile, '');
    else rmSync(offFile, { force: true });
    console.log(
      args[0] === 'off'
        ? 'The morning review no longer runs on its own. `loop review` still runs one now.'
        : 'The morning review runs at the first `loop` of the day again.',
    );
    return;
  }
  const dir = reviewDir(stateDir, cwd);
  const lock = join(dir, 'running');
  const running = () => {
    try {
      process.kill(Number(readFileSync(lock, 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  };
  if (args.includes('--auto')) {
    if (existsSync(offFile) || process.env.LOOP_REVIEW === 'off' || running()) return;
    const today = new Date().toLocaleDateString('en-CA');
    if (latest(stateDir, cwd)?.date === today) return;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'review', '--quiet'], {
      cwd,
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
    return;
  }
  if (running()) {
    console.error('A review of this folder is already running.');
    process.exit(1);
  }
  const quiet = args.includes('--quiet');
  const sinceArg = args[args.indexOf('--since') + 1];
  const hours = args.includes('--since') ? Number(/^(\d+)h?$/.exec(sinceArg ?? '')?.[1]) : NaN;
  if (args.includes('--since') && !hours) {
    console.error('Usage: loop review [--since <hours>h] [--no-claude]');
    process.exit(1);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(lock, String(process.pid));
  try {
    const result = await review({
      cwd,
      stateDir,
      since: hours ? Date.now() - hours * 3600_000 : undefined,
      claude: !args.includes('--no-claude'),
    });
    if (quiet) return;
    if (!result) {
      console.log('No Claude Code sessions in this folder since the last review.');
      return;
    }
    const proposals = result.items.filter((item) => item.proposal).length;
    console.log(
      `${result.items.length === 0 ? 'Nothing went wrong' : `${result.items.length} thing${result.items.length === 1 ? '' : 's'} went wrong`} in ${result.sessions} session${result.sessions === 1 ? '' : 's'}` +
        (proposals ? `, ${proposals} with a proposed fix.` : '.'),
    );
    if (result.items.length && !result.asked && !args.includes('--no-claude')) {
      console.log('Claude Code could not be reached for proposals; the page lists what happened.');
    }
    console.log(`The page: ${join(dir, `${result.date}.md`)}`);
    if (proposals) console.log('Keep, Adjust or Undo each one from the side panel in Chrome.');
  } finally {
    rmSync(lock, { force: true });
  }
}
