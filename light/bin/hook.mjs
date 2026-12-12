#!/usr/bin/env node
// Claude Code runs this on a few hooks of a session started with `loop` (see `loop`'s settings):
// when a prompt is submitted, when a turn stops, and when the session has sat idle. It tells that
// session's channel server, so the side panel shows whether Claude is working, including on work
// started in the terminal. It finds the server by LOOP_RUN, which `loop` puts in the environment
// of both. It never fails the hook: whatever goes wrong, it exits 0 and prints nothing.
//
// On PreToolUse it is the guard for Later items (server/later.mjs): while one runs with nobody
// watching, anything but an edit inside the project folder gets "ask", so it waits for a click
// (in the terminal, or Allow in the side panel). The rest of the time it says nothing.
//
//   node hook.mjs busy|idle|guard   (the hook's JSON on stdin)

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const mode = process.argv[2];
const state = mode === 'busy' ? 'busy' : 'idle';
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

function sessionOf(id) {
  for (const name of readdirSync(stateDir)) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const session = JSON.parse(readFileSync(join(stateDir, name), 'utf8'));
      if (session.run === id) return session;
    } catch {
      // A file being written or removed.
    }
  }
  return null;
}

// Hold the tool call for a click, saying why.
let guarding = false;
let asked = false;
function ask(why) {
  asked = true;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `In the Loop: a Later item is running while you're away, and ${why}.`,
      },
    }),
  );
}

try {
  if (run && mode === 'guard') {
    const session = sessionOf(run);
    // The common case, nothing running unattended, decides without reading the input.
    if (session?.unattended?.cwd) {
      guarding = true;
      const input = await readInput();
      const { guard } = await import('../server/later.mjs');
      const cwd = session.unattended.cwd;
      const why = guard(input.tool_name, input.tool_input ?? {}, cwd, {
        shots: session.unattended.shots ? [session.unattended.shots] : [],
        // `git check-ignore` exits 0 for a path git ignores.
        ignored: (path) => {
          try {
            execFileSync('git', ['check-ignore', '-q', '--', path], { cwd, stdio: 'ignore' });
            return true;
          } catch (error) {
            // 1 is "not ignored"; anything else (no git) can't be checked, so it isn't trusted.
            return error.status !== 1;
          }
        },
      });
      if (why) ask(why);
    }
  } else if (run) {
    const input = await readInput();
    const port = sessionOf(run)?.port;
    // A session that starts (or resumes, or is cleared) is idle; one compacted may be mid-turn.
    const midTurn = input.hook_event_name === 'SessionStart' && input.source === 'compact';
    if (port && !midTurn) {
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
  // The panel is a nicety; the session must not notice. The guard, though, fails closed.
  if (guarding && !asked) ask('the guard could not check this call');
}
process.exit(0);
