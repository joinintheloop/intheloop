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
import {
  CHARTER,
  type Charter,
  filledParts,
  formatCharter,
  mergeCharter,
  parseCharter,
} from './charter.js';
import { authorIn } from './git.js';
import { formatItem, type Item, type ItemStatus, parseItem } from './items.js';
import { type ListLoopsOptions, LOOP_ID, type Loop, loopFor, personalLoopsDir } from './loops.js';
import { DEFAULT_MODE, isMode, type Mode } from './modes.js';
import { findTask, formatPlan, type Plan, parsePlan } from './plan.js';
import {
  type Involve,
  isInvolve,
  isRole,
  isStep,
  ROLE_INFO,
  type Role,
  type RoleSetting,
  resolveRole,
  roleForMode,
  type Step,
} from './roles.js';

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
  'loop.md',
  'standard.md',
  'charter.md',
] as const;

/** This project's own loop: how it runs, agreed with the person in a meeting (ADR-034). */
export const OWN_LOOP = 'loop.md';
/** Caps on what reaches every prompt from `loop.md`, like a loop's own text (ADR-024). */
export const OWN_LOOP_CAPS = { between: 1200, meetings: 800, file: 2400 } as const;
/** The project's standard: what good looks like, agreed aloud in the first meeting (ADR-042). */
export const STANDARD = 'standard.md';
/** Caps on what reaches every prompt from `standard.md`. */
export const STANDARD_CAPS = { good: 600, know: 500, done: 500, file: 1900 } as const;
/** Where a project's mode came from: said by the person, the loop's default, or the app's. */
export type ModeSource = 'set' | 'loop' | 'default';
/** What the person wrote when they started, kept in `project.json`. */
export const DESCRIPTION_MAX = 2000;

/**
 * Where a loop came from, when it wasn't started from a blank sheet: one `startedFrom` in
 * `project.json`, told apart by `kind` (ADDITIVE). A starting point copied from GitHub (ADR-065)
 * has no `kind` (it came first) and carries its repo and commit; past work with Claude
 * (ADR-064) is `{ kind: 'past-work', folder, at }`, the person's folder named and never written;
 * an idea Claude suggested is `{ kind: 'idea', at }`.
 */
export type PastOrigin =
  | {
      kind: 'past-work';
      folder?: string;
      /**
       * Started from a folder picked in the New loop sheet (ADR-146): the folder's name, never
       * its path (this file travels in a shared loop), and what the first meeting should cover.
       */
      via?: 'folder';
      name?: string;
      agenda?: string[];
      at?: string;
    }
  | { kind: 'idea'; at?: string };
export type Origin = ({ kind: 'starting-point' } & StartedFrom) | PastOrigin;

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
  /** A catch-up on work done on another Mac, in a shared loop (ADR-091). Absent: regular. */
  kind: z.enum(['regular', 'catch-up']).optional(),
  /** A first meeting Claude dropped out of before there was a plan: the next one starts it again. */
  kickoff_unfinished: z.boolean().optional(),
  /** Cut off by a force-quit, and its notes aren't saved with a build owed yet: tried each start. */
  notes_unsaved: z.boolean().optional(),
  /** While in progress: the process running it, so a hard-quit one can be told from a live one. */
  pid: z.number().int().optional(),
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

/** A loop that began as a starting point (ADR-065), as `project.json` records it. */
export interface StartedFrom {
  repo: string;
  /** The commit it was copied from (a shipped one: its content hash). */
  sha: string;
  tier: 'featured' | 'link';
  name?: string;
  license?: string;
  at?: string;
  suggests: { role?: Role; step?: Step; involve?: Involve };
}

