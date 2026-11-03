import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { inloopHome } from '../config.js';
import { redactSecrets } from './redact.js';

/**
 * Finding past work with Claude on this Mac (ADR-064), read only.
 *
 * Two steps, so nothing is read beyond names before the person picks:
 * - `findFolders` lists the folders Claude Code has worked in. It reads directory names and file
 *   times under `~/.claude/projects/`, and only the folder and time fields of
 *   `~/.claude/history.jsonl` (or, for a folder history doesn't name, the `cwd` field from the
 *   first 64 KB of its newest session). Nothing else from either is kept.
 * - `readFolder`, for a folder the person ticked, reads a capped amount: the folder's own
 *   CLAUDE.md (or README.md), Claude Code's memory notes for it, and the titles and last request
 *   of its five newest sessions, from 64 KB at each end of the file. Never whole transcripts,
 *   never another file in the folder, never through a symlink, and every secret redacted.
 *
 * Nothing here writes anywhere.
 */

export interface PastWorkPaths {
  /** Claude Code's own folder: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
  claudeDir: string;
  /** The person's home folder (never offered as a project). */
  home: string;
  /** In the Loop's home: its own loops are never past work. */
  inloopHome: string;
}

export function defaultPaths(): PastWorkPaths {
  return {
    claudeDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    home: homedir(),
    inloopHome: inloopHome(),
  };
}

/** What is read, at most. Each cap is characters of text after the file is decoded. */
export const READ_CAPS = {
  /** Folders read in one go. */
  folders: 12,
  /** The folder's CLAUDE.md. */
  claudeMd: 6000,
  /** Its README.md, only when there is no CLAUDE.md. */
  readme: 3000,
  /** Claude Code's memory notes: files, each, and all together. */
  memoryFiles: 8,
  memoryEach: 2000,
  memoryTotal: 8000,
  /** Sessions looked at, and the bytes read from each end of one. */
  sessions: 5,
  sessionEdge: 64 * 1024,
  title: 120,
  prompt: 240,
  /** Files bigger than this aren't opened at all (a CLAUDE.md is a few KB). */
  fileBytes: 512 * 1024,
  /** The end of history.jsonl read for the folder list. */
  history: 4 * 1024 * 1024,
} as const;

export interface FoundFolder {
  /** Claude Code's name for the folder's project (its first one, when worktrees share it). */
  id: string;
  path: string;
  name: string;
  /** Milliseconds since the epoch. */
  lastUsed: number;
  sessions: number;
  /** Claude Code memory files for it. */
  notes: number;
  /** Every `~/.claude/projects/<slug>` that belongs to it (worktrees fold into their repo). */
  slugs: string[];
}

/** Claude Code names a project's folder after its path, every other character a dash. */
export const slugOf = (path: string): string => path.replace(/[^a-zA-Z0-9]/g, '-');

const projectsDir = (p: PastWorkPaths) => join(p.claudeDir, 'projects');

/** Whether there's anything to look at, from the folder names alone (to show the step at all). */
export function hasPastWork(p: PastWorkPaths = defaultPaths()): boolean {
  try {
    return readdirSync(projectsDir(p), { withFileTypes: true }).some((d) => d.isDirectory());
  } catch {
    return false;
  }
}

/** A path inside `root` (or `root` itself), compared as whole folder names. */
export const within = (path: string, root: string): boolean =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Folders that are never a project: home itself, system and temp places, our own loops. */
function excluded(path: string, p: PastWorkPaths): boolean {
  if (!isAbsolute(path) || path === sep) return true;
  if (path === p.home || within(p.home, path)) return true;
  const never = [p.inloopHome, p.claudeDir, join(p.home, 'Library'), join(p.home, '.Trash')];
  // Temp and system places, unless the home itself is in one (a test's made-up home).
  const system = [
    tmpdir(),
    '/tmp',
    '/private/tmp',
    '/var/folders',
    '/private/var/folders',
    '/System',
    '/Library',
    '/Applications',
  ].filter((root) => !within(p.home, root));
  return [...never, ...system].some((root) => within(path, root));
}

