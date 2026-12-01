import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from '../config.js';
import type { MoodModel } from '../moodboard/model.js';
import { addItem } from '../moodboard/store.js';
import { keepInAboutMe, readAboutMe, SHARED_MEMORY, sharedMemoryList } from '../project/brain.js';
import { CHARTER_FIELDS, CHARTER_PARTS, pastWorkNote } from '../project/charter.js';
import { shareFolder } from '../project/folders.js';
import { listLoops } from '../project/loops.js';
import { ROLE_INFO } from '../project/role-info.js';
import { createProject, openProject } from '../project/scaffold.js';
import { HIDDEN, redactSecrets } from './redact.js';
import {
  defaultPaths,
  type FolderRead,
  type FoundFolder,
  findFolders,
  hasPastWork,
  isFile,
  notesExcerpt,
  type PastWorkPaths,
  READ_CAPS,
  type ReadEntry,
  readCapped,
  readFolder,
  tilde,
} from './scan.js';
import {
  IDEA_CAPS,
  type LoopChoice,
  type PersonalNotes,
  type Suggestion,
  suggestIdeas,
  summarizeFolders,
} from './suggest.js';
import type {
  PastIdeas,
  PastIdeasRequest,
  PastReadEntry,
  PastSources,
  PastSuggestionView,
  PastWorkFound,
  PastWorkList,
} from './views.js';

/**
 * Finding past work, for one window (ADR-064). It keeps what this run found, so the window only
 * ever names folders and suggestions by id: a folder it didn't list can't be read, and a loop is
 * only made from a suggestion it made. Every file read goes in a log the person can see
 * (`.inloop/past-work/reads.jsonl` in the In the Loop folder); the files themselves are never
 * written, moved or copied, except notes the person asks to pin to a new loop's moodboard.
 */

export interface PastWorkOptions {
  paths?: PastWorkPaths;
  /** The cheap model (stubbed in tests). */
  model: () => MoodModel;
  /** How Claude is paid for: dollars on an API key, the plan on a subscription. */
  billed: () => 'api' | 'plan';
  now?: () => Date;
}

/** Where the log of what was read lives. */
export const readLogFile = (home = inloopHome()): string =>
  join(home, '.inloop', 'past-work', 'reads.jsonl');

/** The newest `limit` entries of the read log, newest first. */
export function readLog(home = inloopHome(), limit = 300): PastReadEntry[] {
  try {
    return readFileSync(readLogFile(home), 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as PastReadEntry];
        } catch {
          return [];
        }
      })
      .reverse();
  } catch {
    return [];
  }
}

/** A folder name for a new loop from its title, not taken in `home`. */
export function loopName(title: string, home: string): string {
  const base =
    title
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50)
      .replace(/-+$/, '') || 'loop';
  const safe = base === 'brain' || base === 'moodboard' ? `${base}-loop` : base;
  let name = safe;
  for (let n = 2; existsSync(join(home, name)); n++) name = `${safe}-${n}`;
  return name;
}

export class PastWork {
  private readonly paths: PastWorkPaths;
  private folders = new Map<string, FoundFolder>();
  private reads = new Map<string, FolderRead>();
  private suggestions = new Map<string, Suggestion>();
  private added = new Map<string, string>();
  private ideaRuns = 0;

  constructor(private readonly opts: PastWorkOptions) {
    this.paths = opts.paths ?? defaultPaths();
  }

  private get home(): string {
    return this.paths.inloopHome;
  }

  /** Is there anything to look at? From folder names only. */
  available(): boolean {
    return hasPastWork(this.paths);
  }

  /** The folders Claude Code has worked in, by name and time only. */
  list(): PastWorkList {
    const found = findFolders(this.paths);
    // A new look starts clean: nothing read or suggested before carries into it (Codex review).
    this.folders = new Map(found.map((f) => [f.id, f]));
    this.reads = new Map();
    this.suggestions = new Map();
    return {
      folders: found.map((f) => ({
        id: f.id,
        name: f.name,
        path: tilde(f.path, this.paths.home),
        lastUsed: f.lastUsed,
        sessions: f.sessions,
        notes: f.notes,
      })),
    };
  }

