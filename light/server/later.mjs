// "Do it later" (ADR-142). A note or pins sent as Later wait in a queue kept per project folder,
// on disk, so they outlive the session. The channel server runs the next one when the session
// has sat idle a while, and on the last day before the plan's weekly reset it keeps going, one
// after another, until the week is used down to a floor the person sets.
//
// An item that runs while nobody watches may only edit files inside the project folder, and the
// project's files are checkpointed in git before and after it (commits on a private ref, never
// on the person's branch). Anything else (a file outside the folder, an install, the network, a
// command we can't vouch for) waits for a click: `guard()` is what bin/hook.mjs asks before each
// tool call while an item runs.
//
// No dependencies, like the rest of light/.

import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { projectKey } from './review.mjs';

export const MAX_WAITING = 30;
/** How long the session must sit idle before a Later item starts on its own. */
export const IDLE_MINUTES = 10;
/** On ordinary days the queue stops when this much of the week is used. */
export const DAY_CAP = 80;
/** On the last day it runs until only this much of the week is left. */
export const FLOOR = 5;
/** A plan reading older than this isn't trusted to decide anything. */
const STALE_MS = 6 * 3600_000;
const LAST_DAY_MS = 24 * 3600_000;
const KEEP_DONE = 20;

export const laterDir = (stateDir, cwd) => join(stateDir, 'later', projectKey(cwd));