/** A worktree of a repo is the repo's work: `/x/repo/.claude/worktrees/a` → `/x/repo`. */
export function foldWorktree(path: string): string {
  for (const marker of [`${sep}.claude${sep}worktrees${sep}`, `${sep}.worktrees${sep}`]) {
    const i = path.indexOf(marker);
    if (i > 0) return path.slice(0, i);
  }
  return path;
}

/** Up to `max` bytes from `at` in a file (negative: from the end), as text. */
function readBytes(file: string, max: number, at = 0): string {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size;
    const start = at < 0 ? Math.max(0, size + at) : at;
    const len = Math.min(max, Math.max(0, size - start));
    const buf = Buffer.alloc(len);
    const n = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Whole JSON lines in a chunk; a chunk cut mid-line loses that line, never misreads it. */
function jsonLines(chunk: string, cutStart: boolean): Record<string, unknown>[] {
  const lines = chunk.split('\n');
  if (cutStart) lines.shift();
  const out: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (o && typeof o === 'object' && !Array.isArray(o)) out.push(o as Record<string, unknown>);
    } catch {
      // a line cut at the chunk's end
    }
  }
  return out;
}

/** The folder and time of every prompt in history.jsonl, by Claude Code's project name. */
function historyFolders(p: PastWorkPaths): Map<string, { path: string; last: number }> {
  const out = new Map<string, { path: string; last: number }>();
  const file = join(p.claudeDir, 'history.jsonl');
  let text: string;
  try {
    const size = statSync(file).size;
    text = readBytes(file, READ_CAPS.history, size > READ_CAPS.history ? -READ_CAPS.history : 0);
    for (const o of jsonLines(text, size > READ_CAPS.history)) {
      const path = o.project;
      const ts = o.timestamp;
      if (typeof path !== 'string' || !isAbsolute(path)) continue;
      const last = typeof ts === 'number' ? ts : 0;
      const slug = slugOf(path);
      const seen = out.get(slug);
      if (!seen || seen.last < last) out.set(slug, { path, last });
    }
  } catch {
    // no history: the sessions' own cwd fields name the folders
  }
  return out;
}

interface SessionFile {
  file: string;
  mtime: number;
  size: number;
}