  /** Reads the folders the person ticked, within the caps, and asks Claude for suggestions. */
  async read(ids: unknown): Promise<PastWorkFound> {
    if (!Array.isArray(ids)) throw new Error('Pick some folders first.');
    const picked = [...new Set(ids.filter((x): x is string => typeof x === 'string'))]
      .map((id) => this.folders.get(id))
      .filter((f): f is FoundFolder => Boolean(f));
    if (!picked.length) throw new Error('Pick some folders first.');
    if (picked.length > READ_CAPS.folders)
      throw new Error(`Pick up to ${READ_CAPS.folders} folders at a time.`);
    const reads = picked.map((f) => readFolder(f, this.paths));
    // Only this pick: the ideas step's "notes from the folders you picked" means these.
    this.reads = new Map(reads.map((r) => [r.folder.id, r]));
    for (const id of [...this.suggestions.keys()])
      if (this.suggestions.get(id)?.kind === 'folder') this.suggestions.delete(id);
    const read = this.log(
      reads.flatMap((r) => r.entries),
      'summary',
    );
    const result = await summarizeFolders(reads, this.opts.model(), this.loops(), this.paths.home);
    for (const s of result.suggestions) this.suggestions.set(s.id, s);
    return {
      suggestions: result.suggestions.map((s) => this.view(s)),
      nothing: result.nothing,
      failed: result.failed,
      read,
      hidden: reads.reduce((n, r) => n + r.hidden, 0),
      usage: { costUsd: result.costUsd, billed: this.opts.billed() },
    };
  }

  /** What the ideas step could read, for its ticks. Nothing is read to answer this. */
  sources(): PastSources {
    const claudeMdPath = join(this.paths.claudeDir, 'CLAUDE.md');
    return {
      aboutMe: Boolean(aboutMeWords(this.home)),
      memory: sharedMemoryList(this.home).length > 0,
      claudeMd: isFile(claudeMdPath),
      claudeMdPath: tilde(claudeMdPath, this.paths.home),
      folderNotes: [...this.reads.values()].filter((r) => r.memory.length).length,
    };
  }

  /** Two or three new loops from what the person ticked. */
  async ideas(req: PastIdeasRequest): Promise<PastIdeas> {
    const entries: ReadEntry[] = [];
    const notes: PersonalNotes = {};
    if (req.aboutMe) {
      notes.aboutMe = aboutMeWords(this.home);
      if (notes.aboutMe)
        entries.push(
          this.entry(join(this.home, 'brain', 'about-me.md'), 'About me', notes.aboutMe),
        );
    }
    if (req.memory) {
      const list = sharedMemoryList(this.home);
      notes.memory = list.map((m) => `- ${m.kind === 'dont' ? "Don't: " : ''}${m.text}`).join('\n');
      if (notes.memory)
        entries.push(
          this.entry(join(this.home, SHARED_MEMORY), 'What In the Loop remembers', notes.memory),
        );
    }
    if (req.claudeMd) {
      const file = join(this.paths.claudeDir, 'CLAUDE.md');
      const r = readCapped(file, IDEA_CAPS.claudeMd, [
        { dir: this.paths.claudeDir, base: this.paths.claudeDir },
      ]);
      if ('skipped' in r)
        entries.push({
          path: file,
          what: 'Your Claude Code instructions',
          chars: 0,
          hidden: 0,
          skipped: r.skipped,
        });
      else {
        notes.claudeMd = r.text;
        entries.push({
          path: file,
          what: 'Your Claude Code instructions',
          chars: r.chars,
          hidden: r.hidden,
        });
      }
    }
    if (req.folderNotes) {
      const withNotes = [...this.reads.values()].filter((r) => r.memory.length);
      notes.folderNotes = withNotes.map((r) => ({
        name: r.folder.name,
        text: r.memory.map((m) => m.text).join('\n'),
      }));
      for (const r of withNotes)
        entries.push({
          path: join(this.paths.claudeDir, 'projects', r.folder.id, 'memory'),
          what: 'Claude Code’s notes, read for the summary',
          folder: r.folder.name,
          chars: r.memory.reduce((n, m) => n + m.text.length, 0),
          hidden: 0,
        });
    }
    // Secrets and private details are hidden in the whole paste before anything cuts it, so a
    // cut can't leave half a secret the redactor no longer recognises.
    const pasted =
      typeof req.pasted === 'string'
        ? hidePrivate(redactSecrets(cleanPasted(req.pasted)).text).slice(0, 20_000)
        : '';
    let kept: PastIdeas['aboutMe'];
    if (pasted) {
      notes.pasted = pasted;
      if (req.keepInAboutMe)
        kept = keepInAboutMe(pasted, new Date().toISOString().slice(0, 10), this.home);
      entries.push({
        path: 'Pasted from claude.ai',
        what: 'What you pasted',
        chars: Math.min(pasted.length, IDEA_CAPS.pasted),
        hidden: 0,
      });
    }
    notes.existing = [
      ...this.loopTitles(),
      ...[...this.suggestions.values()].filter((s) => s.kind === 'folder').map((s) => s.title),
    ].slice(0, 40);
    const read = this.log(entries, 'ideas');
    this.ideaRuns++;
    const r = await suggestIdeas(notes, this.opts.model(), this.loops(), `idea${this.ideaRuns}`);
    for (const s of r.ideas) this.suggestions.set(s.id, s);
    return {
      ideas: r.ideas.map((s) => this.view(s)),
      ...(kept && { aboutMe: kept }),
      read,
      usage: { costUsd: r.costUsd, billed: this.opts.billed() },
    };
  }