const clip = (value, max) => {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

// --- The queue on disk ------------------------------------------------------------------------

export function load(stateDir, cwd) {
  try {
    const list = JSON.parse(readFileSync(join(laterDir(stateDir, cwd), 'queue.json'), 'utf8'));
    return Array.isArray(list.items) ? list.items : [];
  } catch {
    return [];
  }
}

function save(stateDir, cwd, items) {
  const dir = laterDir(stateDir, cwd);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Written beside and renamed, so a second session on the same folder never reads half a file.
  const temp = join(dir, `queue.json.${process.pid}-${randomBytes(3).toString('hex')}`);
  writeFileSync(temp, `${JSON.stringify({ items }, null, 1)}\n`);
  renameSync(temp, join(dir, 'queue.json'));
}

/** Change the queue under a fresh read, so two sessions on one folder see each other's edits. */
export function update(stateDir, cwd, change) {
  const dir = laterDir(stateDir, cwd);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // One writer at a time across sessions: a lock folder, made or not in one step. Two sessions
  // must never both claim the same item. A lock left by a killed process goes after 10 seconds.
  const lock = join(dir, 'lock');
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Gone already.
      }
      if (Date.now() > deadline) throw new Error('the Later queue is locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const items = load(stateDir, cwd);
    const result = change(items);
    save(stateDir, cwd, items);
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function saveShot(dir, name, dataUrl) {
  const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  if (!match) return null;
  const file = `${name}.${match[1] === 'png' ? 'png' : 'jpg'}`;
  writeFileSync(join(dir, file), Buffer.from(match[2], 'base64'));
  return file;
}

/**
 * Put feedback in the queue: its words and pins as the panel sent them, its pictures as files
 * beside the queue. Resolves to the new item, or an error the panel can show.
 */
export function add(stateDir, cwd, feedback) {
  const items = Array.isArray(feedback.items) ? feedback.items : [];
  if (!clip(feedback.note, 10) && items.length === 0) return { error: 'nothing to send' };
  const waiting = load(stateDir, cwd).filter((item) => item.state === 'waiting').length;
  if (waiting >= MAX_WAITING) return { error: `at most ${MAX_WAITING} waiting at once` };
  const id = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const dir = join(laterDir(stateDir, cwd), id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The pictures leave the feedback; it keeps their file names.
  const shots = items.length
    ? items.map((item, index) => saveShot(dir, `pin-${index}`, item.shot))
    : [saveShot(dir, 'shot', feedback.shot)];
  const stored = {
    ...feedback,
    items: items.map(({ shot, ...rest }) => rest),
    shot: undefined,
    before: undefined,
    phone: undefined,
  };
  const item = {
    id,
    at: Date.now(),
    state: 'waiting',
    note: clip(feedback.note, 300),
    pins: items.map((pin) => clip(pin.note, 160)),
    url: clip(feedback.url, 500),
    feedback: stored,
    files: {
      shots,
      before: saveShot(dir, 'before', feedback.before),
      phone: saveShot(dir, 'phone', feedback.phone),
    },
  };
  update(stateDir, cwd, (list) => {
    list.push(item);
  });
  return { item };
}

/** The feedback as the panel sent it, pictures back in as data, to deliver like any other. */
export function revive(stateDir, cwd, item) {
  const dir = join(laterDir(stateDir, cwd), item.id);
  const data = (file) => {
    if (!file) return null;
    try {
      const type = file.endsWith('.png') ? 'png' : 'jpeg';
      return `data:image/${type};base64,${readFileSync(join(dir, file)).toString('base64')}`;
    } catch {
      return null;
    }
  };
  const shots = item.files?.shots ?? [];
  const items = (item.feedback.items ?? []).map((pin, index) => ({
    ...pin,
    shot: data(shots[index]),
  }));
  return {
    ...item.feedback,
    items,
    shot: items.length ? null : data(shots[0]),
    before: data(item.files?.before),
    phone: data(item.files?.phone),
  };
}

/** A picture of an item ("before" or "after"), as a path, or null. */
export function picture(stateDir, cwd, id, which) {
  if (!/^[a-z0-9]+$/.test(id) || (which !== 'before' && which !== 'after')) return null;
  const item = load(stateDir, cwd).find((entry) => entry.id === id);
  const file = item?.files?.[which];
  if (!file) return null;
  const path = join(laterDir(stateDir, cwd), id, file);
  return existsSync(path) ? path : null;
}

/** Keep the "after" picture with the item, so it outlives the session that took it. */
export function keepAfter(stateDir, cwd, id, from) {
  const dir = join(laterDir(stateDir, cwd), id);
  if (!existsSync(dir) || !from || !existsSync(from)) return false;
  const file = `after${from.endsWith('.png') ? '.png' : '.jpg'}`;
  copyFileSync(from, join(dir, file));
  update(stateDir, cwd, (list) => {
    const item = list.find((entry) => entry.id === id);
    if (item) item.files = { ...item.files, after: file };
  });
  return true;
}

export function remove(stateDir, cwd, id) {
  const removed = update(stateDir, cwd, (list) => {
    const index = list.findIndex((item) => item.id === id && item.state !== 'running');
    return index < 0 ? null : list.splice(index, 1)[0];
  });
  if (removed) rmSync(join(laterDir(stateDir, cwd), id), { recursive: true, force: true });
  return Boolean(removed);
}

/**
 * Finished items beyond the last few go, pictures and all, so the folder doesn't grow forever.
 * An item marked running by a session that's gone is "stopped": it may have half-run.
 */
export function tidy(stateDir, cwd, alive = (pid) => isAlive(pid)) {
  const dropped = update(stateDir, cwd, (list) => {
    for (const item of list) {
      if (item.state === 'running' && !alive(item.pid)) {
        item.state = 'stopped';
        item.why = 'The session ended before it finished.';
      }
    }
    const done = list.filter((item) => item.state === 'done' || item.state === 'stopped');
    const extra = done.slice(0, Math.max(0, done.length - KEEP_DONE));
    for (const item of extra) list.splice(list.indexOf(item), 1);
    return extra;
  });
  for (const item of dropped) {
    rmSync(join(laterDir(stateDir, cwd), item.id), { recursive: true, force: true });
  }
  return dropped;
}

function isAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

// --- When the queue runs ----------------------------------------------------------------------

/** The person's settings for the queue: on or off, the idle wait, and the floor. */
export function settings(stateDir) {
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(join(stateDir, 'later.json'), 'utf8'));
  } catch {
    // Defaults.
  }
  const number = (value, fallback, min, max) =>
    Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max
      ? Number(value)
      : fallback;
  const idle = number(process.env.LOOP_LATER_IDLE_MIN ?? saved.idle, IDLE_MINUTES, 0, 24 * 60);
  return {
    auto: saved.auto !== false,
    idle,
    floor: number(saved.floor, FLOOR, 0, 50),
    cap: number(saved.cap, DAY_CAP, 0, 100),
  };
}

export function saveSettings(stateDir, next) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // Onto what was saved, not onto settings(): an override from the environment
  // (LOOP_LATER_IDLE_MIN) is for that run only and must not be written down.
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(join(stateDir, 'later.json'), 'utf8'));
  } catch {
    // Nothing saved yet.
  }
  writeFileSync(join(stateDir, 'later.json'), `${JSON.stringify({ ...saved, ...next })}\n`);
  return settings(stateDir);
}

