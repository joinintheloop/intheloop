import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SdkPluginConfig } from '@anthropic-ai/claude-agent-sdk';
import { inloopHome } from '../config.js';
import { PACKAGE_ROOT } from '../version.js';

/**
 * Claude's own skills, alongside our craft guides (ADR-085). The guides stay the bar and the
 * checklist; these add craft where they fit the kind of work, and every guide says "if it's
 * listed", so a build without them is the build we had before.
 *
 * - `dataviz` ships inside Claude Code itself (a bundled skill), so every user has it; it only
 *   has to be let through the `skills` filter.
 * - `frontend-design` is Anthropic's design skill (Apache-2.0). The person's own installed copy is
 *   preferred, so it stays current; otherwise the copy the app ships in
 *   `templates/builtin-skills/`.
 * - `pptx` is the presentation skill claude.ai syncs to accounts that have it
 *   (`~/.claude/skills/synced/`, proprietary, so never shipped). Most of it is how to make a
 *   .pptx with scripts, which the builder can't run and doesn't make (decks are .slides.md in the
 *   app's look), so only its deck-craft sections are taken. The other document skills aren't
 *   loaded: `docx` and `pdf` are file mechanics only, and `xlsx`'s model conventions are colour
 *   coding and number formats that .csv sheets can't carry (percentages as fractions would show
 *   as 0.15 here), with its structure rules already in `financial-model`.
 *
 * None of them reaches the session through the person's settings: the builder still loads only
 * project settings (ADR-003). Found skills are copied, instructions only (no scripts, hooks,
 * agents or MCP servers), into one local plugin the app owns, `<home>/.inloop/builtin-skills`,
 * and the `skills` filter names each one.
 */

/** The plugin's name; its skills are `builtin:<name>`. */
export const BUILTIN_PLUGIN = 'builtin';
/** Bundled with Claude Code, enabled by name. */
export const BUNDLED_SKILLS = ['dataviz'] as const;

export type BuiltinSource = 'installed' | 'shipped' | 'synced';

interface Spec {
  name: string;
  /** Our own description (what it's for here), or keep the skill's. */
  description?: string;
  /** Only these `## ` sections of the body, in order; all must be present or the skill is skipped. */
  sections?: string[];
  /** `### ` subsections to leave out of the kept sections. */
  dropSubsections?: string[];
  find: (claudeDir: string) => { dir: string; source: BuiltinSource } | undefined;
}

export const SHIPPED_BUILTIN_DIR = join(PACKAGE_ROOT, 'templates', 'builtin-skills');

const SPECS: Spec[] = [
  {
    name: 'frontend-design',
    find: (claudeDir) => {
      const installed = installedPluginSkill(claudeDir, 'frontend-design@', 'frontend-design');
      if (installed) return { dir: installed, source: 'installed' };
      const shipped = join(SHIPPED_BUILTIN_DIR, 'frontend-design');
      return existsSync(join(shipped, 'SKILL.md'))
        ? { dir: shipped, source: 'shipped' }
        : undefined;
    },
  },
  {
    name: 'pptx',
    description:
      "Anthropic's presentation craft: how a deck flows, varied slide layouts, and the common mistakes to avoid. Use with slide-deck for any deck. Decks here are .slides.md in the app's look, so ignore anything about colours, fonts, inches or making a .pptx.",
    sections: ['Deck content and flow', 'Design Ideas'],
    dropSubsections: ['Before Starting', 'Color Palettes', 'Typography', 'Spacing'],
    find: (claudeDir) => syncedSkill(claudeDir, 'pptx'),
  },
];

export interface BuiltinSkills {
  /** Names for the SDK's `skills` filter: bundled ones bare, ours as `builtin:<name>`. */
  skills: string[];
  /** The local plugin to load, when any skill was found. */
  plugins: SdkPluginConfig[];
  /** What was found and where from, with a content hash, for the trace. */
  found: Record<string, string>;
}

const NONE: BuiltinSkills = { skills: [], plugins: [], found: {} };

/**
 * Finds Claude's skills on this machine and lays them out as one local plugin. Never throws: a
 * build without them is a build with our guides alone. `INLOOP_BUILTIN_SKILLS=off` turns them
 * off (for comparing evals), and `bundled` keeps only the ones inside Claude Code.
 */
export function prepareBuiltinSkills(
  opts: { home?: string; claudeDir?: string; setting?: string } = {},
): BuiltinSkills {
  const setting = opts.setting ?? process.env.INLOOP_BUILTIN_SKILLS ?? 'on';
  if (setting === 'off') return NONE;
  const bundled = { skills: [...BUNDLED_SKILLS], plugins: [], found: { dataviz: 'bundled' } };
  if (setting === 'bundled') return bundled;
  try {
    const claudeDir = opts.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
    const files: Record<string, Record<string, string>> = {};
    const found: Record<string, string> = { ...bundled.found };
    for (const spec of SPECS) {
      const at = safe(() => spec.find(claudeDir));
      if (!at) continue;
      const skill = safe(() => readSkill(at.dir, spec));
      if (!skill) continue;
      files[spec.name] = skill;
      found[`${BUILTIN_PLUGIN}:${spec.name}`] = `${at.source} ${hash(skill)}`;
    }
    const names = Object.keys(files);
    if (!names.length) return bundled;
    const dir = join(opts.home ?? inloopHome(), '.inloop', 'builtin-skills');
    writePlugin(dir, files);
    return {
      skills: [...bundled.skills, ...names.map((n) => `${BUILTIN_PLUGIN}:${n}`)],
      plugins: [{ type: 'local', path: dir, skipMcpDiscovery: true }],
      found,
    };
  } catch {
    return bundled;
  }
}

