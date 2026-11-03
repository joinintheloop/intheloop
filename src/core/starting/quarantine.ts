import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';
import type { TarEntry } from './tar.js';

/**
 * The quarantine (ADR-065): a downloaded starting point's files, checked one by one and written
 * to a folder of their own before anyone decides to use them. What can run, or steer Claude's
 * tools, never gets this far: links, devices, programs, dotfiles, `.claude/`, `.mcp.json`,
 * `.github/` and git hooks are dropped here with a plain reason; `CLAUDE.md` and its cousins are
 * set aside as an author's note that's only ever read as untrusted guidance; a `package.json`
 * loses its scripts. Every kept file is written without exec bits.
 *
 * The rules are a pure function of the path and the bytes (`classify`), so tests can throw any
 * malicious archive at them.
 */

export const LIMITS = {
  /** The download itself (gzipped). */
  maxDownloadBytes: 20 * 1024 * 1024,
  /** Everything, unpacked. */
  maxUnpackedBytes: 60 * 1024 * 1024,
  /** Headers of every kind in the archive. */
  maxEntries: 3000,
  /** Files kept. */
  maxKeptFiles: 1500,
  /** What's kept, in all. */
  maxKeptBytes: 40 * 1024 * 1024,
  /** One file. */
  maxFileBytes: 5 * 1024 * 1024,
  /** One text file (bigger ones can't be reviewed). */
  maxTextBytes: 1024 * 1024,
  maxPathLength: 240,
  maxDepth: 16,
} as const;

/** Why something was left out, in words for the review card (grouped by these). */
export const WHY = {
  claude:
    'Claude Code settings, skills, hooks, agents and commands can run programs or change what Claude may do',
  mcp: 'An MCP file connects Claude to outside tools',
  github: 'GitHub workflows and settings only matter on GitHub',
  git: 'Git hooks and settings can run programs',
  dotfile: 'Hidden files configure tools; a starting point doesn’t need them',
  link: 'Links can point outside the folder',
  special: 'Not a plain file',
  program: 'A program or script: In the Loop never keeps or runs these',
  kind: 'Not a kind of file a starting point needs (text, web pages, pictures and fonts only)',
  disguised: 'Its contents don’t match its name',
  tooBig: 'Too big to review',
  packages: 'Installed packages are fetched, never copied',
  overLimit: 'Past the limit on how many files a starting point can have',
} as const;
export type Why = keyof typeof WHY;

export type Verdict =
  | { keep: true; as?: 'note' | 'package'; text: boolean }
  | { keep: false; why: Why };

/** Text a starting point may carry. */
const TEXT_EXT = new Set([
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'json',
  'md',
  'markdown',
  'txt',
  'csv',
  'tsv',
  'svg',
  'xml',
  'webmanifest',
]);
/** Binaries, only pictures and fonts, each checked by its first bytes. */
const BINARY_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'otf',
]);
/** Text files people name without an extension. */
const BARE_TEXT = /^(readme|license|licence|copying|notice|authors|changelog)$/i;
const PROGRAM =
  /\.(sh|bash|zsh|fish|command|tool|ps1|psm1|bat|cmd|exe|com|msi|app|dmg|pkg|deb|rpm|jar|class|py|pyc|rb|pl|php|lua|so|dylib|dll|bin|elf|scpt|applescript|workflow|vbs|wsf|reg|lnk|desktop|appimage|apk|ipa|node|wasm)$/i;
/** Files that tell an agent what to do: kept only as an author's note, read as untrusted. */
const AGENT_NOTE = /^(claude|agents|gemini|copilot-instructions)\.md$/i;

const ext = (p: string) => {
  const b = p.slice(p.lastIndexOf('/') + 1);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
};

/** Does `bytes` start the way a file called `e` must? */
export function magicOk(e: string, b: Uint8Array): boolean {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => at(i, ...[...s].map((c) => c.charCodeAt(0)));
  switch (e) {
    case 'png':
      return at(0, 0x89, 0x50, 0x4e, 0x47);
    case 'jpg':
    case 'jpeg':
      return at(0, 0xff, 0xd8, 0xff);
    case 'gif':
      return ascii(0, 'GIF8');
    case 'webp':
      return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'avif':
      return ascii(4, 'ftyp');
    case 'ico':
      return at(0, 0, 0, 1, 0);
    case 'woff':
      return ascii(0, 'wOFF');
    case 'woff2':
      return ascii(0, 'wOF2');
    case 'ttf':
      return at(0, 0, 1, 0, 0) || ascii(0, 'true');
    case 'otf':
      return ascii(0, 'OTTO');
    default:
      return false;
  }
}

