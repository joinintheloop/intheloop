#!/usr/bin/env node
// The status line of a session started with `loop`. Claude Code hands its status line the plan's
// usage (`rate_limits`: the weekly window's percent used and its reset), and nothing else in a
// session does. This keeps that reading in the state folder for the Later queue
// (server/later.mjs), then runs the person's own status line, if they have one, with the same
// input, and prints what it prints. So their status line looks as it did. LOOP_STATUSLINE=off
// leaves the status line alone (`loop` then doesn't set this at all).
//
//   node statusline.mjs   (Claude Code's status line JSON on stdin)

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const stateDir = process.env.LOOP_STATE_DIR || join(homedir(), '.intheloop');

async function readInput() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 2_000_000) break;
  }
  return text;
}

/** The plan reading from a status line input: { week: { used, resetsAt } }, or null. */
export function readingOf(input) {
  const limits = input?.rate_limits;
  const week = limits?.seven_day;
  const used = Number(week?.used_percentage);
  if (!week || !Number.isFinite(used)) return null;
  const resets = Number(week.resets_at);
  const resetsAt = Number.isFinite(resets)
    ? resets
    : Math.floor(Date.parse(String(week.resets_at)) / 1000) || null;
  return { week: { used, resetsAt } };
}

/**
 * The person's own status line command, from the settings Claude Code would have used without
 * `loop`: the project's local settings, then its shared ones, then their own.
 */
export function ownCommand(cwd, home = homedir()) {
  const config = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const files = [
    join(cwd, '.claude', 'settings.local.json'),
    join(cwd, '.claude', 'settings.json'),
    join(config, 'settings.json'),
  ];
  for (const file of files) {
    try {
      const line = JSON.parse(readFileSync(file, 'utf8')).statusLine;
      if (line?.type === 'command' && typeof line.command === 'string' && line.command.trim()) {
        // Ours again (a settings file that copied it) would run forever.
        if (line.command.includes('statusline.mjs')) return null;
        return line.command;
      }
    } catch {
      // Missing or unreadable: the next one.
    }
  }
  return null;
}

function save(reading) {
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const file = join(stateDir, 'plan.json');
    const temp = `${file}.${process.pid}`;
    writeFileSync(temp, JSON.stringify({ ...reading, at: Date.now() }));
    renameSync(temp, file);
  } catch {
    // The status line must not fail over it.
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const text = await readInput();
  let input = null;
  try {
    input = JSON.parse(text);
  } catch {
    // Not JSON: still run theirs.
  }
  const reading = readingOf(input);
  if (reading) save(reading);
  const cwd =
    input?.workspace?.project_dir || input?.workspace?.current_dir || input?.cwd || process.cwd();
  const command = ownCommand(cwd);
  if (!command) process.exit(0);
  const child = spawn('/bin/sh', ['-c', command], { cwd, stdio: ['pipe', 'inherit', 'inherit'] });
  const timer = setTimeout(() => child.kill(), 10_000);
  child.on('error', () => process.exit(0));
  child.on('exit', (code) => {
    clearTimeout(timer);
    process.exit(code ?? 0);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(text);
}
