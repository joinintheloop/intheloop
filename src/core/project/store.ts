import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { shortId } from '../ids.js';
import type { TraceWriter } from '../trace/writer.js';
import { PACKAGE_ROOT } from '../version.js';
import { NOTES, sharedMemories } from './brain.js';
import { formatItem, type Item, type ItemStatus, parseItem } from './items.js';
import { type ListLoopsOptions, LOOP_ID, type Loop, loopFor, personalLoopsDir } from './loops.js';
import { findTask, formatPlan, type Plan, parsePlan } from './plan.js';

/**
 * The only writer of a project's managed files. Agents change them through typed operations
 * (tools are thin wrappers over these methods), never by editing the files, so concurrent writers
 * can't clobber each other and every change is traced (Codex review #6).
 *
 * Methods are synchronous on purpose: within one Node process, a sync read-modify-write can't
 * interleave with another one.
 */

export const MANAGED_FILES = [
  'plan.md',
  'feedback.md',
  'questions.md',
  'decisions.md',
  'sessions.json',
  'preferences.json',
  'memory.md',
] as const;

export const MeetingSchema = z.object({
  id: z.string(),
  mode: z.enum(['live', 'async']).default('live'),
  status: z.enum(['scheduled', 'in_progress', 'held', 'missed', 'cancelled']),
  scheduled_for: z.string().optional(),
  started_at: z.string().optional(),
  ended_at: z.string().optional(),
  agenda: z.array(z.string()).default([]),
  /** Did the planned work happen before this meeting? Set by prepare_meeting. */
  prep_status: z.enum(['ready', 'partial', 'nothing_new']).optional(),
  session_id: z.string().optional(),
  run_id: z.string().optional(),
  transcript: z.string().optional(),
  base_commit: z.string().optional(),
  rating: z.object({ score: z.number(), note: z.string() }).optional(),
  /** For a held meeting: the booking it fulfilled, so that booking's calendar link still resolves. */
  scheduled_id: z.string().optional(),
  /** For a booking: the calendar invite (relative path) and how many times it was rebooked. */
  invite: z.string().optional(),
  sequence: z.number().int().optional(),
});
export type Meeting = z.infer<typeof MeetingSchema>;
const SessionsSchema = z.object({ meetings: z.array(MeetingSchema).default([]) });

/** How early you can join a booked meeting and still have it count as that booking. */
const JOIN_EARLY_MS = 2 * 60 * 60_000;

/**
 * The booking a meeting started now fulfils: the latest one that's due (or nearly due). A
 * meeting started days early is an extra meeting, and the booking stays.
 */
export function dueBooking(meetings: Meeting[], now = new Date()): Meeting | undefined {
  return meetings
    .filter(
      (m) =>
        m.status === 'scheduled' &&
        m.scheduled_for &&
        Date.parse(m.scheduled_for) <= now.getTime() + JOIN_EARLY_MS,
    )
    .sort((a, b) => Date.parse(a.scheduled_for!) - Date.parse(b.scheduled_for!))
    .at(-1);
}

export type PlanOp =
  | { op: 'set_title'; title: string }
  | { op: 'set_goal'; text: string }
  | { op: 'add_phase'; title: string }
  | { op: 'add_task'; phase: string; text: string; feedback_ids?: string[] }
  | { op: 'edit_task'; task_id: string; text: string }
  | { op: 'drop_task'; task_id: string };

export class RevisionConflict extends Error {}

const DEFAULTS_FILE = join(PACKAGE_ROOT, 'templates', 'defaults', 'preferences.json');

export class ProjectStore {
  constructor(
    readonly dir: string,
    private trace?: TraceWriter,
  ) {}

  withTrace(trace: TraceWriter): ProjectStore {
    return new ProjectStore(this.dir, trace);
  }

  path(file: string): string {
    return join(this.dir, file);
  }

  // ── plan ───────────────────────────────────────────────────────────────────────────────

  readPlan(): Plan {
    return parsePlan(this.read('plan.md'));
  }

  /** A content hash. Confirmations are tied to it, so any later plan change invalidates them. */
  planRevision(): string {
    return createHash('sha256').update(this.read('plan.md')).digest('hex').slice(0, 12);
  }