/** Valid UTF-8 with no NULs: text a person (and a model) can read. */
export function isText(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
}

/** The rules, for one file already known to have a safe path. */
export function classify(path: string, bytes: Uint8Array): Verdict {
  const segs = path.split('/');
  const base = segs.at(-1)!;
  const dot = segs.find((s) => s.startsWith('.'));
  if (dot) {
    const d = dot.toLowerCase();
    if (d === '.claude') return { keep: false, why: 'claude' };
    if (d === '.mcp.json') return { keep: false, why: 'mcp' };
    if (d === '.github') return { keep: false, why: 'github' };
    if (['.git', '.githooks', '.husky', '.gitmodules', '.gitattributes', '.gitconfig'].includes(d))
      return { keep: false, why: 'git' };
    return { keep: false, why: 'dotfile' };
  }
  if (segs.includes('node_modules') || segs.includes('bower_components'))
    return { keep: false, why: 'packages' };
  if (PROGRAM.test(base)) return { keep: false, why: 'program' };
  if (AGENT_NOTE.test(base)) {
    if (bytes.length > LIMITS.maxTextBytes) return { keep: false, why: 'tooBig' };
    return isText(bytes)
      ? { keep: true, as: 'note', text: true }
      : { keep: false, why: 'disguised' };
  }
  const e = ext(base);
  if (TEXT_EXT.has(e) || (!e && BARE_TEXT.test(base))) {
    if (bytes.length > LIMITS.maxTextBytes) return { keep: false, why: 'tooBig' };
    if (!isText(bytes)) return { keep: false, why: 'disguised' };
    // A Mach-O or ELF dressed as text can't get here (NULs), but a script with a shebang can.
    if (bytes[0] === 0x23 && bytes[1] === 0x21) return { keep: false, why: 'program' };
    if (base.toLowerCase() === 'package.json') return { keep: true, as: 'package', text: true };
    return { keep: true, text: true };
  }
  if (BINARY_EXT.has(e)) {
    return magicOk(e, bytes) ? { keep: true, text: false } : { keep: false, why: 'disguised' };
  }
  return { keep: false, why: 'kind' };
}

/**
 * A path from the archive, made relative to the repo and checked. Returns undefined for the
 * archive's own top folder. Throws on anything that reaches outside: an absolute path, `..`,
 * a backslash, a NUL or a drive letter means the archive was made to attack, so the whole
 * starting point is refused rather than cleaned.
 */
export function safePath(raw: string, top: string | undefined): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  if (/[\u0000-\u001f\u007f\\]/.test(raw) || /^[a-z]:/i.test(raw) || raw.startsWith('/'))
    throw new UnsafeArchive(
      `a file is named “${printable(raw)}”, which reaches outside its folder`,
    );
  const segs = raw.split('/').filter((s) => s !== '' && s !== '.');
  if (segs.some((s) => s === '..'))
    throw new UnsafeArchive(
      `a file is named “${printable(raw)}”, which reaches outside its folder`,
    );
  if (top !== undefined) {
    if (segs[0] !== top) throw new UnsafeArchive('a file sits outside the repo’s folder');
    segs.shift();
  }
  if (!segs.length) return undefined;
  const p = segs.join('/');
  if (p !== posix.normalize(p)) throw new UnsafeArchive(`a file’s name is odd: “${printable(p)}”`);
  return p;
}

const printable = (s: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: shown, not matched
  s.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 120);

export class UnsafeArchive extends Error {}

export interface Removal {
  path: string;
  why: Why;
}

export interface Quarantined {
  /** Kept files, relative to the repo, with their bytes (also written under `dir`, if given). */
  files: Map<string, Uint8Array>;
  /** Which kept files are text. */
  text: Set<string>;
  /** CLAUDE.md and the like: set aside as the author's notes, never as instructions. */
  notes: Map<string, string>;
  removed: Removal[];
  /** package.json files whose scripts were taken out. */
  scriptsRemoved: string[];
}

/**
 * Runs every entry through the rules. `top` is the archive's own top folder (GitHub wraps a
 * repo in `owner-repo-sha/`); pass undefined for a folder read from disk.
 */
