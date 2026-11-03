import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { z } from 'zod';
import { inloopHome } from '../config.js';
import type { MoodModel } from '../moodboard/model.js';
import {
  addItem,
  listBoards,
  loopExists,
  type NewItem,
  withLock,
  writeAtomic,
} from '../moodboard/store.js';
import { loopName } from '../pastwork/past-work.js';
import { addSharedMemory, appendAboutMe, readAboutMe, sharedMemoryList } from '../project/brain.js';
import { listLoops, personalLoopsDir } from '../project/loops.js';
import { noteBetweenMeetings } from '../project/notes.js';
import { createProject, openProject } from '../project/scaffold.js';
import {
  DUMP_MAX,
  INTERVIEW,
  type InterviewAnswer,
  type OuterDecision,
  type OuterDumpView,
  type OuterMoveTo,
  type OuterProposal,
  type OuterView,
  PROPOSAL_MAX,
  tooLong,
} from './shared.js';
import { type SortContext, type SortInput, sortDump } from './sort.js';

/**
 * The Outer Loop (ADR-069): one per account, around every loop. It holds brain dumps and the
 * set-me-up interview, what Claude sorted them into, and the quiet offers on empty states.
 *
 *   ~/InTheLoop/Outer Loop/
 *     README.md             what this folder is
 *     dumps/<id>.md         what the person said, word for word (kept, so nothing is lost)
 *     dumps/<id>.json       what Claude sorted it into, and what the person kept or skipped
 *     offers.json           whether the interview and brain-dump offers were used or dismissed
 *
 * The folder's name has a capital and a space, so no loop can ever have it (loop folders are
 * lowercase letters, digits and dashes), and it has no plan.md, so nothing that lists loops sees
 * it. Nothing reaches About me, memory, a moodboard or a loop until the person keeps it, and then
 * only through those places' own writers.
 */

export const OUTER_FOLDER = 'Outer Loop';
export const outerDir = (home = inloopHome()): string => join(home, OUTER_FOLDER);
const dumpsDir = (home: string) => join(outerDir(home), 'dumps');

const DUMP_ID = /^dump_[0-9a-z]{26}$/;
const ITEM_ID = /^p\d{1,3}$/;
/** A sort that's been "sorting" this long with nothing running it was cut off (a quit). */
const STALE_SORT_MS = 3 * 60_000;
const VIEW_DUMPS = 20;
const ANSWER_MAX = 3000;

const README = `# Outer Loop

The loop around all your loops: you, and how you use In the Loop. In the app it's where you
brain-dump, where Claude's set-up interview lands, and where Claude suggests what's next.

- dumps/ keeps everything you said, word for word, with what Claude sorted it into.
- Nothing here changes About me, what Claude remembers, a moodboard or a loop until you press
  Keep in the app.

You can read these files. In the Loop keeps them; editing them by hand isn't needed.
`;

interface DumpRecord {
  v: 1;
  id: string;
  kind: 'dump' | 'interview';
  from: 'mac' | 'phone';
  at: string;
  status: 'sorting' | 'sorted' | 'failed';
  error?: string;
  costUsd?: number;
  excerpt: string;
  items: OuterProposal[];
}

const Record_ = z
  .object({
    v: z.literal(1),
    id: z.string().regex(DUMP_ID),
    kind: z.enum(['dump', 'interview']),
    from: z.enum(['mac', 'phone']),
    at: z.string(),
    status: z.enum(['sorting', 'sorted', 'failed']),
    error: z.string().optional(),
    costUsd: z.number().optional(),
    excerpt: z.string().default(''),
    items: z.array(z.unknown()).default([]),
  })
  .passthrough();

interface Offers {
  v: 1;
  interview?: { done?: string; dismissed?: string };
  dump?: { used?: string; dismissed?: string };
}

/** Where kept things go that the core can't write alone. The service fills these in. */
export interface OuterPorts {
  /**
   * Pins on a moodboard the way the window's own add does, so the board refreshes and Claude
   * reads it again (the service's `MoodboardKeeper.pin`). Without it, the pin is written alone.
   */
  pin?: (board: string | null, item: NewItem) => void;
  /** A note for a loop, the way "Tell Claude" leaves one (and may start a build). */
  note?: (loop: string, text: string) => Promise<void>;
  /** Starts a suggested loop; returns its folder name. */
  createLoop?: (s: {
    title: string;
    description: string;
    template?: string;
    why: string;
  }) => Promise<string>;
}

