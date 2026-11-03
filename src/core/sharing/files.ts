import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What a shared loop shares and what stays on each Mac (ADR-091). Every file a loop folder can
 * hold is listed here once, with why. `PRIVATE` is enforced three ways: the shared loop's
 * `.gitignore` keeps these out of every commit, sharing rewrites the loop's existing history
 * without them before anything is pushed, and `assertNothingPrivate` refuses a push whose history
 * holds one (a hard test, test/sharing-files.test.ts).
 */

export interface FileRule {
  /** A path or a folder (ending in `/`), relative to the loop; `*` matches within one segment. */
  path: string;
  why: string;
}

/** Shared: committed and pushed, so both Macs have them. */
export const SHARED: FileRule[] = [
  { path: 'plan.md', why: 'The plan both people work to; the builder works it.' },
  { path: 'charter.md', why: 'What the loop is for, agreed in meetings.' },
  { path: 'decisions.md', why: 'Decisions, each tagged with who made it (`who=`).' },
  { path: 'feedback.md', why: 'Feedback, each tagged with who gave it (`who=`).' },
  { path: 'feedback/shots/', why: 'Screenshots of what someone pinned with their feedback.' },
  { path: 'questions.md', why: "Claude's open questions, and whoever answered them." },
  { path: 'loop.md', why: 'How this loop runs (ADR-034).' },
  { path: 'standard.md', why: 'What good looks like (ADR-042).' },
  { path: 'project.json', why: 'The loop’s identity: its loop type, role, description.' },
  { path: 'brain/notes.md', why: 'Notes for this project, tagged with who added them.' },
  { path: 'site/', why: 'The work itself.' },
  { path: 'meetings/*/script.json', why: 'Each meeting’s agenda and plan: the meeting notes.' },
  { path: 'CLAUDE.md', why: 'The builder’s instructions for this loop (from the template).' },
  { path: '.claude/skills/', why: 'The craft guides the builder reads (from the template).' },
  { path: '.gitignore', why: 'Keeps the private files out.' },
  { path: '.inloop/visual/', why: 'The loop’s picture (ADR-080), so both Macs show the same one.' },
  {
    path: '.inloop-shared/',
    why: 'Who’s in the loop, the builder claim, each Mac’s presence, anything kept both ways.',
  },
];

/** Private: never committed in a shared loop; each Mac keeps its own. */
export const PRIVATE: FileRule[] = [
  { path: 'transcripts/', why: 'Raw meeting transcripts: what one person said.' },
  { path: 'memory.md', why: 'What Claude learned about working with one person.' },
  { path: 'preferences.json', why: 'One person’s settings and learned preferences.' },
  {
    path: 'sessions.json',
    why: 'This Mac’s meetings: bookings, calendar invites, SDK session ids, transcript paths, ratings. “What changed since your last meeting” is per person, so it stays per Mac.',
  },
  { path: 'meetings/*/invite.ics', why: 'One person’s calendar invite.' },
  { path: 'runs/', why: 'Traces of this Mac’s runs, with raw model messages.' },
  {
    path: '.inloop/',
    why: 'This Mac’s working files: the prepared meeting plan, the builder lock, phone views, screenshots from the phone. (Except `.inloop/visual/`, shared.)',
  },
  { path: '.env', why: 'Secrets.' },
  { path: '.env.*', why: 'Secrets.' },
  { path: '*.tmp', why: 'Half-written files.' },
  { path: '.DS_Store', why: 'Finder’s.' },
];

/** The shared loop's `.gitignore`. `.inloop/*` (not `.inloop/`) so `.inloop/visual/` can come back. */
export const SHARED_GITIGNORE = `# In the Loop: a shared loop (ADR-091). These stay on each Mac and are never pushed.
/transcripts/
/memory.md
/preferences.json
/sessions.json
/meetings/*/invite.ics
/runs/
/.inloop/*
!/.inloop/visual/
*.tmp
.DS_Store
# never searchable by the builder (ripgrep skips ignored files)
.env
.env.*
`;

/** Folder of shared, app-owned state in a shared loop. */
export const SHARED_DIR = '.inloop-shared';

const ANYWHERE = new Set(['.env', '.env.*', '*.tmp', '.DS_Store']);

function glob(rule: string): RegExp {
  const dir = rule.endsWith('/');
  const body = (dir ? rule.slice(0, -1) : rule)
    .split('*')
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  // Secrets, temp files and Finder's match at any depth; everything else only at the loop's root
  // (a page called memory.md under site/ is work, not memory).
  const anywhere = ANYWHERE.has(rule) ? '(?:.*/)?' : '';
  return new RegExp(`^${anywhere}${body}${dir ? '/' : '$'}`);
}

const PRIVATE_RE = PRIVATE.map((r) => glob(r.path));
const VISUAL = /^\.inloop\/visual\//;

/** Is this path (relative to the loop, `/`-separated) private? */
export function isPrivatePath(path: string): boolean {
  const p = path.replace(/^\.\//, '');
  if (VISUAL.test(p)) return false;
  return PRIVATE_RE.some((re) => re.test(p));
}

/** Writes the shared loop's `.gitignore` (returns true if it changed). */
export function writeSharedGitignore(dir: string): boolean {
  const file = join(dir, '.gitignore');
  const now = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (now === SHARED_GITIGNORE) return false;
  writeFileSync(file, SHARED_GITIGNORE);
  return true;
}

/** Private paths in a list of paths (an index or a commit's tree). */
export function privateIn(paths: string[]): string[] {
  return paths.filter(isPrivatePath);
}