  updatePlan(
    ops: PlanOp[],
    summary: string,
    expectedRevision?: string,
  ): { revision: string; added: string[] } {
    return this.locked(() => {
      if (expectedRevision && expectedRevision !== this.planRevision()) {
        throw new RevisionConflict(`plan changed since revision ${expectedRevision}; re-read it`);
      }
      const plan = this.readPlan();
      const added: string[] = [];
      for (const op of ops) {
        switch (op.op) {
          case 'set_title':
            plan.title = flatText(op.title).split('\n')[0]!;
            break;
          case 'set_goal':
            plan.goal = flatText(op.text);
            break;
          case 'add_phase':
            if (!plan.phases.some((p) => sameTitle(p.title, op.title))) {
              plan.phases.push({ title: phaseTitle(op.title), notes: [], tasks: [] });
            }
            break;
          case 'add_task': {
            let phase = plan.phases.find((p) => sameTitle(p.title, op.phase));
            if (!phase) {
              phase = { title: phaseTitle(op.phase), notes: [], tasks: [] };
              plan.phases.push(phase);
            }
            const id = shortId('task');
            phase.tasks.push({
              id,
              status: 'todo',
              text: op.text,
              attrs: op.feedback_ids?.length ? { fb: op.feedback_ids.join(',') } : {},
            });
            added.push(id);
            break;
          }
          case 'edit_task':
            this.mustFindTask(plan, op.task_id).text = op.text;
            break;
          case 'drop_task':
            this.mustFindTask(plan, op.task_id).status = 'dropped';
            break;
        }
      }
      this.write('plan.md', formatPlan(plan));
      const revision = this.planRevision();
      this.trace?.emit('plan.updated', { revision, summary });
      return { revision, added };
    });
  }

  setTaskStatus(taskId: string, to: ItemStatus, note?: string): Item {
    return this.locked(() => {
      const plan = this.readPlan();
      const task = this.mustFindTask(plan, taskId);
      const from = task.status;
      task.status = to;
      if (note) task.attrs.note = note;
      this.write('plan.md', formatPlan(plan));
      this.trace?.emit('task.status', { task_id: taskId, from, to });
      return task;
    });
  }

  private mustFindTask(plan: Plan, taskId: string): Item {
    const task = findTask(plan, taskId);
    if (!task) throw new Error(`no task ${taskId} in plan.md`);
    return task;
  }

  // ── feedback & questions ───────────────────────────────────────────────────────────────

  feedback(): Item[] {
    return this.readItems('feedback.md');
  }

  addFeedback(input: {
    text: string;
    target?: string;
    page?: string;
    /** A screenshot of what the person pinned, relative to the project. */
    shot?: string;
    lineId?: string;
    meetingId?: string;
  }): Item {
    const item: Item = {
      id: shortId('fb'),
      status: 'todo',
      text: input.text,
      attrs: compact({
        target: input.target,
        page: input.page,
        shot: input.shot,
        line: input.lineId,
        mtg: input.meetingId,
      }),
    };
    this.appendItem('feedback.md', '# Feedback', item);
    this.trace?.emit('feedback.captured', {
      feedback_id: item.id,
      text: item.text,
      ...(input.lineId && { line_id: input.lineId }),
      ...(input.target && { target: input.target }),
    });
    return item;
  }

  /** Removes screenshot links from feedback whose screenshot file doesn't exist. */
  dropMissingShots(): void {
    for (const f of this.feedback()) {
      if (f.attrs.shot && !existsSync(this.path(f.attrs.shot)))
        this.updateItem('feedback.md', f.id, (it) => {
          delete it.attrs.shot;
        });
    }
  }

  setFeedbackStatus(id: string, status: ItemStatus, by?: string): void {
    this.updateItem('feedback.md', id, (it) => {
      it.status = status;
      if (by) it.attrs.by = by;
    });
  }

  questions(): Item[] {
    return this.readItems('questions.md');
  }

  addQuestion(text: string, from: string): Item {
    const item: Item = { id: shortId('q'), status: 'todo', text, attrs: { from } };
    this.appendItem('questions.md', '# Open questions', item);
    this.trace?.emit('question.queued', { question_id: item.id, text });
    return item;
  }

  answerQuestion(id: string, answer: string): void {
    this.updateItem('questions.md', id, (it) => {
      it.status = 'done';
      it.attrs.answer = answer;
    });
  }

  // ── decisions ──────────────────────────────────────────────────────────────────────────

  /** Only ever called with a choice the app captured from the user, never one the model asserts. */
  addDecision(input: {
    question: string;
    choice: string;
    via: 'terminal' | 'click' | 'voice' | 'transcript';
    meetingId?: string;
    lineId?: string;
    quote?: string;
  }): Item {
    const item: Item = {
      id: shortId('dec'),
      status: 'done',
      text: `${input.question} → ${input.choice}`,
      attrs: compact({
        via: input.via,
        mtg: input.meetingId,
        line: input.lineId,
        quote: input.quote,
        date: new Date().toISOString().slice(0, 10),
      }),
    };
    this.appendItem('decisions.md', '# Decisions', item);
    this.trace?.emit('decision.recorded', {
      decision_id: item.id,
      question: input.question,
      choice: input.choice,
      via: input.via,
      ...(input.quote && { quote: input.quote }),
    });
    return item;
  }

