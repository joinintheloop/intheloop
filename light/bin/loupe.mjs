#!/usr/bin/env node
// `loupe`: start Claude Code in this folder with the Loupe channel on, so feedback from the
// Chrome side panel lands in this session. Every other argument goes straight to `claude`
// (`loupe --continue` picks your last conversation back up).

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const channel = resolve(here, '../server/channel.mjs');
const extension = resolve(here, '../extension');
const stateDir = process.env.LOUPE_STATE_DIR || join(homedir(), '.loupe');
const [command, ...rest] = process.argv.slice(2);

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

if (command === 'help' || command === '--help' || command === '-h') {
  console.log(`loupe: point at your site in Chrome, tell Claude Code.

  loupe [claude args]     start Claude Code here with Loupe on (try: loupe --continue)
  loupe sessions          the sessions Loupe can reach right now
  loupe send "<note>"     send a note to the session in this folder, without the browser
  loupe extension         where the Chrome extension is, and how to load it`);
} else if (command === 'extension') {
  console.log(`The extension is at:\n  ${extension}\n
Load it once: open chrome://extensions, turn on Developer mode, choose "Load unpacked",
and pick that folder. Then click the Loupe icon to open the side panel.`);
} else if (command === 'sessions') {
  const list = sessions();
  if (list.length === 0) console.log('No sessions. Run `loupe` in a project folder.');
  for (const session of list) console.log(`${session.port}  ${session.cwd}`);
} else if (command === 'send') {
  const note = rest.join(' ').trim();
  const session = sessions().find((s) => s.cwd === process.cwd()) ?? sessions()[0];
  if (!note || !session) {
    console.error(
      note ? 'No session to send to. Run `loupe` first.' : 'Usage: loupe send "<note>"',
    );
    process.exit(1);
  }
  const res = await fetch(`http://127.0.0.1:${session.port}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loupe': 'cli' },
    body: JSON.stringify({ note }),
  });
  console.log(res.ok ? `Sent to ${session.cwd}` : `Failed: ${res.status}`);
  process.exit(res.ok ? 0 : 1);
} else {
  // The channel is registered for this one run through --mcp-config, so nothing is written into
  // the project and other Claude sessions never start the server.
  const config = join(tmpdir(), `loupe-mcp-${process.pid}.json`);
  writeFileSync(
    config,
    JSON.stringify({ mcpServers: { loupe: { command: process.execPath, args: [channel] } } }),
  );
  const args = [
    '--mcp-config',
    config,
    '--dangerously-load-development-channels',
    'server:loupe',
    ...process.argv.slice(2),
  ];
  const child = spawn(process.env.LOUPE_CLAUDE || 'claude', args, { stdio: 'inherit' });
  const cleanUp = () => rmSync(config, { force: true });
  child.on('exit', (code) => {
    cleanUp();
    process.exit(code ?? 0);
  });
  child.on('error', (error) => {
    cleanUp();
    console.error(`Could not start claude: ${error.message}`);
    process.exit(1);
  });
  // The terminal sends these to claude as well; wait for it to finish so the tidy-up above runs.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
}