  /**
   * Makes a loop from a suggestion the person clicked Add on: its charter drafted from the
   * summary (marked as from past work until they save it themselves), the role it suggested,
   * a note saying where it came from, and, if they asked, the folder's notes on its moodboard.
   * The folder it came from is shared with the loop (read only, ADR-110), so its Claude can
   * read the work it starts from; it's listed under Your folders, where it can be stopped. The
   * original folder is never written.
   */
  async add(id: unknown, opts: { pinNotes?: unknown } = {}): Promise<string> {
    const s = typeof id === 'string' ? this.suggestions.get(id) : undefined;
    if (!s) throw new Error('That suggestion has gone. Look again from Settings › Past work.');
    const done = this.added.get(s.id);
    if (done) return done;
    const name = loopName(s.title, this.home);
    const from = s.folder
      ? ` From your past work in ${tilde(s.folder.path, this.paths.home)}.`
      : '';
    await createProject(name, this.home, {
      title: s.title,
      loop: s.loop,
      description: `${s.what} First follow-up: ${s.followUp}.${from}`.replace(/\.\./g, '.'),
      origin: s.folder
        ? { kind: 'past-work', folder: s.folder.path, at: this.at() }
        : { kind: 'idea', at: this.at() },
    });
    this.added.set(s.id, name);
    const store = openProject(name, this.home);
    store.setRole({
      role: s.role,
      quote: 'suggested from past work; picked when adding it',
      via: 'app',
    });
    // Marked as a draft to check, the way a starting point's is, until someone saves it.
    store.saveCharter(s.charter, {
      by: 'past-work',
      note: pastWorkNote(
        s.folder
          ? { kind: 'past-work', folder: tilde(s.folder.path, this.paths.home) }
          : { kind: 'idea' },
      ),
    });
    store.addNote({
      text: s.folder
        ? `Started from past work in ${tilde(s.folder.path, this.paths.home)} (Claude Code). The charter was drafted from its notes, so check it with them. That folder is theirs: read only, never change or move it.`
        : `Suggested by Claude from what it knew about them${s.why ? `: ${s.why}` : ''}. The charter is a draft, so check it with them.`,
      source: 'past work',
    });
    // B21: it was named in the loop's notes but not shared, so Claude couldn't read it. A folder
    // that can't be shared (moved since the read, or refused) leaves the loop as it is: it can
    // still be added from Your folders.
    if (s.folder)
      try {
        shareFolder(store.dir, s.folder.path, 'past-work', {
          home: this.paths.home,
          inloopHome: this.home,
        });
      } catch {}
    const read = s.folder && this.reads.get(s.folder.id);
    if (opts.pinNotes === true && read) {
      const text = notesExcerpt(read);
      if (text)
        addItem(
          name,
          {
            kind: 'note',
            title: `Notes from ${read.folder.name}`,
            text,
            why: 'Your notes from working on this with Claude Code',
            source: `Claude Code notes in ${tilde(read.folder.path, this.paths.home)}`,
            addedBy: 'you',
          },
          this.home,
        );
    }
    return name;
  }

  private at(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }

