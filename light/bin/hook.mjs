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
//   node hook.mjs late              (SessionStart's notice, once the server is up; see below)

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2];
/** How long a new session's idle notice waits for its channel server to start. */
const LATE_WAIT_MS = Number(process.env.LOOP_LATE_WAIT_MS) || 5 * 60_000;
const state = mode === 'busy' ? 'busy' : 'idle';
const run = process.env.LOOP_RUN;
const stateDir = process.env.LOOP_STATE_DIR || join(homedir(), '.intheloop');
// Notices from before this session's server started (`late`, below). LOOP_RUN is digits and a dash.
const earlyFile = join(stateDir, `early-${String(run).replace(/[^\w-]/g, '')}.json`);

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

async function tell(port, body, path = '/state') {
  await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loop': 'hook' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(1000),
  });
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
      if (why) {
        ask(why);
        // The prompt Claude Code relays to the panel doesn't carry this reason: the server adds
        // it to the card. The call is held either way, so a server that doesn't answer is fine.
        if (session.port) {
          const args = input.tool_input ?? {};
          const detail = args.command ?? args.file_path ?? args.notebook_path ?? args.path ?? '';
          await tell(session.port, { tool: input.tool_name, why, detail }, '/held').catch(() => {});
        }
      }
    }
  } else if (run && mode === 'late') {
    // The notices from before the server started, handed over by the hook below: wait for the
    // server, then tell it the latest of them (a prompt typed meanwhile makes that "busy").
    const end = Date.now() + LATE_WAIT_MS;
    let port = sessionOf(run)?.port;
    while (!port && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 200));
      port = sessionOf(run)?.port;
    }
    let early = null;
    try {
      early = JSON.parse(readFileSync(earlyFile, 'utf8'));
    } catch {
      // None saved.
    }
    rmSync(earlyFile, { force: true });
    if (port && early) await tell(port, { ...early, late: true });
  } else if (run) {
    const input = await readInput();
    const port = sessionOf(run)?.port;
    // A session that starts (or resumes, or is cleared) is idle; one compacted may be mid-turn.
    const event = String(input.hook_event_name ?? '');
    const midTurn = event === 'SessionStart' && input.source === 'compact';
    // Only what the panel needs: which event, and whether the prompt was the panel's own
    // feedback arriving (a channel event), never the prompt's words.
    const prompt = typeof input.prompt === 'string' ? input.prompt : '';
    const notice = { state, event, fromPanel: prompt.includes('<channel source="loop"') };
    if (port && !midTurn) {
      await tell(port, notice);
    } else if (!port && !midTurn && (event === 'SessionStart' || existsSync(earlyFile))) {
      // A new session runs SessionStart before Claude Code has started the channel server, so
      // there is no server to tell yet, and without this the panel (and the Later queue) never
      // learns the session is idle (seen live, ticket #286). SessionStart starts a child that
      // waits for the server in the background, since the hook must not hold up the start; until
      // it has, each notice is kept for it to send (the latest wins: a prompt typed meanwhile).
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(earlyFile, JSON.stringify(notice));
      if (event === 'SessionStart') {
        spawn(process.execPath, [fileURLToPath(import.meta.url), 'late'], {
          detached: true,
          stdio: 'ignore',
          env: process.env,
        }).unref();
      }
    }
  }
} catch {
  // The panel is a nicety; the session must not notice. The guard, though, fails closed.
  if (guarding && !asked) ask('the guard could not check this call');
}
process.exit(0);