/**
 * The plan's usage as Claude Code last showed it to its status line (bin/statusline.mjs saves
 * it): the weekly window's percent used and when it resets. Null when there's no fresh reading,
 * which is the case on an API key, where there is no weekly window.
 */
export function planReading(stateDir, now = Date.now()) {
  try {
    const plan = JSON.parse(readFileSync(join(stateDir, 'plan.json'), 'utf8'));
    const week = plan.week;
    if (!week || !Number.isFinite(week.used) || now - Number(plan.at) > STALE_MS) return null;
    return { used: week.used, resetsAt: Number(week.resetsAt) || null, at: Number(plan.at) };
  } catch {
    return null;
  }
}

/**
 * Whether the queue may start an item now, and why not. `lastDay` is true in the 24 hours before
 * the weekly reset, when the usage would expire unused: the queue then runs to the floor, and
 * runs items back to back instead of waiting out the idle time between them.
 */
export function policy({ settings: s, plan, idleFor, justRan = false, now = Date.now() }) {
  const lastDay = Boolean(plan?.resetsAt && plan.resetsAt * 1000 - now <= LAST_DAY_MS);
  const limit = lastDay ? 100 - s.floor : s.cap;
  const base = { lastDay, limit, used: plan?.used ?? null };
  if (!s.auto) return { ...base, run: false, why: 'off' };
  if (plan && plan.used >= limit) return { ...base, run: false, why: 'usage' };
  const wait = lastDay && justRan ? 0 : s.idle * 60_000;
  if (idleFor < wait) return { ...base, run: false, why: 'busy', startsIn: wait - idleFor };
  return { ...base, run: true };
}

/** The words that go into the session with an item that runs on its own. */
export function unattendedNote(cwd) {
  return [
    'This was sent as Later, and it is running now while the person is away from the screen.',
    `Only edit files inside ${cwd}. Do not install anything, do not use the network, and do not`,
    'touch files outside that folder: if the work needs any of that, stop and say what you need',
    'with the loop `reply` tool, and they will answer when they are back. In the Loop has saved',
    'the files as they were before this, and Undo in the side panel puts them back.',
  ].join(' ');
}

// --- What an unattended item may do without a click ------------------------------------------

// Tools that only read or plan. Reading is checked for where, below.
const READS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const QUIET = new Set([
  'TodoWrite',
  'TodoRead',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'Task',
  'Agent',
  'ToolSearch',
  'mcp__loop__reply',
]);
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// Shell words that read or stay inside the folder. Anything else waits for a click.
const SAFE_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'pwd',
  'echo',
  'true',
  'diff',
  'sort',
  'uniq',
  'tree',
  'file',
  'stat',
]);
const SAFE_GIT = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'ls-files',
  'rev-parse',
  'grep',
  'add',
]);
// Not on the list, though they stay in the folder: `npm test`, `npm run …` and `git commit`
// run code the item may itself have written (a test, a script, a hook), and that code could do
// anything. They wait for a click like the rest.
/** Whether `path` (absolute, or relative to `cwd`) is inside the folder, after symlinks. */
export function inside(path, cwd) {
  if (!path) return false;
  const root = real(cwd);
  const full = real(isAbsolute(path) ? path : resolve(cwd, path));
  const rel = relative(root, full);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

// The real path, or for a file not written yet, its nearest real parent plus the rest.
function real(path) {
  let head = resolve(path);
  const rest = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      rest.unshift(head.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      head = parent;
    }
  }
}

const expandHome = (path) => String(path).replace(/^~(?=$|\/)/, homedir());

// Git options that point it at other config, another folder or an output file.
const RISKY_GIT_OPTION =
  /^(-c|-C|--config-env|--git-dir|--work-tree|--exec-path|--output|--ext-diff|--textconv)/;