export interface OuterLoopOptions {
  home?: string;
  /** The cheap model (`models.outerLoop`); tests pass a fake. */
  model: () => MoodModel;
  now?: () => Date;
  ports?: OuterPorts;
  /** Something changed: a sort finished, an item was kept. */
  onChange?: () => void;
  log?: (line: string) => void;
}

export class OuterLoop {
  private readonly home: string;
  /** Sorts running in this process, by dump id. */
  private readonly sorting = new Map<string, Promise<void>>();
  /** Items being kept right now, so a double click can't write twice. */
  private readonly keeping = new Set<string>();

  constructor(private readonly opts: OuterLoopOptions) {
    this.home = opts.home ?? inloopHome();
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  /** Makes the folder on first use, with its README. */
  private ensure(): void {
    mkdirSync(dumpsDir(this.home), { recursive: true });
    const readme = join(outerDir(this.home), 'README.md');
    if (!existsSync(readme)) writeAtomic(readme, README);
  }

  // ── reading ──────────────────────────────────────────────────────────────────────────────

  view(): OuterView {
    const offers = this.readOffers();
    // Everything still waiting on the person stays, however many; resolved ones fill up to the
    // view's size, newest first.
    let resolved = 0;
    const dumps = this.listDumps()
      .map((r) => this.dumpView(r))
      .filter((d) => {
        if (d.status !== 'sorted' || d.pending > 0) return true;
        return resolved++ < VIEW_DUMPS;
      });
    const boards = listBoards(this.home);
    return {
      offers: {
        interview: !offers.interview?.done && !offers.interview?.dismissed,
        dump: !offers.dump?.used && !offers.dump?.dismissed,
      },
      ...(offers.interview?.done && { interviewed: offers.interview.done }),
      dumps,
      loops: boards
        .filter((b) => b.key !== null)
        .map((b) => ({ name: b.key as string, title: b.title })),
      boards: boards.map((b) => ({ key: b.key, title: b.title })),
    };
  }

  /** One dump, as the review shows it. */
  dump(id: unknown): OuterDumpView {
    return this.dumpView(this.readRecord(checkId(id)));
  }

  private dumpView(r: DumpRecord): OuterDumpView {
    const stale =
      r.status === 'sorting' &&
      !this.sorting.has(r.id) &&
      this.now().getTime() - Date.parse(r.at) > STALE_SORT_MS;
    return {
      id: r.id,
      kind: r.kind,
      from: r.from,
      at: r.at,
      status: stale ? 'failed' : r.status,
      ...(stale
        ? { error: 'Sorting stopped before it finished. Try again.' }
        : r.error && { error: r.error }),
      excerpt: r.excerpt,
      items: r.items,
      pending: r.items.filter((i) => i.state === 'pending').length,
    };
  }

  private listDumps(): DumpRecord[] {
    let names: string[] = [];
    try {
      names = readdirSync(dumpsDir(this.home)).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    return names
      .map((n) => n.slice(0, -5))
      .filter((id) => DUMP_ID.test(id))
      .sort()
      .reverse()
      .flatMap((id) => {
        try {
          return [this.readRecord(id)];
        } catch {
          return [];
        }
      });
  }

  private readRecord(id: string): DumpRecord {
    const file = join(dumpsDir(this.home), `${id}.json`);
    if (!existsSync(file)) throw new Error('That brain dump is gone.');
    const raw = Record_.parse(JSON.parse(readFileSync(file, 'utf8')));
    return { ...raw, items: raw.items.filter(isProposal) } as DumpRecord;
  }

  private writeRecord(r: DumpRecord): void {
    writeAtomic(join(dumpsDir(this.home), `${r.id}.json`), `${JSON.stringify(r, null, 2)}\n`);
  }

  /** Changes one dump's record under a lock, so the Mac and the phone can't overwrite each other. */
  private change<T>(id: string, fn: (r: DumpRecord) => T): T {
    return withLock(join(dumpsDir(this.home), `.${id}.lock`), () => {
      const r = this.readRecord(id);
      const out = fn(r);
      this.writeRecord(r);
      return out;
    });
  }

  // ── offers ───────────────────────────────────────────────────────────────────────────────

  private readOffers(): Offers {
    try {
      const raw = JSON.parse(readFileSync(join(outerDir(this.home), 'offers.json'), 'utf8'));
      return raw && raw.v === 1 ? (raw as Offers) : { v: 1 };
    } catch {
      return { v: 1 };
    }
  }

  private noteOffer(fn: (o: Offers) => void): void {
    this.ensure();
    const o = this.readOffers();
    fn(o);
    writeAtomic(join(outerDir(this.home), 'offers.json'), `${JSON.stringify(o, null, 2)}\n`);
  }

  /** "Not now" on an offer: it doesn't come back (the Outer Loop page still has both). */
  dismissOffer(which: unknown): OuterView['offers'] {
    if (which !== 'interview' && which !== 'dump') throw new Error('not an offer');
    const at = this.now().toISOString();
    this.noteOffer((o) => {
      o[which] = { ...o[which], dismissed: at };
    });
    return this.view().offers;
  }

  // ── saying things ────────────────────────────────────────────────────────────────────────

  /** A brain dump: kept word for word, then sorted by Claude in the background. */
  addDump(text: unknown, from: unknown = 'mac'): { id: string } {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Say or type something first.');
    if (text.length > DUMP_MAX)
      throw new Error(`A brain dump is limited to ${DUMP_MAX.toLocaleString('en-US')} characters.`);
    const id = this.start('dump', from, text.trim(), text.trim());
    this.noteOffer((o) => {
      o.dump = { ...o.dump, used: this.now().toISOString() };
    });
    void this.sort(id, { kind: 'dump', text: text.trim() });
    return { id };
  }

  /** The set-me-up interview's answers: kept, then sorted into a starting setup. */
  addInterview(raw: unknown, from: unknown = 'mac'): { id: string } {
    const answers = checkAnswers(raw);
    if (!answers.some((a) => a.a.trim()))
      throw new Error('Answer at least one question, and Claude will take it from there.');
    const md = answers
      .map(
        (a) =>
          `## ${INTERVIEW.find((q) => q.id === a.q)?.ask ?? a.q}\n\n${a.a.trim() || '_(skipped)_'}`,
      )
      .join('\n\n');
    const first = answers.find((a) => a.a.trim())!.a.trim();
    const id = this.start('interview', from, `# Set-up interview\n\n${md}`, first);
    this.noteOffer((o) => {
      o.interview = { ...o.interview, done: this.now().toISOString() };
    });
    void this.sort(id, { kind: 'interview', answers });
    return { id };
  }

  private start(kind: DumpRecord['kind'], from: unknown, md: string, first: string): string {
    this.ensure();
    const id = `dump_${ulid().toLowerCase()}`;
    const at = this.now().toISOString();
    const source = from === 'phone' ? 'phone' : 'mac';
    writeAtomic(
      join(dumpsDir(this.home), `${id}.md`),
      `<!-- ${kind === 'interview' ? 'Set-up interview' : 'Brain dump'}, ${at}, from your ${source === 'phone' ? 'iPhone' : 'Mac'} -->\n\n${md}\n`,
    );
    this.writeRecord({
      v: 1,
      id,
      kind,
      from: source,
      at,
      status: 'sorting',
      excerpt: first.replace(/\s+/g, ' ').slice(0, 160),
      items: [],
    });
    this.opts.onChange?.();
    return id;
  }

  /** Sorts it again after a failure, from the words kept on disk. */
  retry(id: unknown): { id: string } {
    const r = this.readRecord(checkId(id));
    if (this.sorting.has(r.id)) return { id: r.id };
    if (r.status === 'sorted' && r.items.length) return { id: r.id };
    const md = readFileSync(join(dumpsDir(this.home), `${r.id}.md`), 'utf8');
    const input: SortInput =
      r.kind === 'interview'
        ? { kind: 'interview', answers: answersFromMarkdown(md) }
        : { kind: 'dump', text: md.replace(/^<!--.*?-->\s*/s, '') };
    this.change(r.id, (x) => {
      x.status = 'sorting';
      delete x.error;
    });
    void this.sort(r.id, input);
    return { id: r.id };
  }

  /** Resolves when this process's sort of `id` has finished (tests, and the phone's wait). */
  settled(id: string): Promise<void> {
    return this.sorting.get(id) ?? Promise.resolve();
  }

  private sort(id: string, input: SortInput): Promise<void> {
    const job = (async () => {
      try {
        const { items, costUsd } = await sortDump(input, this.context(), this.opts.model());
        this.change(id, (r) => {
          r.items = items;
          r.status = 'sorted';
          r.costUsd = (r.costUsd ?? 0) + costUsd;
          delete r.error;
        });
      } catch (err) {
        this.opts.log?.(`[outer] sort ${id}: ${(err as Error).message}`);
        try {
          this.change(id, (r) => {
            r.status = 'failed';
            r.error = `Claude couldn’t sort this yet: ${(err as Error).message}`.slice(0, 300);
          });
        } catch {
          // The record is gone; nothing to say.
        }
      } finally {
        this.sorting.delete(id);
        this.opts.onChange?.();
      }
    })();
    this.sorting.set(id, job);
    return job;
  }

  /** What Claude is told about the person's In the Loop. */
  context(): SortContext {
    const boards = listBoards(this.home);
    return {
      loops: boards
        .filter((b) => b.key !== null)
        .map((b) => ({
          name: b.key as string,
          title: b.title,
          ...(b.goal && { goal: b.goal }),
          ...(b.parent && { parent: b.parent }),
        })),
      boards: boards.map((b) => ({ key: b.key, title: b.title })),
      aboutMe: readAboutMe(this.home),
      memories: sharedMemoryList(this.home).map(
        (m) => `${m.kind === 'dont' ? "Don't: " : ''}${m.text}`,
      ),
      templates: safeTemplates(this.home),
    };
  }

  // ── deciding ─────────────────────────────────────────────────────────────────────────────

  /**
   * Keep, Skip or Move one proposal. Keep is the only thing that writes anywhere outside this
   * folder, and only through that place's own writer. Returns the dump as it is after.
   */
  async decide(id: unknown, item: unknown, raw: unknown): Promise<OuterDumpView> {
    const dumpId = checkId(id);
    if (typeof item !== 'string' || !ITEM_ID.test(item)) throw new Error('not an item');
    const d = checkDecision(raw);
    const r = this.readRecord(dumpId);
    const p = r.items.find((i) => i.id === item);
    if (!p) throw new Error('That suggestion is gone.');
    const key = `${dumpId}/${item}`;
    // While a Keep is writing, nothing else may change the item under it.
    if (this.keeping.has(key)) {
      if (d.action === 'keep') return this.dump(dumpId);
      throw new Error('That one is being kept right now.');
    }
    if (d.action === 'skip' || d.action === 'undo-skip') {
      this.change(dumpId, (x) => {
        const q = x.items.find((i) => i.id === item)!;
        if (q.state === 'kept') throw new Error('That one is already kept.');
        q.state = d.action === 'skip' ? 'skipped' : 'pending';
        if (d.action === 'skip') q.decidedAt = this.now().toISOString();
        else delete q.decidedAt;
      });
    } else if (d.action === 'edit') {
      this.change(dumpId, (x) => {
        const q = x.items.find((i) => i.id === item)!;
        if (q.state === 'kept') throw new Error('That one is already kept.');
        const text = oneLine(d.text);
        if (!text) throw new Error('It needs some words. To leave it out, press Skip.');
        const long = tooLong(text, q);
        if (long) throw new Error(long);
        q.text = text;
        q.state = 'pending';
      });
    } else if (d.action === 'move') {
      this.change(dumpId, (x) => {
        const q = x.items.find((i) => i.id === item)!;
        if (q.state === 'kept') throw new Error('That one is already kept.');
        const moved = { ...q };
        retarget(moved, d.to, this.home);
        const long = tooLong(moved.text, moved);
        if (long) throw new Error(long);
        Object.assign(q, moved);
        for (const k of Object.keys(q) as (keyof OuterProposal)[]) if (!(k in moved)) delete q[k];
        q.state = 'pending';
      });
    } else {
      if (p.state === 'kept') return this.dump(dumpId);
      this.keeping.add(key);
      try {
        const kept = { ...p, ...(d.text !== undefined && { text: oneLine(d.text) }) };
        if (!kept.text) throw new Error('It needs some words. To leave it out, press Skip.');
        // Never keep different words than the review shows: too long for where it goes is refused.
        const long = tooLong(kept.text, kept);
        if (long) throw new Error(long);
        const done = await this.apply(kept, r.kind);
        this.change(dumpId, (x) => {
          const q = x.items.find((i) => i.id === item)!;
          q.text = kept.text;
          q.state = 'kept';
          q.decidedAt = this.now().toISOString();
          q.result = done.result;
          if (done.started) q.started = done.started;
        });
      } finally {
        this.keeping.delete(key);
      }
    }
    this.opts.onChange?.();
    return this.dump(dumpId);
  }

  /** Writes one kept proposal where it goes. */
  private async apply(
    p: OuterProposal,
    kind: DumpRecord['kind'],
  ): Promise<{ result: string; started?: string }> {
    const said = kind === 'interview' ? 'your set-up interview' : 'your brain dump';
    switch (p.dest) {
      case 'about':
        appendAboutMe(p.text, this.home);
        return { result: 'Added to About me' };
      case 'memory':
        addSharedMemory(
          {
            text: p.text,
            kind: p.memoryKind === 'dont' ? 'dont' : 'do',
            evidence: `from ${said}`,
            project: 'you',
          },
          this.home,
        );
        return { result: 'Claude will remember this' };
      case 'pin': {
        const board = p.board && loopExists(p.board, this.home) ? p.board : null;
        // A link needs its address and a color its value; without them it's a note.
        const kind =
          p.pinKind === 'link' && p.url
            ? 'link'
            : p.pinKind === 'color' && p.color
              ? 'color'
              : p.pinKind === 'quote'
                ? 'quote'
                : 'note';
        const pin: NewItem = {
          kind,
          ...(p.title && { title: p.title }),
          ...(kind === 'link' && { url: p.url, why: p.text }),
          ...(kind === 'color' && { color: p.color, why: p.text }),
          ...((kind === 'note' || kind === 'quote') && { text: p.text }),
          source: said.replace(/^your/, 'Your'),
          addedBy: 'you',
        };
        if (this.opts.ports?.pin) this.opts.ports.pin(board, pin);
        else addItem(board, pin, this.home);
        const title = listBoards(this.home).find((b) => b.key === board)?.title ?? 'the moodboard';
        return { result: `Pinned on ${title}` };
      }
      case 'note': {
        if (!p.loop || !loopExists(p.loop, this.home))
          throw new Error('That loop is gone. Move this somewhere else, or skip it.');
        if (this.opts.ports?.note) await this.opts.ports.note(p.loop, p.text);
        else await noteBetweenMeetings(openProject(p.loop, this.home), { text: p.text });
        const title = listBoards(this.home).find((b) => b.key === p.loop)?.title ?? p.loop;
        return { result: `Told Claude in ${title}` };
      }
      case 'loop': {
        const s = {
          title: p.title || p.text.slice(0, 60),
          description: p.text,
          ...(p.template && { template: p.template }),
          why: `Suggested by Claude from ${said}: ${p.why}`,
        };
        const name = this.opts.ports?.createLoop
          ? await this.opts.ports.createLoop(s)
          : await startSuggestedLoop(s, this.home, this.now());
        return { result: `Started ${s.title}`, started: name };
      }
    }
  }
}

/**
 * Starts a loop Claude suggested and the person kept: the same `startedFrom: { kind: 'idea' }` a
 * past-work idea gets (ADR-064), with a note saying where it came from. The first meeting checks
 * the details.
 */
export async function startSuggestedLoop(
  s: { title: string; description: string; template?: string; why: string },
  home = inloopHome(),
  now = new Date(),
): Promise<string> {
  const name = loopName(s.title, home);
  const templates = safeTemplates(home).map((t) => t.id);
  await createProject(name, home, {
    title: s.title,
    ...(s.template && templates.includes(s.template) && { loop: s.template }),
    description: s.description,
    origin: { kind: 'idea', at: now.toISOString() },
  });
  openProject(name, home).addNote({ text: s.why.slice(0, 400), source: 'outer loop' });
  return name;
}

function safeTemplates(home: string): { id: string; label: string }[] {
  try {
    return listLoops({ personal: personalLoopsDir(home) })
      .filter((l) => l.id !== 'open')
      .map((l) => ({ id: l.id, label: l.label }));
  } catch {
    return [];
  }
}

/** Points a proposal somewhere else (Move). The words stay. */
function retarget(p: OuterProposal, to: OuterMoveTo, home: string): void {
  delete p.memoryKind;
  delete p.board;
  delete p.loop;
  if (to.dest !== 'pin') {
    delete p.pinKind;
    delete p.url;
    delete p.color;
  }
  if (to.dest !== 'loop' && to.dest !== 'pin') delete p.title;
  p.dest = to.dest;
  if (to.dest === 'memory') p.memoryKind = to.memoryKind;
  if (to.dest === 'pin') {
    if (to.board !== null && !loopExists(to.board, home))
      throw new Error('That moodboard is gone.');
    p.board = to.board;
    p.pinKind ??= 'note';
  }
  if (to.dest === 'note') {
    if (!loopExists(to.loop, home)) throw new Error('That loop is gone.');
    p.loop = to.loop;
  }
  if (to.dest === 'loop') p.title ??= p.text.split(/[.:;]/)[0]!.slice(0, 60);
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function checkId(id: unknown): string {
  if (typeof id !== 'string' || !DUMP_ID.test(id)) throw new Error('not a brain dump');
  return id;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function checkDecision(raw: unknown): OuterDecision {
  const d = (raw ?? {}) as Record<string, unknown>;
  if (d.action === 'skip' || d.action === 'undo-skip') return { action: d.action };
  if (d.action === 'edit') {
    if (typeof d.text !== 'string' || d.text.length > PROPOSAL_MAX * 2)
      throw new Error(`Keep it under ${PROPOSAL_MAX} characters.`);
    return { action: 'edit', text: d.text };
  }
  if (d.action === 'keep') {
    if (d.text === undefined) return { action: 'keep' };
    if (typeof d.text !== 'string' || d.text.length > PROPOSAL_MAX * 2)
      throw new Error(`Keep it under ${PROPOSAL_MAX} characters.`);
    return { action: 'keep', text: d.text };
  }
  if (d.action === 'move') {
    const t = (d.to ?? {}) as Record<string, unknown>;
    switch (t.dest) {
      case 'about':
      case 'loop':
        return { action: 'move', to: { dest: t.dest } };
      case 'memory':
        return {
          action: 'move',
          to: { dest: 'memory', memoryKind: t.memoryKind === 'dont' ? 'dont' : 'do' },
        };
      case 'pin':
        if (t.board !== null && (typeof t.board !== 'string' || !NAME.test(t.board)))
          throw new Error('not a moodboard');
        return { action: 'move', to: { dest: 'pin', board: t.board as string | null } };
      case 'note':
        if (typeof t.loop !== 'string' || !NAME.test(t.loop)) throw new Error('not a loop');
        return { action: 'move', to: { dest: 'note', loop: t.loop } };
    }
  }
  throw new Error('not a decision');
}

function checkAnswers(raw: unknown): InterviewAnswer[] {
  if (!Array.isArray(raw) || raw.length > INTERVIEW.length) throw new Error('not answers');
  const ids = new Set(INTERVIEW.map((q) => q.id));
  const seen = new Set<string>();
  return raw.map((x) => {
    const a = (x ?? {}) as Record<string, unknown>;
    if (typeof a.q !== 'string' || !ids.has(a.q) || seen.has(a.q))
      throw new Error('not a question');
    seen.add(a.q);
    if (typeof a.a !== 'string') throw new Error('not an answer');
    if (a.a.length > ANSWER_MAX)
      throw new Error(
        `Each answer is limited to ${ANSWER_MAX.toLocaleString('en-US')} characters.`,
      );
    return { q: a.q, a: a.a };
  });
}

/** The interview's answers back from its markdown, to sort again after a failure. */
function answersFromMarkdown(md: string): InterviewAnswer[] {
  const out: InterviewAnswer[] = [];
  for (const part of md.split(/^## /m).slice(1)) {
    const [head = '', ...rest] = part.split('\n');
    const q = INTERVIEW.find((x) => x.ask === head.trim());
    const a = rest.join('\n').trim();
    if (q && a && a !== '_(skipped)_') out.push({ q: q.id, a });
  }
  return out;
}

function isProposal(x: unknown): x is OuterProposal {
  const p = x as OuterProposal;
  return (
    Boolean(p) &&
    typeof p.id === 'string' &&
    typeof p.text === 'string' &&
    ['about', 'memory', 'pin', 'note', 'loop'].includes(p.dest) &&
    ['pending', 'kept', 'skipped'].includes(p.state)
  );
}