/** Item files whose new items say who added them, in a shared loop (ADR-091). */
const AUTHORED = new Set(['feedback.md', 'decisions.md', 'questions.md', NOTES]);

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
      // An empty note clears it.
      if (note !== undefined) task.attrs.note = note;
      this.write('plan.md', formatPlan(plan));
      this.trace?.emit('task.status', { task_id: taskId, from, to });
      return task;
    });
  }

  /** Sets one attribute on a task (e.g. its receipt), keeping everything else. */
  setTaskAttr(taskId: string, key: string, value: string): void {
    this.locked(() => {
      const plan = this.readPlan();
      this.mustFindTask(plan, taskId).attrs[key] = value;
      this.write('plan.md', formatPlan(plan));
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
    /** Earlier feedback this changes: the person changed their mind, so those stop standing. */
    replaces?: string[];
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
        date: new Date().toISOString().slice(0, 10),
      }),
    };
    this.appendItem('feedback.md', '# Feedback', item);
    for (const old of input.replaces ?? []) {
      try {
        this.replaceFeedback(old, item.id);
      } catch {
        // A stale or mistyped id shouldn't lose the new feedback.
      }
    }
    this.trace?.emit('feedback.captured', {
      feedback_id: item.id,
      text: item.text,
      ...(input.lineId && { line_id: input.lineId }),
      ...(input.target && { target: input.target }),
    });
    return item;
  }

  /**
   * Feedback that still stands (ADR-058): everything the person said about the work, done or not,
   * until they drop it or later feedback replaces it. Oldest first, so where two disagree the
   * later one wins. The builder checks every later version against these.
   */
  standingFeedback(): Item[] {
    return this.feedback().filter((f) => f.status !== 'dropped' && !f.attrs.replaced_by);
  }

  /** Marks `oldId` as replaced by the later `newId`; it no longer stands. */
  replaceFeedback(oldId: string, newId: string): void {
    const all = this.feedback();
    const from = all.findIndex((f) => f.id === oldId);
    const to = all.findIndex((f) => f.id === newId);
    if (from < 0) throw new Error(`no feedback ${oldId}`);
    if (to < 0) throw new Error(`no feedback ${newId}`);
    if (to <= from) throw new Error(`${newId} is not later than ${oldId}, so it can't replace it`);
    this.updateItem('feedback.md', oldId, (it) => {
      it.attrs.replaced_by = newId;
    });
    this.trace?.emit('feedback.replaced', { feedback_id: oldId, by: newId });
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

  /**
   * `extra`: more attributes, e.g. a background worker's answer and where it came from
   * (ADR-093), which is Claude's, never the person's.
   */
  addQuestion(text: string, from: string, extra: Record<string, string> = {}): Item {
    const item: Item = { id: shortId('q'), status: 'todo', text, attrs: { from, ...extra } };
    this.appendItem('questions.md', '# Open questions', item);
    this.trace?.emit('question.queued', { question_id: item.id, text });
    return item;
  }

  /**
   * `via`: where the person answered when it wasn't a meeting (e.g. 'phone', between meetings).
   * The answer is the person's own words, kept as they wrote them.
   */
  answerQuestion(id: string, answer: string, via?: string): void {
    const who = authorIn(this.dir);
    this.updateItem('questions.md', id, (it) => {
      it.status = 'done';
      it.attrs.answer = answer;
      if (who) it.attrs.answered_by = who;
      if (via) {
        it.attrs.via = via;
        it.attrs.date = new Date().toISOString().slice(0, 10);
      }
    });
  }

  /** Undoes an answer that couldn't be saved, so it can be given again. */
  reopenQuestion(id: string): void {
    this.updateItem('questions.md', id, (it) => {
      it.status = 'todo';
      delete it.attrs.answer;
      delete it.attrs.answered_by;
      delete it.attrs.via;
      delete it.attrs.date;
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

  /** Whether the next meeting is still the first one: none held, or none that got to a plan. */
  kickoffPending(): boolean {
    return !this.meetings().some((m) => m.status === 'held' && !m.kickoff_unfinished);
  }

  lastHeldMeeting(): Meeting | undefined {
    return this.meetings()
      .filter((m) => m.status === 'held')
      .at(-1);
  }

  // ── which loop, its parent, its notes (ADR-017, ADR-024) ──────────────────────────────

  /** `project.json`: the project's loop, what the person wrote when they started, how Claude
   * works on it (the mode, ADR-042), and for a sub-project its parent. Older projects wrote
   * `kind` instead of `loop`, or nothing at all: those are websites with no parent, no
   * description, and the loop's mode. */
  info(): {
    loop: string;
    parent?: string;
    description?: string;
    mode?: Mode;
    role?: Role;
    step?: Step;
    involve?: Involve;
  } {
    try {
      const raw = this.rawInfo();
      const loop = typeof raw.loop === 'string' ? raw.loop : raw.kind;
      const description =
        typeof raw.description === 'string' ? raw.description.trim().slice(0, DESCRIPTION_MAX) : '';
      // A hand-edited value that isn't an id would otherwise reach prompts as it is.
      return {
        loop: typeof loop === 'string' && LOOP_ID.test(loop) ? loop : 'website',
        ...(typeof raw.parent === 'string' && { parent: raw.parent }),
        ...(description && { description }),
        ...(isMode(raw.mode) && { mode: raw.mode }),
        ...(isRole(raw.role) && { role: raw.role }),
        ...(isStep(raw.step) && { step: raw.step }),
        ...(isInvolve(raw.involve) && { involve: raw.involve }),
      };
    } catch {
      return { loop: 'website' };
    }
  }

  private rawInfo(): Record<string, unknown> {
    const raw = JSON.parse(this.read('project.json') || '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  }

  /**
   * How Claude works on this project (ADR-042): what the person said (`set_mode`), else the
   * loop's default, else the app's. Never learned from memory: the person always knows which
   * mode they're in, because only their words change it.
   */
  mode(): { mode: Mode; source: ModeSource } {
    const set = this.info().mode;
    if (set) return { mode: set, source: 'set' };
    const defaults = this.loop().loop.defaults;
    const suggested = this.startedFrom()?.suggests.role ?? defaults.role;
    const fromLoop = suggested ? ROLE_INFO[suggested].mode : defaults.mode;
    return fromLoop
      ? { mode: fromLoop, source: 'loop' }
      : { mode: DEFAULT_MODE, source: 'default' };
  }

  /**
   * The role Claude plays in this loop, how far it goes before checking in, and what the person
   * decides (ADR-055). A layer over the mode: an older project with only a mode plays that mode's
   * role, and a role always sets its mode.
   */
  role(): RoleSetting {
    const info = this.info();
    const d = this.loop().loop.defaults;
    // A starting point's suggestion sits over its loop's, under anything the person chose.
    const s = this.startedFrom()?.suggests ?? {};
    // A suggested role brings its own step and say unless the starting point gave them too.
    const base: { role?: Role; step?: Step; involve?: Involve } = s.role ? { role: s.role } : d;
    const step = s.step ?? base.step;
    const involve = s.involve ?? base.involve;
    return resolveRole(info, {
      ...(base.role && { role: base.role }),
      ...(step && { step }),
      ...(involve && { involve }),
      ...(d.mode && { mode: d.mode }),
    });
  }

  /**
   * Where this loop was copied from, when it began as a starting point (ADR-065): the repo and
   * commit, its tier and license, and the role it suggests. Kept in `project.json`; ADDITIVE.
   */
  startedFrom(): StartedFrom | undefined {
    let raw: unknown;
    try {
      raw = this.rawInfo().startedFrom;
    } catch {
      return undefined;
    }
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    // Past work and ideas share the field (ADR-064); only a starting point has a repo.
    if (r.kind !== undefined && r.kind !== 'starting-point') return undefined;
    const repo =
      typeof r.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r.repo) ? r.repo : undefined;
    const sha = typeof r.sha === 'string' && /^[0-9a-f]{40,64}$/.test(r.sha) ? r.sha : undefined;
    if (!repo || !sha) return undefined;
    const sg = (r.suggests ?? {}) as Record<string, unknown>;
    return {
      repo,
      sha,
      tier: r.tier === 'featured' ? 'featured' : 'link',
      ...(typeof r.name === 'string' && { name: r.name.slice(0, 40) }),
      ...(typeof r.license === 'string' && { license: r.license.slice(0, 40) }),
      ...(typeof r.at === 'string' && { at: r.at.slice(0, 40) }),
      suggests: {
        ...(isRole(sg.role) && { role: sg.role }),
        ...(isStep(sg.step) && { step: sg.step }),
        ...(isInvolve(sg.involve) && { involve: sg.involve }),
      },
    };
  }

  /**
   * Where the loop came from, whatever it was: a starting point, past work or an idea (see
   * `Origin`). Undefined for a loop started from a blank sheet.
   */
  origin(): Origin | undefined {
    const sp = this.startedFrom();
    if (sp) return { kind: 'starting-point', ...sp };
    let raw: unknown;
    try {
      raw = this.rawInfo().startedFrom;
    } catch {
      return undefined;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    const at = typeof r.at === 'string' ? { at: r.at.slice(0, 40) } : {};
    if (r.kind === 'idea') return { kind: 'idea', ...at };
    if (r.kind === 'past-work')
      return {
        kind: 'past-work',
        ...(typeof r.folder === 'string' &&
          r.folder.startsWith('/') && { folder: r.folder.slice(0, 500) }),
        ...(r.via === 'folder' &&
          typeof r.name === 'string' && {
            via: 'folder' as const,
            name: r.name.replace(/\s+/g, ' ').slice(0, 120),
            agenda: (Array.isArray(r.agenda) ? r.agenda : [])
              .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
              .map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 120))
              .slice(0, 5),
          }),
        ...at,
      };
    return undefined;
  }

  /**
   * Sets any of the role, step size and involvement in `project.json`, keeping everything else.
   * A role also sets its mode, so everything that reads the mode follows. `quote` is what the
   * person said (the host's `set_role` checks it) or how they changed it in the app.
   */
  setRole(input: {
    role?: Role;
    step?: Step;
    involve?: Involve;
    quote: string;
    via?: 'meeting' | 'app';
    lineId?: string;
    meetingId?: string;
  }): { from: RoleSetting; to: RoleSetting } {
    if (input.role !== undefined && !isRole(input.role))
      throw new Error(`no role "${String(input.role)}"`);
    if (input.step !== undefined && !isStep(input.step))
      throw new Error(`no step size "${String(input.step)}"`);
    if (input.involve !== undefined && !isInvolve(input.involve))
      throw new Error(`no involvement "${String(input.involve)}"`);
    if (!input.role && !input.step && !input.involve)
      throw new Error('say which: the role, the step size or what they decide');
    return this.locked(() => {
      const from = this.role();
      const fromMode = this.mode().mode;
      const raw = this.rawInfoOrThrow('changing the role');
      const next: Record<string, unknown> = { ...raw };
      if (input.role) {
        next.role = input.role;
        next.mode = ROLE_INFO[input.role].mode;
        // A new role brings its own step size and involvement, unless the person set those
        // themselves in this same change.
        if (input.role !== from.role) {
          if (!input.step) delete next.step;
          if (!input.involve) delete next.involve;
        }
      }
      if (input.step) next.step = input.step;
      if (input.involve) next.involve = input.involve;
      this.write('project.json', `${JSON.stringify(next, null, 2)}\n`);
      const to = this.role();
      const where = {
        ...(input.lineId && { line_id: input.lineId }),
        ...(input.meetingId && { meeting_id: input.meetingId }),
      };
      this.trace?.emit('role.set', {
        from: { role: from.role, step: from.step, involve: from.involve },
        to: { role: to.role, step: to.step, involve: to.involve },
        quote: input.quote.slice(0, 300),
        via: input.via ?? 'meeting',
        ...where,
      });
      const toMode = this.mode().mode;
      if (toMode !== fromMode)
        this.trace?.emit('mode.set', {
          from: fromMode,
          to: toMode,
          quote: input.quote.slice(0, 300),
          ...where,
        });
      return { from, to };
    });
  }

  /**
   * Developer settings for this loop (ADR-097), in `project.json` `dev`: whether it's a test loop
   * (synthetic: nothing real in it), and which host runs its meetings. Only a test loop may have a
   * third-party host, so the free-tier Gemini key never sees a real loop. ADDITIVE.
   */
  dev(): { testLoop: boolean; hostProvider?: string; hostModel?: string } {
    try {
      const d = this.rawInfo().dev as Record<string, unknown> | undefined;
      if (!d || typeof d !== 'object') return { testLoop: false };
      const word = (v: unknown) =>
        typeof v === 'string' && /^[a-z0-9][a-z0-9.-]{0,60}$/.test(v) ? v : undefined;
      const hostProvider = word(d.hostProvider);
      const hostModel = word(d.hostModel);
      return {
        testLoop: d.testLoop === true,
        ...(hostProvider && { hostProvider }),
        ...(hostModel && { hostModel }),
      };
    } catch {
      return { testLoop: false };
    }
  }

  /** Changes the loop's developer settings, keeping the rest of `project.json`. */
  setDev(patch: { testLoop?: boolean; hostProvider?: string | null; hostModel?: string | null }) {
    this.locked(() => {
      const raw = this.rawInfoOrThrow('changing its developer settings');
      const dev = { ...((raw.dev as Record<string, unknown>) ?? {}) };
      if (patch.testLoop !== undefined) dev.testLoop = patch.testLoop;
      for (const k of ['hostProvider', 'hostModel'] as const) {
        if (patch[k] === null) delete dev[k];
        else if (patch[k] !== undefined) dev[k] = patch[k];
      }
      this.write('project.json', `${JSON.stringify({ ...raw, dev }, null, 2)}\n`);
    });
  }

  /** Its parent was deleted (ADR-145): it stands on its own, and says nothing else changed. */
  clearParent(parent: string): void {
    this.locked(() => {
      const { parent: was, ...rest } = this.rawInfoOrThrow('changing its parent');
      if (was === parent) this.write('project.json', `${JSON.stringify(rest, null, 2)}\n`);
    });
  }

  private rawInfoOrThrow(doing: string): Record<string, unknown> {
    try {
      return this.rawInfo();
    } catch {
      throw new Error(`project.json is not valid JSON; fix it before ${doing}`);
    }
  }

  /**
   * Sets the mode in `project.json`, keeping everything else there. `quote` is what the person
   * said; the host's `set_mode` checks they said it before calling this.
   */
  setMode(input: { mode: Mode; quote: string; lineId?: string; meetingId?: string }): {
    from: Mode;
    to: Mode;
  } {
    if (!isMode(input.mode)) throw new Error(`no mode "${String(input.mode)}"`);
    return this.locked(() => {
      const from = this.mode().mode;
      let raw: Record<string, unknown>;
      try {
        raw = this.rawInfo();
      } catch {
        throw new Error('project.json is not valid JSON; fix it before changing the mode');
      }
      // The role follows: one that plays this mode stays (an intern and an employee both
      // report), anything else becomes this mode's role, with its own step size and involvement.
      const role = this.role();
      const next: Record<string, unknown> = { ...raw, mode: input.mode };
      if (ROLE_INFO[role.role].mode !== input.mode) {
        next.role = roleForMode(input.mode);
        delete next.step;
        delete next.involve;
      }
      this.write('project.json', `${JSON.stringify(next, null, 2)}\n`);
      this.trace?.emit('mode.set', {
        from,
        to: input.mode,
        quote: input.quote.slice(0, 300),
        ...(input.lineId && { line_id: input.lineId }),
        ...(input.meetingId && { meeting_id: input.meetingId }),
      });
      return { from, to: input.mode };
    });
  }

  /** Where this project's personal loops live: beside it, in its home (never the developer's). */
  loopOptions(): ListLoopsOptions {
    return { personal: personalLoopsDir(dirname(this.dir)) };
  }

  /** The loop this project runs in, and a note when the one it names isn't installed. */
  loop(): { loop: Loop; note?: string } {
    return loopFor(this.info(), this.loopOptions());
  }

  /**
   * This project's own loop (`loop.md`): what Claude makes between meetings and what a good
   * meeting looks like, as agreed with the person. Empty until a meeting saves it. It reaches the
   * host, the planner and the builder as guidance, never permission: it's capped, and angle
   * brackets are swapped so it can't close or fake a prompt's own blocks (ADR-024, ADR-034).
   */
  ownLoop(): string {
    const text = this.read(OWN_LOOP).trim();
    if (!/^##\s/m.test(text)) return ''; // only the heading, or nothing
    return text.slice(0, OWN_LOOP_CAPS.file).replace(/</g, '‹').replace(/>/g, '›');
  }

  /** Writes `loop.md` whole. The host's `save_loop` is the only caller; the builder can't write it. */
  saveOwnLoop(input: { between: string; meetings: string; meetingId?: string }): void {
    const between = flatText(input.between).slice(0, OWN_LOOP_CAPS.between);
    const meetings = flatText(input.meetings).slice(0, OWN_LOOP_CAPS.meetings);
    if (!between && !meetings) throw new Error('say what Claude makes or how meetings go');
    this.locked(() => {
      this.write(
        OWN_LOOP,
        [
          '# How this project runs',
          '',
          `Agreed with the person${input.meetingId ? ` in ${input.meetingId}` : ''}. Claude follows it between meetings and in them; change it in any meeting.`,
          '',
          '## Between meetings',
          between || '(not agreed yet)',
          '',
          '## In meetings',
          meetings || '(not agreed yet)',
          '',
        ].join('\n'),
      );
    });
    this.trace?.emit('loop.saved', {
      between: between.length,
      meetings: meetings.length,
      ...(input.meetingId && { meeting_id: input.meetingId }),
    });
  }

  /**
   * This project's standard (`standard.md`): what good looks like, how we'll know, and what
   * done means, drafted aloud with the person (ADR-042). Empty until a meeting saves it. Like
   * `loop.md`, it reaches every model as capped guidance with angle brackets swapped.
   */
  standard(): string {
    const text = this.read(STANDARD).trim();
    if (!/^##\s/m.test(text)) return '';
    return text.slice(0, STANDARD_CAPS.file).replace(/</g, '‹').replace(/>/g, '›');
  }

  /** Writes `standard.md` whole. The host's `save_standard` is the only caller. */
  saveStandard(input: { good: string; know: string; done: string; meetingId?: string }): void {
    const good = flatText(input.good).slice(0, STANDARD_CAPS.good);
    const know = flatText(input.know).slice(0, STANDARD_CAPS.know);
    const done = flatText(input.done).slice(0, STANDARD_CAPS.done);
    if (!good && !done) throw new Error('say what good looks like, or what done means');
    this.locked(() => {
      this.write(
        STANDARD,
        [
          '# The standard',
          '',
          `Agreed with the person${input.meetingId ? ` in ${input.meetingId}` : ''}. Claude holds the work to it, and nothing is called done without a receipt; change it in any meeting.`,
          '',
          '## What good looks like',
          good || '(not agreed yet)',
          '',
          '## How we’ll know',
          know || '(not agreed yet)',
          '',
          '## Done means',
          done || '(not agreed yet)',
          '',
        ].join('\n'),
      );
    });
    this.trace?.emit('standard.saved', {
      good: good.length,
      know: know.length,
      done: done.length,
      ...(input.meetingId && { meeting_id: input.meetingId }),
    });
  }

  // ── the loop charter (ADR-055) ──────────────────────────────────────────────────────────

  /** The loop charter (`charter.md`), part by part; empty parts are left out. */
  charter(): Charter {
    return parseCharter(this.read(CHARTER));
  }

  /**
   * Lays `patch` over the charter and writes it whole: a part given replaces it, an empty string
   * clears it, a part left out stays. The host's `save_charter` and the person's own edits in the
   * app are the only writers; the builder can't write it (it's outside `site/`).
   */
  saveCharter(
    patch: Charter,
    input: {
      by: 'host' | 'person' | 'past-work';
      meetingId?: string;
      lineId?: string;
      /** The charter's line under its title: a draft's "Drafted from …, check it" (ADR-064). */
      note?: string;
    } = { by: 'host' },
  ): Charter {
    return this.locked(() => {
      const next = mergeCharter(this.charter(), patch);
      this.write(CHARTER, formatCharter(next, input.note));
      this.trace?.emit('charter.saved', {
        changed: Object.keys(patch).filter((k) => patch[k as keyof Charter] !== undefined),
        filled: filledParts(next),
        by: input.by,
        ...(input.meetingId && { meeting_id: input.meetingId }),
        ...(input.lineId && { line_id: input.lineId }),
      });
      return next;
    });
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
    /** "dont": something they don't want Claude to do (ADR-032). */
    kind?: 'do' | 'dont';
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
        kind: input.kind === 'dont' ? 'dont' : undefined,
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

  /** Stops using one of this project's memories (the old line is kept, marked dropped). */
  forgetMemory(id: string): Item | undefined {
    const m = this.memories().find((x) => x.id === id);
    if (!m) return undefined;
    this.updateItem('memory.md', id, (it) => {
      it.status = 'dropped';
    });
    return m;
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
    // The loop's mode isn't a preference: it's resolved by mode(), and only the person changes it.
    const { mode: _mode, ...loopDefaults } = this.loop().loop.defaults;
    const resolved = { ...flatten(defaults), ...flatten(loopDefaults) };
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
   * as stale. Re-entrant within one call chain. Public for a change that has to read, decide and
   * write in one step (a booking, ADR-145).
   */
  locked<T>(fn: () => T): T {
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
    // A shared loop (ADR-091): each decision, piece of feedback, question and note says who.
    const who = AUTHORED.has(file) && !item.attrs.who ? authorIn(this.dir) : undefined;
    if (who) item.attrs.who = who;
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
