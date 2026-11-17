#!/usr/bin/env node
// In the Loop for Chrome's small commands (help, sessions, send, extension). Starting Claude Code itself is the
// shell script beside this file, `loop`.

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, '../extension');
const stateDir = process.env.LOOP_STATE_DIR || join(homedir(), '.intheloop');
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
  console.log(`loop: point at your site in Chrome, tell Claude Code.

  loop [claude args]     start Claude Code here with In the Loop on (try: loop --continue)
  loop sessions          the sessions the side panel can reach right now
  loop send "<note>"     send a note to the session in this folder, without the browser
  loop extension         where the Chrome extension is, and how to load it`);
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
} else {
  // Starting Claude Code is `light/bin/loop`, a shell script that execs `claude` so the terminal
  // sees Claude Code itself. This file holds the small commands.
  console.error(
    'Run `loop` (light/bin/loop) to start Claude Code with In the Loop on; `loop help` lists the rest.',
  );
  process.exit(1);
}
