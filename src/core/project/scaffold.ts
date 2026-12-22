import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { inloopHome } from '../config.js';
import { PACKAGE_ROOT } from '../version.js';
import { ensureHomeBrain, NOTES, sharedMemories } from './brain.js';
import { commit, gitInit } from './git.js';
import { isArchived, LoopArchived, loopTitle } from './loop-folders.js';
import { type Loop, listLoops, OPEN_LOOP, personalLoopsDir } from './loops.js';
import { formatPlan } from './plan.js';
import { DESCRIPTION_MAX, type PastOrigin, ProjectStore } from './store.js';

const TEMPLATE = join(PACKAGE_ROOT, 'templates', 'project');

export function projectDir(name: string, home = inloopHome()): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) {
    throw new Error('project names are lowercase letters, digits and dashes, e.g. "bakery-site"');
  }
  return join(home, name);
}

/**
 * Opens a loop to work on it. An archived one refuses (ADR-145), so a meeting, a build or a change
 * can't start in a loop the person put away; `archived: true` is for reading it anyway.
 */
export function openProject(
  name: string,
  home = inloopHome(),
  opts: { archived?: boolean } = {},
): ProjectStore {
  const dir = projectDir(name, home);
  if (!existsSync(join(dir, 'plan.md'))) throw new Error(`no project "${name}" at ${dir}`);
  const store = new ProjectStore(dir);
  if (!opts.archived && isArchived(name, home)) throw new LoopArchived(loopTitle(store));
  return store;
}

export interface CreateProjectOptions {
  /** The name as the person wrote it, in any language; the folder name is only storage (Codex 38). */
  title?: string;
  /** The loop to start from (website, event…; ADR-024). None: the open loop (ADR-034). */
  loop?: string;
  /** The older name for `loop`. */
  kind?: string;
  /** Makes it a sub-project that shares this project's brain (ADR-017). */
  parent?: string;
  /** What the person wrote they want to work on; the first meeting starts from it. */
  description?: string;
  /** Meeting length and how often, as picked when starting; kept only where they differ. */
  lengthMinutes?: number;
  frequency?: string;
  /**
   * Copies a starting point in (ADR-065) before the first commit, and says where it came from in
   * that commit: "owner/repo@sha".
   */
  seed?: (store: ProjectStore) => void | Promise<void>;
  startedFrom?: string;
  /**
   * Started from the person's past work or an idea Claude suggested (ADR-064): kept as
   * `project.json` `startedFrom`, the same field a starting point uses, told apart by `kind`.
   */
  origin?: PastOrigin;
}

/**
 * Gives a project made before a skill existed the template's newer skills (ADR-058), so an older
 * project gets the craft skills too. Only missing ones: a project's own copies are left alone.
 * The builder can't write `.claude/`, so this is the app's job, done before each build.
 */
export function addMissingSkills(dir: string): string[] {
  const from = join(TEMPLATE, '.claude', 'skills');
  const to = join(dir, '.claude', 'skills');
  if (!existsSync(from)) return [];
  const added: string[] = [];
  for (const name of readdirSync(from)) {
    if (existsSync(join(to, name))) continue;
    cpSync(join(from, name), join(to, name), { recursive: true });
    added.push(name);
  }
  return added;
}

/**
 * Creates `<home>/<name>/` from the template as its own git repo, with one initial commit.
 * With no loop picked it runs in the open loop, whose first meeting agrees the project's own
 * loop with the person (ADR-034).
 */