  decisions(): Item[] {
    return this.readItems('decisions.md');
  }

  // ── sessions ───────────────────────────────────────────────────────────────────────────

  meetings(): Meeting[] {
    const raw = existsSync(this.path('sessions.json'))
      ? JSON.parse(this.read('sessions.json'))
      : {};
    return SessionsSchema.parse(raw).meetings;
  }

  upsertMeeting(meeting: Meeting): void {
    this.locked(() => {
      this.writeMeetings([...this.meetings().filter((m) => m.id !== meeting.id), meeting]);
    });
  }

  /**
   * Starting a booked meeting: the booking is replaced by the meeting's own record, which keeps
   * the booking id (`scheduled_id`) so the calendar link still resolves. Other bookings whose
   * time has passed are marked missed.
   */
  fulfilBooking(bookingId: string, meeting: Meeting, now = new Date()): void {
    this.locked(() => {
      const booking = this.meetings().find((m) => m.id === bookingId && m.status === 'scheduled');
      if (!booking) throw new Error(`${bookingId} is not a booked meeting`);
      const rest = this.meetings()
        .filter((m) => m.id !== bookingId && m.id !== meeting.id)
        .map((m) =>
          m.status === 'scheduled' && m.scheduled_for && Date.parse(m.scheduled_for) < now.getTime()
            ? { ...m, status: 'missed' as const }
            : m,
        );
      this.writeMeetings([
        ...rest,
        {
          ...meeting,
          scheduled_id: bookingId,
          ...(booking.scheduled_for && { scheduled_for: booking.scheduled_for }),
        },
      ]);
    });
  }

  private writeMeetings(meetings: Meeting[]): void {
    const parsed = meetings.map((m) => MeetingSchema.parse(m));
    parsed.sort((a, b) => a.id.localeCompare(b.id));
    this.write('sessions.json', `${JSON.stringify({ meetings: parsed }, null, 2)}\n`);
  }

  lastHeldMeeting(): Meeting | undefined {
    return this.meetings()
      .filter((m) => m.status === 'held')
      .at(-1);
  }

  // ── which loop, its parent, its notes (ADR-017, ADR-024) ──────────────────────────────

  /** `project.json`: the project's loop and, for a sub-project, its parent. Older projects wrote
   * `kind` instead of `loop`, or nothing at all: those are websites with no parent. */
  info(): { loop: string; parent?: string } {
    try {
      const raw = JSON.parse(this.read('project.json') || '{}') as {
        loop?: unknown;
        kind?: unknown;
        parent?: unknown;
      };
      const loop = typeof raw.loop === 'string' ? raw.loop : raw.kind;
      // A hand-edited value that isn't an id would otherwise reach prompts as it is.
      return {
        loop: typeof loop === 'string' && LOOP_ID.test(loop) ? loop : 'website',
        ...(typeof raw.parent === 'string' && { parent: raw.parent }),
      };
    } catch {
      return { loop: 'website' };
    }
  }

  /** Where this project's personal loops live: beside it, in its home (never the developer's). */
  loopOptions(): ListLoopsOptions {
    return { personal: personalLoopsDir(dirname(this.dir)) };
  }

  /** The loop this project runs in, and a note when the one it names isn't installed. */
  loop(): { loop: Loop; note?: string } {
    return loopFor(this.info(), this.loopOptions());
  }

  /** Facts and references for this project, kept in its brain. */
  notes(): Item[] {
    return this.readItems(NOTES).filter((n) => n.status !== 'dropped');
  }

  addNote(input: { text: string; source?: string; meetingId?: string }): Item {
    const item: Item = {
      id: shortId('note'),
      status: 'todo',
      text: input.text,
      attrs: compact({ source: input.source, mtg: input.meetingId }),
    };
    this.appendItem(NOTES, '# Notes for this project', item);
    this.trace?.emit('memory.saved', {
      memory_id: item.id,
      text: item.text,
      evidence: input.source ?? '',
    });
    return item;
  }

  // ── preferences & memory ───────────────────────────────────────────────────────────────

  memories(): Item[] {
    return this.readItems('memory.md').filter((m) => m.status !== 'dropped');
  }

