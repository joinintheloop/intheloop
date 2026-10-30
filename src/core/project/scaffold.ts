import { cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { inloopHome } from '../config.js';
import { PACKAGE_ROOT } from '../version.js';
import { ensureHomeBrain, NOTES } from './brain.js';
import { commit, gitInit } from './git.js';
import { listLoops, personalLoopsDir } from './loops.js';
import { formatPlan } from './plan.js';
import { ProjectStore } from './store.js';

const TEMPLATE = join(PACKAGE_ROOT, 'templates', 'project');

export function projectDir(name: string, home = inloopHome()): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) {
    throw new Error('project names are lowercase letters, digits and dashes, e.g. "bakery-site"');
  }
  return join(home, name);
}

export function openProject(name: string, home = inloopHome()): ProjectStore {
  const dir = projectDir(name, home);
  if (!existsSync(join(dir, 'plan.md'))) throw new Error(`no project "${name}" at ${dir}`);
  return new ProjectStore(dir);
}

/**
 * Creates `<home>/<name>/` from the template as its own git repo, with one initial commit.
 * `loop` picks the loop (website, event, business…; ADR-024; `kind` is the older name for the
 * same option); `parent` makes it a sub-project that shares the parent's brain (ADR-017).
 */
export async function createProject(
  name: string,
  home = inloopHome(),
  opts: { loop?: string; kind?: string; parent?: string } = {},
): Promise<ProjectStore> {
  // The person's own brain lives beside the projects. (An older project already named "brain"
  // still opens; only new ones can't take the name.)
  if (name === 'brain') throw new Error('"brain" is reserved; pick another name');
  const dir = projectDir(name, home);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  const loopId = opts.loop ?? opts.kind ?? 'website';
  if (!listLoops({ personal: personalLoopsDir(home) }).some((l) => l.id === loopId)) {
    throw new Error(`no loop "${loopId}"`);
  }
  if (opts.parent) {
    const parent = openProject(opts.parent, home);
    if (parent.info().parent) throw new Error('a sub-project can’t have sub-projects of its own');
  }
  mkdirSync(dir, { recursive: true });
  cpSync(TEMPLATE, dir, { recursive: true });
  // npm strips .gitignore from published packages, so the template ships it without the dot.
  renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'));

  const store = new ProjectStore(dir);
  store.write('plan.md', formatPlan({ title: name, goal: '', phases: [] }));
  store.write('feedback.md', '# Feedback\n');
  store.write('questions.md', '# Open questions\n');
  store.write('decisions.md', '# Decisions\n');
  store.write('memory.md', '# What I have learned about working with you\n');
  store.write('preferences.json', '{}\n');
  store.write('sessions.json', `${JSON.stringify({ meetings: [] }, null, 2)}\n`);
  store.write(
    'project.json',
    `${JSON.stringify({ loop: loopId, ...(opts.parent && { parent: opts.parent }) }, null, 2)}\n`,
  );
  store.write(NOTES, '# Notes for this project\n');
  ensureHomeBrain(home);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  mkdirSync(join(dir, 'meetings'), { recursive: true });

  await gitInit(dir);
  await commit(dir, `Start project ${name}`, { 'InLoop-Event': 'project-created' });
  return store;
}

/** A sub-project's parent, whose brain it shares; undefined for a top-level project. */
export function parentOf(store: ProjectStore): ProjectStore | undefined {
  const parent = store.info().parent;
  // A hand-edited project.json could name the project itself; that's no parent.
  if (!parent || parent === basename(store.dir)) return undefined;
  // Beside the project, or in the real home when the project is a copy (a replay).
  for (const home of [dirname(store.dir), inloopHome()]) {
    try {
      return openProject(parent, home);
    } catch {
      // try the next place
    }
  }
  return undefined; // the parent was renamed or removed; the sub-project still works
}