export async function createProject(
  name: string,
  home = inloopHome(),
  opts: CreateProjectOptions = {},
): Promise<ProjectStore> {
  // The person's own brain lives beside the projects. (An older project already named "brain"
  // still opens; only new ones can't take the name.)
  // Folders of their own in the home: the brain, and the account's moodboard (ADR-056).
  if (name === 'brain' || name === 'moodboard')
    throw new Error(`"${name}" is reserved; pick another name`);
  const dir = projectDir(name, home);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  const loopId = opts.loop ?? opts.kind ?? OPEN_LOOP;
  if (!listLoops({ personal: personalLoopsDir(home) }).some((l) => l.id === loopId)) {
    throw new Error(`no loop "${loopId}"`);
  }
  if (opts.parent) {
    const parent = openProject(opts.parent, home);
    if (parent.info().parent) throw new Error('a sub-project can’t have sub-projects of its own');
  }
  mkdirSync(dir, { recursive: true });
  // From here on a failure (no git on a new Mac, a full disk) takes the folder away again: a
  // half-made loop would show on Home with no history, and block the same name on a retry.
  try {
    return await fill(dir, name, home, loopId, opts);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

async function fill(
  dir: string,
  name: string,
  home: string,
  loopId: string,
  opts: CreateProjectOptions,
): Promise<ProjectStore> {
  cpSync(TEMPLATE, dir, { recursive: true });
  // npm strips .gitignore from published packages, so the template ships it without the dot.
  renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'));

  const store = new ProjectStore(dir);
  // The plan's title is what Home shows: the person's own words when they gave a name.
  const title = opts.title?.replace(/\s+/g, ' ').trim().slice(0, 80) || name;
  store.write('plan.md', formatPlan({ title, goal: '', phases: [] }));
  store.write('feedback.md', '# Feedback\n');
  store.write('questions.md', '# Open questions\n');
  store.write('decisions.md', '# Decisions\n');
  store.write('memory.md', '# What I have learned about working with you\n');
  store.write('preferences.json', '{}\n');
  store.write('sessions.json', `${JSON.stringify({ meetings: [] }, null, 2)}\n`);
  const description = opts.description?.trim().slice(0, DESCRIPTION_MAX);
  store.write(
    'project.json',
    `${JSON.stringify(
      {
        loop: loopId,
        ...(opts.parent && { parent: opts.parent }),
        ...(description && { description }),
        ...(opts.origin && { startedFrom: opts.origin }),
      },
      null,
      2,
    )}\n`,
  );
  store.write(NOTES, '# Notes for this project\n');
  saveStartingRhythm(store, opts);
  ensureHomeBrain(home);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  mkdirSync(join(dir, 'meetings'), { recursive: true });

  if (opts.seed) await opts.seed(store);

  await gitInit(dir);
  await commit(
    dir,
    opts.startedFrom
      ? `Start project ${name}, started from ${opts.startedFrom}`
      : `Start project ${name}`,
    {
      'InLoop-Event': 'project-created',
      ...(opts.startedFrom && { 'InLoop-Started-From': opts.startedFrom }),
    },
  );
  return store;
}

/**
 * The meeting length and frequency a new project in `loop` would use before anyone changes
 * them: the shipped default, then the loop's, then what was learned for every project. The
 * start sheet shows these, so an untouched sheet shows what the project will really do.
 */
export function startingRhythm(
  loop: Pick<Loop, 'defaults'>,
  home = inloopHome(),
): { lengthMinutes: number; frequency: string } {
  const shipped = JSON.parse(
    readFileSync(join(PACKAGE_ROOT, 'templates', 'defaults', 'preferences.json'), 'utf8'),
  ) as { meeting?: { lengthMinutes?: number; frequency?: string } };
  let lengthMinutes = loop.defaults.meeting?.lengthMinutes ?? shipped.meeting?.lengthMinutes ?? 25;
  let frequency = loop.defaults.meeting?.frequency ?? shipped.meeting?.frequency ?? 'every 2 days';
  for (const m of sharedMemories(home)) {
    const n = Number(m.attrs.value);
    if (m.attrs.key === 'meeting.lengthMinutes' && Number.isInteger(n) && n >= 5 && n <= 180)
      lengthMinutes = n;
    if (m.attrs.key === 'meeting.frequency' && m.attrs.value?.trim())
      frequency = m.attrs.value.trim().slice(0, 40);
  }
  return { lengthMinutes, frequency };
}

/**
 * The meeting length and frequency picked when starting, kept as preferences learned in this
 * project, and only where they differ from what the project would use anyway. Being learned
 * rather than set, anything the person says in a later meeting (`remember`) overrides them.
 */
function saveStartingRhythm(store: ProjectStore, opts: CreateProjectOptions): void {
  const prefs = store.preferences();
  const length = opts.lengthMinutes;
  if (
    length !== undefined &&
    Number.isInteger(length) &&
    length >= 5 &&
    length <= 180 &&
    prefs['meeting.lengthMinutes'] !== length
  )
    store.addMemory({
      text: `Meetings of ${length} minutes`,
      evidence: 'picked when starting the project',
      key: 'meeting.lengthMinutes',
      value: String(length),
    });
  const frequency = opts.frequency?.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (frequency && prefs['meeting.frequency'] !== frequency)
    store.addMemory({
      text: `Meet ${frequency}`,
      evidence: 'picked when starting the project',
      key: 'meeting.frequency',
      value: frequency,
    });
}

/** A sub-project's parent, whose brain it shares; undefined for a top-level project. */
export function parentOf(store: ProjectStore): ProjectStore | undefined {
  const parent = store.info().parent;
  // A hand-edited project.json could name the project itself; that's no parent.
  if (!parent || parent === basename(store.dir)) return undefined;
  // Beside the project, or in the real home when the project is a copy (a replay).
  for (const home of [dirname(store.dir), inloopHome()]) {
    try {
      // An archived parent still shares what it knows.
      return openProject(parent, home, { archived: true });
    } catch {
      // try the next place
    }
  }
  return undefined; // the parent was renamed or removed; the sub-project still works
}
