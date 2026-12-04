#!/usr/bin/env node
// Claude Code runs this on a few hooks of a session started with `loop` (see `loop`'s settings):
// when a prompt is submitted, when a turn stops, and when the session has sat idle. It tells that
// session's channel server, so the side panel shows whether Claude is working, including on work
// started in the terminal. It finds the server by LOOP_RUN, which `loop` puts in the environment
// of both. It never fails the hook: whatever goes wrong, it exits 0 and prints nothing.
//
//   node hook.mjs busy|idle   (the hook's JSON on stdin)

import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const state = process.argv[2] === 'busy' ? 'busy' : 'idle';
const run = process.env.LOOP_RUN;
const stateDir = process.env.LOOP_STATE_DIR || join(homedir(), '.intheloop');

async function readInput() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 2_000_000) break;
  }
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function portOf(id) {
  for (const name of readdirSync(stateDir)) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const session = JSON.parse(readFileSync(join(stateDir, name), 'utf8'));
      if (session.run === id) return session.port;
    } catch {
      // A file being written or removed.
    }
  }
  return null;
}

try {
  if (run) {
    const input = await readInput();
    const port = portOf(run);
    if (port) {
      // Only what the panel needs: which event, and whether the prompt was the panel's own
      // feedback arriving (a channel event), never the prompt's words.
      const prompt = typeof input.prompt === 'string' ? input.prompt : '';
      await fetch(`http://127.0.0.1:${port}/state`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-loop': 'hook' },
        body: JSON.stringify({
          state,
          event: String(input.hook_event_name ?? ''),
          fromPanel: prompt.includes('<channel source="loop"'),
        }),
        signal: AbortSignal.timeout(1000),
      });
    }
  }
} catch {
  // The panel is a nicety; the session must not notice.
}
process.exit(0);