  addMemory(input: {
    text: string;
    evidence: string;
    key?: string;
    value?: string;
    meetingId?: string;
  }): Item {
    const item: Item = {
      id: shortId('mem'),
      status: 'todo',
      text: input.text,
      attrs: compact({
        key: input.key,
        value: input.value,
        evidence: input.evidence,
        mtg: input.meetingId,
      }),
    };
    this.appendItem('memory.md', '# What I have learned about working with you', item);
    this.trace?.emit('memory.saved', {
      memory_id: item.id,
      text: item.text,
      evidence: input.evidence,
    });
    return item;
  }

  /**
   * Resolves preferences: explicit user setting > learned in this project > learned for every
   * project > the project kind's defaults > shipped default. Learned entries count only with
   * a key and value.
   * Keys are dotted paths, e.g. `meeting.lengthMinutes`.
   */
  preferences(): Record<string, unknown> {
    const defaults = JSON.parse(readFileSync(DEFAULTS_FILE, 'utf8')) as Record<string, unknown>;
    // shipped default < the loop's default < learned memory < explicit setting
    const resolved = { ...flatten(defaults), ...flatten(this.loop().loop.defaults) };
    // Learned in any project and meant for all of them, then learned in this one.
    for (const m of sharedMemories(dirname(this.dir))) {
      if (m.attrs.key && m.attrs.value !== undefined) resolved[m.attrs.key] = coerce(m.attrs.value);
    }
    for (const m of this.memories()) {
      if (m.attrs.key && m.attrs.value !== undefined) resolved[m.attrs.key] = coerce(m.attrs.value);
    }
    if (existsSync(this.path('preferences.json'))) {
      Object.assign(resolved, flatten(JSON.parse(this.read('preferences.json'))));
    }
    return resolved;
  }

  // ── locking ────────────────────────────────────────────────────────────────────────────

  private depth = 0;

  /**
   * Serializes read-modify-write across processes (a meeting in one terminal and `inloop build`
   * in another). It's a lock directory: mkdir is atomic, and a lock older than 10s is treated
   * as stale. Re-entrant within one call chain.
   */
  private locked<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    const lock = this.path('.inloop/store.lock');
    mkdirSync(dirname(lock), { recursive: true });
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        mkdirSync(lock);
        break;
      } catch {
        try {
          if (Date.now() - statSync(lock).mtimeMs > 10_000)
            rmSync(lock, { recursive: true, force: true });
        } catch {
          // Released between the failed mkdir and the stat; just retry.
        }
        if (Date.now() > deadline) throw new Error('project files are locked by another process');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    this.depth++;
    try {
      return fn();
    } finally {
      this.depth--;
      rmSync(lock, { recursive: true, force: true });
    }
  }

  // ── file helpers ───────────────────────────────────────────────────────────────────────

  read(file: string): string {
    const p = this.path(file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }

  /** Atomic: write a temp file then rename, so readers never see a half-written file. */
  write(file: string, content: string): void {
    const p = this.path(file);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, content);
    renameSync(tmp, p);
  }

  private readItems(file: string): Item[] {
    return this.read(file)
      .split('\n')
      .map(parseItem)
      .filter((i): i is Item => Boolean(i));
  }

  private appendItem(file: string, heading: string, item: Item): void {
    this.locked(() => {
      const current = this.read(file).trimEnd() || heading;
      this.write(file, `${current}\n${current === heading ? '\n' : ''}${formatItem(item)}\n`);
    });
  }

  private updateItem(file: string, id: string, fn: (item: Item) => void): void {
    this.locked(() => {
      let found = false;
      const lines = this.read(file)
        .split('\n')
        .map((line) => {
          const item = parseItem(line);
          if (!item || item.id !== id) return line;
          found = true;
          fn(item);
          return formatItem(item);
        });
      if (!found) throw new Error(`no ${id} in ${file}`);
      this.write(file, lines.join('\n'));
    });
  }
}

/** Agents often write "Phase 1: Draft"; numbering is positional, so keep just "Draft". */
const phaseTitle = (t: string) => t.trim().replace(/^phase\s*\d+\s*[:.-]\s*/i, '') || t.trim();
/** Free text must not contain markdown headings, or it would split plan.md into new sections. */
const flatText = (t: string) => t.replace(/^\s*#+\s*/gm, '').trim();
const sameTitle = (a: string, b: string) =>
  phaseTitle(a).toLowerCase() === phaseTitle(b).toLowerCase();

function compact(o: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>;
}

function flatten(o: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v))
      Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = v;
  }
  return out;
}

function coerce(v: string): unknown {
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  return v;
}
