import { cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from '../config.js';
import { PACKAGE_ROOT } from '../version.js';
import { commit, gitInit } from './git.js';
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

/** Creates `<home>/<name>/` from the template as its own git repo, with one initial commit. */
export async function createProject(name: string, home = inloopHome()): Promise<ProjectStore> {
  const dir = projectDir(name, home);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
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
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  mkdirSync(join(dir, 'meetings'), { recursive: true });

  await gitInit(dir);
  await commit(dir, `Start project ${name}`, { 'InLoop-Event': 'project-created' });
  return store;
}