export function quarantine(entries: TarEntry[], top: string | undefined): Quarantined {
  const out: Quarantined = {
    files: new Map(),
    text: new Set(),
    notes: new Map(),
    removed: [],
    scriptsRemoved: [],
  };
  let kept = 0;
  let bytes = 0;
  for (const e of entries) {
    const path = safePath(e.path, top);
    if (path === undefined || e.type === 'dir') continue;
    if (path.length > LIMITS.maxPathLength || path.split('/').length > LIMITS.maxDepth) {
      out.removed.push({ path: path.slice(0, 120), why: 'special' });
      continue;
    }
    if (e.type === 'symlink' || e.type === 'hardlink') {
      out.removed.push({ path, why: 'link' });
      continue;
    }
    if (e.type !== 'file') {
      out.removed.push({ path, why: 'special' });
      continue;
    }
    if (e.tooBig !== undefined) {
      out.removed.push({ path, why: 'tooBig' });
      continue;
    }
    const v = classify(path, e.data);
    if (!v.keep) {
      out.removed.push({ path, why: v.why });
      continue;
    }
    if (v.as === 'note') {
      out.notes.set(path, new TextDecoder().decode(e.data));
      continue;
    }
    if (kept >= LIMITS.maxKeptFiles || bytes + e.data.length > LIMITS.maxKeptBytes) {
      out.removed.push({ path, why: 'overLimit' });
      continue;
    }
    let data = e.data;
    if (v.as === 'package') {
      const cleaned = withoutScripts(data);
      if (cleaned.removed) out.scriptsRemoved.push(path);
      data = cleaned.data;
    }
    out.files.set(path, data);
    if (v.text) out.text.add(path);
    kept++;
    bytes += data.length;
  }
  return out;
}

/**
 * A package.json without `scripts` (and the hooks npm runs on install). In the Loop never runs
 * them, and the builder has no shell, but a copy without them can't surprise anyone who later
 * runs `npm install` in the folder.
 */
export function withoutScripts(data: Uint8Array): { data: Uint8Array; removed: boolean } {
  try {
    const pkg = JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>;
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return { data, removed: false };
    const had = ['scripts', 'bin', 'gypfile', 'workspaces'].filter((k) => k in pkg);
    if (!had.length) return { data, removed: false };
    for (const k of had) delete pkg[k];
    return {
      data: new TextEncoder().encode(`${JSON.stringify(pkg, null, 2)}\n`),
      removed: true,
    };
  } catch {
    // Not JSON: nothing can run it as a manifest; keep it as text.
    return { data, removed: false };
  }
}

/** The archive's own top folder, when every entry sits in the same one (GitHub's tarballs). */
export function topFolder(entries: TarEntry[]): string | undefined {
  let top: string | undefined;
  for (const e of entries) {
    const first = e.path.split('/').find((s) => s !== '' && s !== '.');
    if (first === undefined) continue;
    if (top === undefined) top = first;
    else if (top !== first) return undefined;
  }
  return top;
}

/** Writes the kept files under `dir`, each 0644, never through a link. */
export function writeQuarantine(q: Quarantined, dir: string): void {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const [path, data] of q.files) {
    const target = resolve(root, path);
    if (!target.startsWith(root + sep))
      throw new UnsafeArchive('a file reaches outside its folder');
    mkdirSync(join(target, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(target, data, { mode: 0o644, flag: 'wx' });
  }
}

/**
 * A starting point on disk (a featured one shipped with the app, or a creator checking their
 * own) read as archive entries, so it goes through exactly the same rules as a download. Links
 * are reported as links, never followed.
 */
export function entriesFromFolder(dir: string): TarEntry[] {
  const out: TarEntry[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(join(dir, r));
      if (out.length > LIMITS.maxEntries) throw new UnsafeArchive('too many files');
      if (st.isSymbolicLink())
        out.push({ path: r, type: 'symlink', mode: 0, data: new Uint8Array() });
      else if (st.isDirectory()) walk(r);
      else if (st.isFile()) {
        if (st.size > LIMITS.maxFileBytes)
          out.push({ path: r, type: 'file', mode: 0, data: new Uint8Array(), tooBig: st.size });
        else out.push({ path: r, type: 'file', mode: st.mode, data: readFileSync(join(dir, r)) });
      } else out.push({ path: r, type: 'other', mode: 0, data: new Uint8Array() });
    }
  };
  walk('');
  return out;
}