  /** The log of what was read, newest first. */
  readLog(): PastReadEntry[] {
    return readLog(this.home);
  }

  private loops(): LoopChoice[] {
    return listLoops({ personal: join(this.home, 'loops') }).map((l) => ({
      id: l.id,
      label: l.label,
      blurb: l.blurb,
      ...(l.defaults.role && { role: l.defaults.role }),
    }));
  }

  private loopTitles(): string[] {
    try {
      return readdirSync(this.home, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(this.home, d.name, 'plan.md')))
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  private entry(path: string, what: string, text: string): ReadEntry {
    return { path, what, chars: text.length, hidden: 0 };
  }

  /** Appends to the read log and returns the entries as the window shows them. */
  private log(entries: ReadEntry[], forWhat: 'summary' | 'ideas'): PastReadEntry[] {
    const at = (this.opts.now?.() ?? new Date()).toISOString();
    const out = entries.map((e) => ({
      at,
      path: e.path.startsWith('/') ? tilde(e.path, this.paths.home) : e.path,
      what: e.what,
      ...(e.folder && { folder: e.folder }),
      chars: e.chars,
      hidden: e.hidden,
      ...(e.skipped && { skipped: e.skipped }),
      for: forWhat,
    }));
    if (out.length) {
      const file = readLogFile(this.home);
      mkdirSync(join(file, '..'), { recursive: true });
      appendFileSync(file, out.map((e) => `${JSON.stringify(e)}\n`).join(''));
    }
    return out;
  }

  private view(s: Suggestion): PastSuggestionView {
    const loop = this.loops().find((l) => l.id === s.loop);
    const role = ROLE_INFO[s.role];
    const read = s.folder && this.reads.get(s.folder.id);
    const added = this.added.get(s.id);
    return {
      id: s.id,
      kind: s.kind,
      title: s.title,
      what: s.what,
      ...(s.lastOn && { lastOn: s.lastOn }),
      followUp: s.followUp,
      ...(s.why && { why: s.why }),
      loop: s.loop,
      loopLabel: s.loop === 'open' ? 'From scratch' : (loop?.label ?? s.loop),
      role: s.role,
      roleLabel: `Claude as your ${role.name.toLowerCase()}`,
      ...(s.folder && {
        folder: { name: s.folder.name, path: tilde(s.folder.path, this.paths.home) },
      }),
      charter: CHARTER_FIELDS.filter((f) => s.charter[f]).map((f) => ({
        heading: CHARTER_PARTS[f].heading,
        text: s.charter[f]!,
      })),
      canPin: Boolean(read && notesExcerpt(read)),
      ...(added && { added }),
    };
  }
}

/**
 * What was pasted from claude.ai, without the code fence Claude's answer comes in (the prompt asks
 * for one box, so it copies in one click) or a stray "Copy" label picked up with it.
 */
export function cleanPasted(text: string): string {
  return text
    .trim()
    .replace(/^```[a-z]*\s*\n/i, '')
    .replace(/\n```\s*$/, '')
    .trim();
}

/**
 * Lines that name a password, PIN or account number are hidden whole. The redactor knows the
 * shapes of keys and tokens, not "my password is correct horse", and a pasted profile is prose.
 */
export function hidePrivate(text: string): string {
  const PRIVATE =
    /\b(passwords?|passcodes?|passphrases?|social security|account numbers?|card numbers?|routing numbers?|sort codes?)\b/i;
  const SHOUTED = /\b(PINs?|SSN|IBAN)\b/; // as capitals only: "pins" on a moodboard are fine
  return text
    .split('\n')
    .map((l) =>
      PRIVATE.test(l) || SHOUTED.test(l) ? `${l.match(/^\s*(?:[-*]\s+)?/)?.[0] ?? ''}${HIDDEN}` : l,
    )
    .join('\n');
}

/** About me, without the starter text every new home has. */
function aboutMeWords(home: string): string {
  const words = readAboutMe(home)
    .split('\n')
    .filter(
      (l) =>
        !/^#/.test(l.trim()) &&
        !/^Anything Claude should know in every project/.test(l) &&
        !/^good at, what to avoid\. Edit freely\.$/.test(l.trim()),
    )
    .join('\n')
    .trim();
  // Cut after redaction, in the prompt; a generous cap here only bounds the work.
  return words.slice(0, 20_000);
}