/** One shell command line, judged a word at a time. Null when it's fine, else why it waits. */
export function shellVerdict(command, cwd) {
  const text = String(command ?? '');
  // Expansions, substitutions, escapes and background jobs make the words unknowable here.
  if (/[`$\\]|<\(|>\(/.test(text)) return 'it expands or substitutes words';
  if (/(^|[^&>])&(?![&>])/.test(text)) return 'it runs a command in the background';
  // Every redirect: >, >>, 1>, 2>>, &>, >|. Its target must be inside the folder.
  for (const match of text.matchAll(/(?:\d*|&)>>?\|?\s*(&?[^\s;&|<>]*)/g)) {
    const target = match[1].replace(/^['"]|['"]$/g, '');
    if (target === '/dev/null' || /^&\d$/.test(target)) continue;
    if (!target) return 'it redirects output somewhere it can’t read';
    if (!inside(expandHome(target), cwd)) return `it writes to ${target}`;
  }
  const segments = text
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.replace(/(?:\d*|&)>>?\|?\s*&?[^\s;&|<>]*/g, ' ').trim())
    .filter(Boolean);
  for (const segment of segments) {
    const words = segment.split(/\s+/).map((word) => word.replace(/^['"]+|['"]+$/g, ''));
    // VAR=value in front changes how the command runs (PATH, GIT_*): it waits.
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) return 'it sets the environment for a command';
    const [word, ...args] = words;
    // Every path a word names, on its own or after a flag (--out=/x, -o/x), stays in the folder,
    // symlinks followed.
    for (const arg of args) {
      let path = arg;
      if (arg.startsWith('-')) {
        const eq = arg.indexOf('=');
        if (eq > 0) path = arg.slice(eq + 1);
        else if (!arg.startsWith('--') && arg.length > 2) path = arg.slice(2);
        else continue;
        if (!/[/~]/.test(path)) continue;
      }
      if (path && !inside(expandHome(path), cwd)) return `it reaches ${path}, outside the folder`;
    }
    if (SAFE_COMMANDS.has(word)) continue;
    if (
      word === 'sed' &&
      !args.some((arg) => /^-[a-zA-Z]*i|^--in-place|^-[a-zA-Z]*[wW]/.test(arg)) &&
      !args.some((arg) => /(^|;)\s*[wWe]\b|\/[wWe]\s/.test(arg))
    )
      continue;
    if (
      word === 'find' &&
      !args.some((arg) => /^-(exec|execdir|ok|okdir|delete|fprint|fls|fprintf)/.test(arg))
    )
      continue;
    if (word === 'git') {
      if (args.some((arg) => RISKY_GIT_OPTION.test(arg))) return 'it changes how git runs';
      if (SAFE_GIT.has(args.find((arg) => !arg.startsWith('-')) ?? '')) continue;
    }
    return `\`${clip(word, 40)}\` isn't on the list that runs unattended`;
  }
  return null;
}

// Files that decide what runs later (scripts, hooks, settings): editing one waits for a click.
const RUNS_CODE =
  /^(package\.json|\.npmrc|\.yarnrc(\.yml)?|\.husky\/.*|\.githooks\/.*|\.gitattributes|\.envrc|Makefile|\.claude\/.*|\.mcp\.json|\.vscode\/tasks\.json|\.github\/workflows\/.*)$/;

/**
 * What a tool call needs while a Later item runs on its own: null to let it go as usual, or the
 * reason it waits for a click. `shots` is where the session keeps pictures Claude may read.
 */
export function guard(tool, input = {}, cwd, { shots = [], ignored = () => false } = {}) {
  const name = String(tool ?? '');
  if (QUIET.has(name)) return null;
  if (READS.has(name)) {
    const path = input.file_path ?? input.notebook_path ?? input.path;
    if (!path) return null;
    const full = isAbsolute(path) ? path : resolve(cwd, path);
    if (inside(full, cwd) || shots.some((dir) => dir && inside(full, dir))) return null;
    return `it reads ${path}, outside the project folder`;
  }
  if (EDITS.has(name)) {
    const path = input.file_path ?? input.notebook_path;
    if (!path) return 'it edits a file without a path';
    if (!inside(path, cwd)) return `it edits ${path}, outside the project folder`;
    const full = isAbsolute(path) ? path : resolve(cwd, path);
    const rel = relative(real(cwd), real(full)).split(sep).join('/');
    if (rel === '.git' || rel.startsWith('.git/')) return 'it edits git’s own files';
    if (RUNS_CODE.test(rel)) return `it edits ${rel}, which decides what runs`;
    // Git doesn't keep files it ignores, so the checkpoint can't give them back.
    if (ignored(full)) return `it edits ${rel}, which git ignores, so Undo couldn't put it back`;
    return null;
  }
  if (name === 'Bash') return shellVerdict(input.command, cwd);
  if (name === 'WebFetch' || name === 'WebSearch') return 'it uses the network';
  return `${clip(name, 60)} isn't on the list that runs unattended`;
}
