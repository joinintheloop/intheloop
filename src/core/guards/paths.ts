import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MANAGED_FILES } from '../project/store.js';

/**
 * Path containment for the builder's file tools. Pure apart from reading the filesystem to
 * resolve symlinks, so it's table-tested (test/guards.test.ts).
 *
 * The builder may **write** only inside `site/`, and **read** anywhere in the project except
 * secrets and git internals. Everything else (managed files, `.claude/`, `CLAUDE.md`, `runs/`)
 * is changed by the app, never by the agent (ADR-003).
 */

export type Access = 'read' | 'write';
export type PathVerdict = { ok: true; canonical: string } | { ok: false; reason: string };

const WRITE_ROOT = 'site';
const NEVER_READ = [/^\.git(\/|$)/, /(^|\/)\.env(\.|$)/, /^\.inloop(\/|$)/];

/**
 * Resolves symlinks in the nearest existing ancestor, then re-appends the missing tail. A file
 * that doesn't exist yet has no realpath of its own, but its parent does, and a symlinked parent
 * pointing outside the project must still be caught.
 */
export function canonicalize(p: string): string {
  let existing = p;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    tail.unshift(basename(existing));
    existing = parent;
  }
  const real = existsSync(existing) ? realpathSync(existing) : existing;
  return tail.length ? join(real, ...tail) : real;
}

export function checkPath(projectRoot: string, requested: string, access: Access): PathVerdict {
  if (!requested || typeof requested !== 'string') return { ok: false, reason: 'no path given' };
  if (requested.includes('\0')) return { ok: false, reason: 'path contains a null byte' };
  const root = canonicalize(resolve(projectRoot));
  const abs = isAbsolute(requested) ? requested : resolve(root, requested);
  const canonical = canonicalize(resolve(abs));

  // Separator-aware: /proj-evil must not pass as inside /proj.
  if (canonical !== root && !canonical.startsWith(root + sep)) {
    return { ok: false, reason: `${requested} is outside the project folder` };
  }
  const rel = relative(root, canonical).split(sep).join('/');

  if (NEVER_READ.some((re) => re.test(rel))) {
    return { ok: false, reason: `${rel} is off limits (secrets, git internals or app state)` };
  }
  if (access === 'write' && rel !== WRITE_ROOT && !rel.startsWith(`${WRITE_ROOT}/`)) {
    const managed = (MANAGED_FILES as readonly string[]).includes(rel);
    return {
      ok: false,
      reason: managed
        ? `${rel} is managed by the app; use your tools (mark_task, queue_question) instead`
        : `writes are only allowed inside ${WRITE_ROOT}/ (tried ${rel || '.'})`,
    };
  }
  return { ok: true, canonical };
}

/** Glob patterns are joined onto a base directory, so absolute or `..` patterns escape it. */
export function checkGlobPattern(pattern: string | undefined): PathVerdict | undefined {
  if (pattern === undefined) return undefined;
  if (isAbsolute(pattern) || pattern.startsWith('~') || pattern.split(/[\\/]/).includes('..')) {
    return { ok: false, reason: `glob pattern "${pattern}" reaches outside the project` };
  }
  return undefined;
}

/**
 * Read-only roots outside the project (ADR-056): the parent loop's and the account's moodboard
 * pictures. A read inside one is allowed; nothing there is ever writable.
 */
export function checkReadRoot(roots: string[], requested: string): PathVerdict | undefined {
  if (!requested || typeof requested !== 'string' || requested.includes('\0')) return undefined;
  if (!isAbsolute(requested)) return undefined;
  const canonical = canonicalize(resolve(requested));
  for (const r of roots) {
    const root = canonicalize(resolve(r));
    if (canonical.startsWith(root + sep)) return { ok: true, canonical };
  }
  return undefined;
}