/** A skill's files as we'll serve them: SKILL.md (maybe trimmed) and its licence. */
function readSkill(dir: string, spec: Spec): Record<string, string> | undefined {
  const raw = readFileSync(join(dir, 'SKILL.md'), 'utf8');
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!fm) return undefined;
  let body = raw.slice(fm[0].length);
  let description = spec.description;
  if (!description) {
    description = (fm[1] ?? '')
      .match(/^description:\s*(.+)$/m)?.[1]
      ?.trim()
      .replace(/^"|"$/g, '');
    if (!description) return undefined;
  }
  if (spec.sections) {
    const kept = keepSections(body, spec.sections, spec.dropSubsections ?? []);
    if (!kept) return undefined;
    body = `# From Anthropic's ${spec.name} skill\n\nThe sections In the Loop uses. The rest of the skill is about making the file itself, which isn't how work is made here.\n\n${kept}`;
  }
  const files: Record<string, string> = {
    'SKILL.md': `---\nname: ${spec.name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`,
  };
  for (const extra of ['LICENSE.txt', 'LICENSE']) {
    const p = join(dir, extra);
    if (existsSync(p)) files[extra] = readFileSync(p, 'utf8');
  }
  return files;
}

/** The named `## ` sections, in order, minus some `### ` subsections; undefined if one is missing. */
export function keepSections(md: string, names: string[], drop: string[] = []): string | undefined {
  const parts = new Map<string, string>();
  const chunks = md.split(/^(?=## )/m);
  for (const c of chunks) {
    const title = c.match(/^## (.+)$/m)?.[1]?.trim();
    if (title && c.startsWith('## ')) parts.set(title, c);
  }
  const out: string[] = [];
  for (const name of names) {
    const section = parts.get(name);
    if (!section) return undefined;
    const subs = section.split(/^(?=### )/m);
    out.push(
      subs
        .filter((s) => !drop.some((d) => s.startsWith(`### ${d}`)))
        .join('')
        .trim(),
    );
  }
  return out.join('\n\n');
}

/** The skill folder of a plugin the person installed at user scope, newest first. */
function installedPluginSkill(
  claudeDir: string,
  idPrefix: string,
  skill: string,
): string | undefined {
  const file = join(claudeDir, 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return undefined;
  const data = JSON.parse(readFileSync(file, 'utf8')) as {
    plugins?: Record<
      string,
      { scope?: string; installPath?: string; lastUpdated?: string }[] | undefined
    >;
  };
  // Anthropic's official marketplace only; a same-named plugin from elsewhere isn't this skill.
  const entries = Object.entries(data.plugins ?? {})
    .filter(([id]) => id.startsWith(idPrefix) && id.endsWith('@claude-plugins-official'))
    .flatMap(([, list]) => list ?? [])
    .filter((e) => e.scope === 'user' && e.installPath)
    .sort((a, b) => (b.lastUpdated ?? '').localeCompare(a.lastUpdated ?? ''));
  for (const e of entries) {
    const dir = join(e.installPath as string, 'skills', skill);
    if (existsSync(join(dir, 'SKILL.md'))) return dir;
  }
  return undefined;
}

/** A skill claude.ai synced to this machine from Anthropic (not one the person wrote). */
function syncedSkill(
  claudeDir: string,
  name: string,
): { dir: string; source: BuiltinSource } | undefined {
  const root = join(claudeDir, 'skills', 'synced');
  if (!existsSync(root)) return undefined;
  const candidates: { dir: string; at: number }[] = [];
  for (const account of readdirSync(root)) {
    const base = join(root, account);
    const manifest = safe(
      () =>
        JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')) as {
          skills?: { name?: string; source?: string; creatorType?: string }[];
        },
    );
    const entry = manifest?.skills?.find((s) => s.name === name);
    if (!entry || (entry.source !== 'anthropic' && entry.creatorType !== 'anthropic')) continue;
    const dir = join(base, name);
    if (!existsSync(join(dir, 'SKILL.md'))) continue;
    candidates.push({ dir, at: statSync(join(dir, 'SKILL.md')).mtimeMs });
  }
  const best = candidates.sort((a, b) => b.at - a.at)[0];
  return best && { dir: best.dir, source: 'synced' };
}

/** Writes the plugin only when it changed, via a fresh folder swapped in, so a reader never sees half. */
function writePlugin(dir: string, files: Record<string, Record<string, string>>): void {
  const manifest = JSON.stringify(
    {
      name: BUILTIN_PLUGIN,
      description: "Claude's own skills, as In the Loop's builder uses them (instructions only).",
      version: '1.0.0',
    },
    null,
    2,
  );
  const want = hash({ manifest, files });
  const stamp = join(dir, '.hash');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === want) return;
  const next = `${dir}.${process.pid}.${Date.now()}`;
  mkdirSync(join(next, '.claude-plugin'), { recursive: true });
  writeFileSync(join(next, '.claude-plugin', 'plugin.json'), `${manifest}\n`);
  for (const [name, skill] of Object.entries(files)) {
    mkdirSync(join(next, 'skills', name), { recursive: true });
    for (const [file, text] of Object.entries(skill))
      writeFileSync(join(next, 'skills', name, file), text);
  }
  writeFileSync(join(next, '.hash'), want);
  const old = `${dir}.old.${process.pid}.${Date.now()}`;
  if (existsSync(dir)) renameSync(dir, old);
  try {
    renameSync(next, dir);
  } catch {
    // Another build swapped its (identical) copy in first.
    if (!existsSync(dir)) cpSync(next, dir, { recursive: true });
    rmSync(next, { recursive: true, force: true });
  }
  rmSync(old, { recursive: true, force: true });
}

function hash(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