/** A project folder's session files, newest first. Files only, never links. */
function sessionFiles(dir: string): SessionFile[] {
  const out: SessionFile[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
    try {
      const s = lstatSync(join(dir, e.name));
      out.push({ file: join(dir, e.name), mtime: s.mtimeMs, size: s.size });
    } catch {
      // gone since the listing
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Claude Code's memory notes for a project: Markdown files, MEMORY.md first, then newest. */
function memoryFiles(dir: string): string[] {
  const mem = join(dir, 'memory');
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(mem, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map((e) => {
      const file = join(mem, e.name);
      let t = 0;
      try {
        t = lstatSync(file).mtimeMs;
      } catch {
        // listed, then gone
      }
      return { file, t, top: e.name === 'MEMORY.md' };
    })
    .sort((a, b) => Number(b.top) - Number(a.top) || b.t - a.t)
    .map((x) => x.file);
}

/** The `cwd` a session ran in, from the first 64 KB of it. */
function cwdOf(file: string): string | undefined {
  try {
    const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(readBytes(file, READ_CAPS.sessionEdge));
    return m ? (JSON.parse(`"${m[1]}"`) as string) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The folders Claude Code has worked in on this Mac, most recently used first, up to `limit`.
 * Reads names, times and folder paths only (see the module's comment).
 */
export function findFolders(p: PastWorkPaths = defaultPaths(), limit = 40): FoundFolder[] {
  let dirs: import('node:fs').Dirent[];
  try {
    dirs = readdirSync(projectsDir(p), { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  const history = historyFolders(p);
  const byPath = new Map<string, FoundFolder>();
  for (const d of dirs) {
    const dir = join(projectsDir(p), d.name);
    const sessions = sessionFiles(dir);
    const notes = memoryFiles(dir).length;
    if (!sessions.length && !notes) continue;
    const known = history.get(d.name);
    const raw = known?.path ?? (sessions[0] && cwdOf(sessions[0].file));
    if (!raw) continue;
    const path = foldWorktree(raw);
    if (excluded(path, p)) continue;
    const lastUsed = Math.max(known?.last ?? 0, sessions[0]?.mtime ?? 0);
    const had = byPath.get(path);
    if (had) {
      had.sessions += sessions.length;
      had.notes += notes;
      had.lastUsed = Math.max(had.lastUsed, lastUsed);
      had.slugs.push(d.name);
      // The repo's own project name, when it has one, names the folder.
      if (d.name === slugOf(path)) had.id = d.name;
    } else {
      byPath.set(path, {
        id: d.name,
        path,
        name: basename(path),
        lastUsed,
        sessions: sessions.length,
        notes,
        slugs: [d.name],
      });
    }
  }
  return [...byPath.values()].sort((a, b) => b.lastUsed - a.lastUsed).slice(0, limit);
}

// ── Reading one folder the person picked ────────────────────────────────────────────────────

/** One file read (or not), for the log the person can see. */
export interface ReadEntry {
  path: string;
  what: string;
  /** The folder it was about, by name. */
  folder?: string;
  /** Characters kept after the caps. */
  chars: number;
  /** Secrets hidden in it. */
  hidden: number;
  /** Why it wasn't read, when it wasn't. */
  skipped?: string;
}

export interface SessionNote {
  when: number;
  title?: string;
  /** The first thing asked, when there's no title. */
  first?: string;
  /** The last thing asked. */
  last?: string;
}

export interface FolderRead {
  folder: FoundFolder;
  claudeMd?: string;
  readme?: string;
  memory: { name: string; text: string }[];
  sessions: SessionNote[];
  entries: ReadEntry[];
  hidden: number;
}

/** A folder files may be read from, and the place below which none of its path may be a link. */
export interface ReadRoot {
  dir: string;
  base: string;
}

/**
 * No part of `dir` below `base` is a symbolic link. A picked folder (or Claude Code's project
 * folder for it) swapped for a link after the list was made would otherwise point the read
 * somewhere the person never approved (Codex review).
 */
export function linkFree({ dir, base }: ReadRoot): boolean {
  if (!within(dir, base)) return false;
  let at = base;
  for (const part of dir.slice(base.length).split(sep).filter(Boolean)) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** A picked folder as a read root: links checked from the home folder down (or from `/`). */
export const folderRoot = (dir: string, home: string): ReadRoot => ({
  dir,
  base: within(dir, home) && dir !== home ? home : sep,
});

/**
 * Reads `file` as text, at most `max` characters, only when it really is a file inside one of
 * `roots` (no link in the root's path below its base, and the file itself not a link: a CLAUDE.md
 * that links elsewhere isn't read), and not huge. Secrets are hidden in what was read before it's
 * cut to `max`, so a cut can't leave half a secret the redactor no longer recognises. Returns the
 * redacted text or why it wasn't read.
 */
export function readCapped(
  file: string,
  max: number,
  roots: ReadRoot[],
): { text: string; hidden: number; chars: number } | { skipped: string } {
  let st: import('node:fs').Stats;
  try {
    st = lstatSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return { skipped: 'macOS didn’t allow it' };
    return { skipped: 'not there' };
  }
  if (st.isSymbolicLink()) return { skipped: 'a link to somewhere else' };
  if (!st.isFile()) return { skipped: 'not a file' };
  if (st.size > READ_CAPS.fileBytes) return { skipped: 'too big' };
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    return { skipped: 'not there' };
  }
  const inside = roots.some((r) => {
    if (!within(file, r.dir) || file === r.dir || !linkFree(r)) return false;
    try {
      return within(real, realpathSync(r.dir));
    } catch {
      return false;
    }
  });
  if (!inside) return { skipped: 'outside the folders you picked' };
  let raw: string;
  try {
    // A little more than the cap, ending on a whole line, redacted, then cut to the cap.
    const bytes = max * 4 + 2048;
    raw = readBytes(real, bytes);
    if (st.size > bytes) raw = raw.slice(0, Math.max(0, raw.lastIndexOf('\n')));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      skipped: code === 'EPERM' || code === 'EACCES' ? 'macOS didn’t allow it' : 'unreadable',
    };
  }
  const r = redactSecrets(raw);
  const text = r.text.slice(0, max);
  return { text, hidden: r.hidden, chars: text.length };
}

/** Text of a user message: a plain string, or the text blocks of an array. Never tool results. */
function promptText(o: Record<string, unknown>): string | undefined {
  if (o.type !== 'user' || o.isMeta === true || o.isSidechain === true) return undefined;
  const msg = o.message as { content?: unknown } | undefined;
  const c = msg?.content;
  let t: string | undefined;
  if (typeof c === 'string') t = c;
  else if (Array.isArray(c)) {
    const texts = c
      .filter((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text')
      .map((b) => String((b as { text?: unknown }).text ?? ''));
    if (texts.length && texts.length === c.length) t = texts.join(' ');
  }
  t = t?.trim();
  // Commands, caveats and hook output are wrapped in tags; they aren't what the person asked.
  if (!t || t.startsWith('<') || t.startsWith('[Request interrupted')) return undefined;
  return t;
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The most of one field kept before redaction (a pasted page can be long). */
const RAW_FIELD = 20_000;

/** A session's title and requests, from 64 KB at each end of its file. */
export function readSession(f: SessionFile): SessionNote {
  const note: SessionNote = { when: f.mtime };
  const edge = READ_CAPS.sessionEdge;
  // A small session is read whole (128 KB at most); a bigger one, 64 KB from each end.
  const whole = f.size <= 2 * edge;
  const head = jsonLines(readBytes(f.file, whole ? 2 * edge : edge), false);
  const tail = whole ? [] : jsonLines(readBytes(f.file, edge, -edge), true);
  const all = [...head, ...tail];
  let custom: string | undefined;
  let ai: string | undefined;
  let summary: string | undefined;
  let last: string | undefined;
  let lastAsked: string | undefined;
  for (const o of all) {
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') custom = o.customTitle;
    if (o.type === 'ai-title' && typeof o.aiTitle === 'string') ai = o.aiTitle;
    if (o.type === 'summary' && typeof o.summary === 'string') summary = o.summary;
    if (o.type === 'last-prompt' && typeof o.lastPrompt === 'string') last = o.lastPrompt;
    const asked = promptText(o);
    if (asked) lastAsked = asked;
  }
  // Whole fields here; readFolder hides secrets in them before cutting them short.
  const first = head.map(promptText).find(Boolean);
  const title = custom ?? ai ?? summary;
  const keep = (t: string) => t.slice(0, RAW_FIELD);
  if (title) note.title = keep(title);
  else if (first) note.first = keep(first);
  const latest = last ?? lastAsked;
  if (latest && latest !== first) note.last = keep(latest);
  return note;
}

/** Reads one folder the person picked, within the caps, secrets hidden (see the module). */
export function readFolder(folder: FoundFolder, p: PastWorkPaths = defaultPaths()): FolderRead {
  const read: FolderRead = { folder, memory: [], sessions: [], entries: [], hidden: 0 };
  const log = (path: string, what: string, r: ReturnType<typeof readCapped>) => {
    const f = folder.name;
    if ('skipped' in r)
      read.entries.push({ path, what, folder: f, chars: 0, hidden: 0, skipped: r.skipped });
    else {
      read.entries.push({ path, what, folder: f, chars: r.chars, hidden: r.hidden });
      read.hidden += r.hidden;
    }
    return 'text' in r ? r.text : undefined;
  };

  // The folder's own notes: only these two names, at its top level.
  const claudeMd = join(folder.path, 'CLAUDE.md');
  const c = readCapped(claudeMd, READ_CAPS.claudeMd, [folderRoot(folder.path, p.home)]);
  if (!('skipped' in c && c.skipped === 'not there'))
    read.claudeMd = log(claudeMd, 'Project notes (CLAUDE.md)', c);
  if (!read.claudeMd) {
    const readme = join(folder.path, 'README.md');
    const r = readCapped(readme, READ_CAPS.readme, [folderRoot(folder.path, p.home)]);
    if (!('skipped' in r && r.skipped === 'not there'))
      read.readme = log(readme, 'Project readme', r);
  }

  // Claude Code's memory notes for it, and its newest sessions, across its project folders.
  const roots = folder.slugs.map((s) => join(projectsDir(p), s));
  const readRoots = roots.map((dir) => ({ dir, base: p.claudeDir }));
  let memChars = 0;
  for (const file of roots.flatMap(memoryFiles).slice(0, READ_CAPS.memoryFiles)) {
    const room = Math.min(READ_CAPS.memoryEach, READ_CAPS.memoryTotal - memChars);
    if (room <= 0) break;
    const text = log(file, 'Claude Code’s notes', readCapped(file, room, readRoots));
    if (text) {
      memChars += text.length;
      read.memory.push({ name: basename(file), text });
    }
  }
  const sessions = roots
    .flatMap(sessionFiles)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, READ_CAPS.sessions);
  for (const s of sessions) {
    // The same containment as every other read: inside this folder's own project folders.
    const real = (() => {
      try {
        return lstatSync(s.file).isSymbolicLink() ? undefined : realpathSync(s.file);
      } catch {
        return undefined;
      }
    })();
    if (
      !real ||
      !readRoots.some(
        (r) => within(s.file, r.dir) && linkFree(r) && within(real, realpathOr(r.dir)),
      )
    )
      continue;
    try {
      const note = readSession(s);
      let hidden = 0;
      for (const k of ['title', 'first', 'last'] as const) {
        const v = note[k];
        if (!v) continue;
        // Hidden first, then cut: cutting first can leave a password its pattern no longer finds.
        const r = redactSecrets(v);
        note[k] = oneLine(r.text, k === 'title' ? READ_CAPS.title : READ_CAPS.prompt);
        hidden += r.hidden;
      }
      read.sessions.push(note);
      read.hidden += hidden;
      read.entries.push({
        path: s.file,
        what: 'A session’s title and last request',
        folder: folder.name,
        chars: (note.title ?? note.first ?? '').length + (note.last ?? '').length,
        hidden,
      });
    } catch {
      read.entries.push({
        path: s.file,
        what: 'A session’s title and last request',
        folder: folder.name,
        chars: 0,
        hidden: 0,
        skipped: 'unreadable',
      });
    }
  }
  return read;
}

function realpathOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** A path as the person would say it: `~/Documents/crumb`. */
export function tilde(path: string, home = homedir()): string {
  return within(path, home) ? `~${path.slice(home.length)}` : path;
}

/** Everything read from one folder as one block for the model, angle brackets swapped. */
export function folderText(r: FolderRead, home = homedir()): string {
  const f = r.folder;
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const parts = [
    `Folder: ${f.name} (${tilde(f.path, home)})`,
    `Last used with Claude Code: ${date(f.lastUsed)}; ${f.sessions} session${f.sessions === 1 ? '' : 's'}`,
  ];
  if (r.claudeMd) parts.push(`\n## Its CLAUDE.md\n${r.claudeMd}`);
  else if (r.readme) parts.push(`\n## Its README\n${r.readme}`);
  if (r.memory.length)
    parts.push(
      `\n## Claude Code's memory notes for it\n${r.memory.map((m) => `### ${m.name}\n${m.text}`).join('\n')}`,
    );
  if (r.sessions.length)
    parts.push(
      `\n## Its newest sessions, newest first\n${r.sessions
        .map((s) => {
          const what = s.title ?? s.first ?? '(untitled)';
          return `- ${date(s.when)}: "${what}"${s.last ? `; last asked: "${s.last}"` : ''}`;
        })
        .join('\n')}`,
    );
  return parts.join('\n').replace(/</g, '‹').replace(/>/g, '›');
}

/** The notes worth pinning to a new loop's moodboard: its CLAUDE.md and memory, capped. */
export function notesExcerpt(r: FolderRead, max = 4000): string {
  const parts = [
    ...(r.claudeMd ? [r.claudeMd] : r.readme ? [r.readme] : []),
    ...r.memory.map((m) => m.text),
  ];
  return parts.join('\n\n').slice(0, max).trim();
}

/** Exists, for the caller's "is there a CLAUDE.md" check, without reading it. */
export const isFile = (path: string): boolean => {
  try {
    return existsSync(path) && lstatSync(path).isFile();
  } catch {
    return false;
  }
};
