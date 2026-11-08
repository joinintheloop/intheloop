import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { inloopHome } from '../config.js';
import { PACKAGE_ROOT } from '../version.js';
import { MODES } from './modes.js';
import { INVOLVES, ROLES, STEPS } from './roles.js';

/**
 * A loop is one way of working with In the Loop: plan an event, start a business, coach towards
 * a goal. The rhythm is always the same (meet, work in between, show the work, decide); a loop
 * sets the first meeting's questions, what Claude makes between meetings, how later meetings run,
 * and the meeting defaults (ADR-017, ADR-024).
 *
 * A loop is a folder: `loop.json` (the manifest), `builder.md` (between meetings), and optionally
 * `host.md` (how to run the meetings after the first) and `example/` (a sample project). A single
 * `<id>.json` with an inline `builder` still loads, so a personal loop can be one file.
 *
 * Loops come from the app (`templates/loops/`) and from the person (`~/InTheLoop/loops/`); a
 * personal loop with a shipped id replaces it.
 *
 * The contract: a loop changes what Claude makes and how meetings run; it can't change which
 * tools Claude has or where it can write. Nothing in `src/core/guards/` reads a loop, a loop's
 * text reaches the models as guidance (labelled so, and capped), and a loop brings no skills:
 * Claude Code skills can declare hooks and run commands, which would break the contract.
 */

export const SHIPPED_LOOPS_DIR = join(PACKAGE_ROOT, 'templates', 'loops');
export const personalLoopsDir = (home = inloopHome()): string => join(home, 'loops');

/** Caps, so a loop can't crowd the plan and the brain out of a prompt. */
export const LOOP_CAPS = { label: 40, blurb: 160, builder: 4000, host: 2000, author: 60 } as const;

/** A loop id (and a project's `loop` field): lowercase, digits and dashes. */
export const LOOP_ID = /^[a-z][a-z0-9-]{1,30}$/;
const ID = LOOP_ID;

/**
 * The loop a project runs in when nobody picked one: no template, and the first meeting agrees
 * the project's own loop with the person (ADR-034). Older projects with no loop at all are
 * still websites (`ProjectStore.info`).
 */
export const OPEN_LOOP = 'open';

/** Segment ids the first meeting uses itself, so a loop's questions can't take them. */
export const FIRST_MEETING_SEGMENTS = [
  'opening',
  'mode',
  'standard',
  'how-we-work',
  'plan',
] as const;

/**
 * Segments the kickoff adds to every first meeting (ADR-055). A loop question with one of these
 * ids is dropped from the kickoff rather than refusing the loop, so a personal loop written
 * before them still loads.
 */
export const KICKOFF_SEGMENTS = ['role', 'step', 'goals', 'look', 'details'] as const;

/**
 * The preferences a loop may set. Every field reaches a prompt (the host's and the planner's
 * context list them all), so each is bounded and nothing else is accepted.
 */
export const LoopDefaultsSchema = z
  .object({
    /** How Claude works with the person in this loop, until they say otherwise (ADR-042). */
    mode: z.enum(MODES).optional(),
    /**
     * The role Claude plays, how far it goes before checking in and what the person decides,
     * suggested in the kickoff (ADR-055). A role sets its mode, so `mode` is only needed alone.
     */
    role: z.enum(ROLES).optional(),
    step: z.enum(STEPS).optional(),
    involve: z.enum(INVOLVES).optional(),
    meeting: z
      .object({
        lengthMinutes: z.number().int().min(5).max(180).optional(),
        frequency: z.string().min(1).max(40).optional(),
        focus: z.string().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
    presenter: z
      .object({
        style: z.string().min(1).max(200).optional(),
        maxSentencesPerTurn: z.number().int().min(1).max(6).optional(),
        slides: z.string().min(1).max(120).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** One answer on a loop question's card (ADR-103). Bounded: each reaches a prompt and a card. */
export const LoopQuestionOptionSchema = z
  .object({
    id: z.string().regex(ID),
    label: z.string().min(1).max(40),
    detail: z.string().min(1).max(90).optional(),
    /** Picking it sets how often the loop meets, in plain words ("weekly", "twice a week"). */
    frequency: z.string().min(1).max(40).optional(),
  })
  .strict();
export type LoopQuestionOption = z.infer<typeof LoopQuestionOptionSchema>;
export type LoopQuestion = Loop['firstMeeting']['questions'][number];

export const LoopManifestSchema = z
  .object({
    id: z.string().regex(ID),
    label: z.string().min(1).max(LOOP_CAPS.label),
    blurb: z.string().min(1).max(LOOP_CAPS.blurb),
    /** Who wrote it, shown as "by …" in the picker. Shipped loops have none. */
    author: z.string().min(1).max(LOOP_CAPS.author).optional(),
    tags: z.array(z.string().regex(ID)).max(8).default([]),
    /**
     * How its card reads in the new-loop gallery (ADR-055, Oct 31): a one-line promise, and what
     * the person has after the first meeting. Without them the card shows the blurb.
     */
    card: z
      .object({
        promise: z.string().min(1).max(70).optional(),
        after: z.string().min(1).max(80).optional(),
      })
      .strict()
      .optional(),
    /** Preferences for this loop, laid over the shipped defaults. */
    defaults: LoopDefaultsSchema.default({}),
    firstMeeting: z.object({
      opening: z.string().min(1).max(600),
      /**
       * The first meeting's first words, said by the app the moment it starts (ADR-105): how this
       * loop works, in one spoken sentence, in the first person ("Here's how this works: we meet,
       * I build in between, …"). No question: the app adds `firstQuestion`, or the host goes on
       * from what the person wrote when they started.
       */
      welcome: z.string().min(1).max(240).optional(),
      /** The kickoff's first question, spoken: "What are we building?" (ADR-105). */
      firstQuestion: z.string().min(1).max(120).optional(),
      /**
       * The kickoff's look question, spoken, for a loop where the look always matters ("Name two
       * or three sites you love the look of…"). Without it the host asks about the look only if
       * it fits (ADR-105).
       */
      lookQuestion: z.string().min(1).max(160).optional(),
      questions: z
        .array(
          z.object({
            // The first meeting's own segments (opening, how-we-work, plan).
            id: z
              .string()
              .regex(ID)
              .refine((id) => !(FIRST_MEETING_SEGMENTS as readonly string[]).includes(id), {
                message: `${FIRST_MEETING_SEGMENTS.map((s) => `"${s}"`).join(', ')} are taken by the first meeting itself`,
              }),
            title: z.string().min(1).max(60),
            ask: z.string().min(1).max(300),
            /**
             * Pick-one answers (ADR-103): the question becomes a decision card in the kickoff,
             * and the pick is saved as a note the builder and later meetings read. An option
             * with `frequency` also sets how often the loop meets (the `meeting.frequency`
             * preference), so a "how often should we check in?" card sets the cadence.
             */
            options: z
              .array(LoopQuestionOptionSchema)
              .min(2)
              .max(5)
              .refine((o) => new Set(o.map((x) => x.id)).size === o.length, {
                message: 'option ids must differ',
              })
              .optional(),
          }),
        )
        .min(1)
        .max(6),
      /**
       * The kickoff's moodboard prompt: what to ask about the look, e.g. "Two or three logos you
       * love, and one you can't stand" (ADR-055).
       */
      moodboard: z.string().min(1).max(200).optional(),
      /** The first thing Claude makes after the kickoff, in the person's words. */
      deliverable: z.string().min(1).max(200).optional(),
    }),
    /** What the builder makes between meetings. In a folder loop this is `builder.md` instead. */
    builder: z.string().min(1).max(LOOP_CAPS.builder).optional(),
    /** How to run the meetings after the first. In a folder loop this is `host.md` instead. */
    host: z.string().min(1).max(LOOP_CAPS.host).optional(),
  })
  .strict();

export const LoopSchema = LoopManifestSchema.extend({
  builder: z.string().min(1).max(LOOP_CAPS.builder),
  /** The folder the loop was read from (none for a single-file loop). */
  dir: z.string().optional(),
  /** Where it came from. */
  source: z.enum(['shipped', 'personal']).default('shipped'),
});
export type Loop = z.infer<typeof LoopSchema>;

/**
 * Reads a loop's file as text. The file must be a regular file, not a symlink, and small:
 * a loop in someone's folder must not be able to point `builder.md` at a private key and have
 * it read into a prompt, nor hand the loader a huge file.
 */
function readLoopFile(file: string, maxBytes: number): string {
  const st = lstatSync(file);
  if (st.isSymbolicLink()) throw new Error(`${file}: a loop's files can't be symlinks`);
  if (!st.isFile()) throw new Error(`${file}: not a file`);
  if (st.size > maxBytes)
    throw new Error(`${file}: too big (${st.size} bytes; at most ${maxBytes})`);
  return readFileSync(file, 'utf8');
}
const MANIFEST_MAX_BYTES = 16_384;

/** Reads one loop: a folder with `loop.json`, or a single `.json` file. Throws when it's invalid. */
export function readLoop(path: string, source: Loop['source'] = 'shipped'): Loop {
  const isDir = statSync(path).isDirectory();
  const manifestPath = isDir ? join(path, 'loop.json') : path;
  if (!existsSync(manifestPath)) throw new Error(`${path}: no loop.json`);
  const manifest = LoopManifestSchema.parse(
    JSON.parse(readLoopFile(manifestPath, MANIFEST_MAX_BYTES)),
  );
  if (isDir && manifest.id !== basename(path)) {
    throw new Error(
      `${path}: the folder is named "${basename(path)}" but the loop's id is "${manifest.id}"`,
    );
  }
  if (isDir && existsSync(join(path, 'skills'))) {
    throw new Error(
      `${path}: loops can't bring skills yet (a skill can run commands, which a loop must not); put the craft in builder.md`,
    );
  }
  // An empty file counts as absent, so a touched placeholder doesn't hide an inline value.
  const read = (name: string, cap: number) => {
    const file = join(path, name);
    if (!isDir || !existsSync(file)) return undefined;
    return readLoopFile(file, cap * 4).trim() || undefined;
  };
  const builder = read('builder.md', LOOP_CAPS.builder) ?? manifest.builder;
  if (!builder) throw new Error(`${path}: a loop needs builder.md (or "builder" in loop.json)`);
  const host = read('host.md', LOOP_CAPS.host) ?? manifest.host;
  return LoopSchema.parse({
    ...manifest,
    builder,
    ...(host && { host }),
    ...(isDir && { dir: path }),
    source,
  });
}

/**
 * The loop folders and files in a directory, without reading them: folders that hold a
 * `loop.json` and `.json` files. Other folders (drafts, notes) are ignored. An entry that can't
 * be looked at (a dangling symlink, no permission) goes to `onProblem` and is skipped.
 */
function loopPaths(dir: string, onProblem: (path: string, error: Error) => void): string[] {
  let names: string[];
  try {
    if (!existsSync(dir)) return [];
    names = readdirSync(dir);
  } catch (e) {
    onProblem(dir, e as Error);
    return [];
  }
  const out: string[] = [];
  for (const f of names) {
    if (f.startsWith('.') || f === 'README.md') continue;
    const p = join(dir, f);
    try {
      const st = statSync(p);
      if (st.isDirectory() ? existsSync(join(p, 'loop.json')) : p.endsWith('.json')) out.push(p);
    } catch (e) {
      onProblem(p, e as Error);
    }
  }
  return out;
}

export interface ListLoopsOptions {
  /** The shipped loops' folder. */
  shipped?: string;
  /** The person's own loops. Missing or unreadable ones are skipped, never fatal. */
  personal?: string;
  /** Called for each personal loop that didn't load, with why. */
  onProblem?: (path: string, error: Error) => void;
}

/**
 * The loops on offer: the open loop, then websites and the other shipped ones, then the rest by name. A personal loop with the same
 * id as a shipped one replaces it. A broken shipped loop throws (it's a bug in the app); a
 * broken personal loop is reported through `onProblem` and skipped.
 */
export function listLoops(opts: ListLoopsOptions = {}): Loop[] {
  const byId = new Map<string, Loop>();
  const fatal = (p: string, e: Error) => {
    throw new Error(`shipped loop ${p}: ${e.message}`);
  };
  for (const p of loopPaths(opts.shipped ?? SHIPPED_LOOPS_DIR, fatal)) {
    const loop = readLoop(p, 'shipped');
    byId.set(loop.id, loop);
  }
  const report = (p: string, e: Error) => opts.onProblem?.(p, e);
  for (const p of loopPaths(opts.personal ?? personalLoopsDir(), report)) {
    try {
      const loop = readLoop(p, 'personal');
      byId.set(loop.id, loop);
    } catch (e) {
      opts.onProblem?.(p, e as Error);
    }
  }
  const order = [
    OPEN_LOOP,
    'brand',
    'website',
    'financial-model',
    'business',
    'event',
    'coaching',
    'board',
    'hobby',
  ];
  const rank = (l: Loop) => (order.includes(l.id) ? order.indexOf(l.id) : order.length);
  return [...byId.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** The loop with this id, or the website loop when it's unknown (an older or hand-edited project). */
export function getLoop(id: string | undefined, opts: ListLoopsOptions = {}): Loop {
  const loops = listLoops(opts);
  return loops.find((l) => l.id === id) ?? loops.find((l) => l.id === 'website')!;
}

/**
 * The loop a project runs in, and a note when the one it names isn't installed (a personal loop
 * that was removed, or a project copied from another Mac). The note goes into the models'
 * context, so the fallback is visible in traces instead of silent.
 */
export function loopFor(
  info: { loop: string },
  opts: ListLoopsOptions = {},
): { loop: Loop; note?: string } {
  const loop = getLoop(info.loop, opts);
  if (loop.id === info.loop) return { loop };
  return {
    loop,
    note: `This project was started from the loop "${info.loop}", which isn't installed here (look in ${opts.personal ?? personalLoopsDir()}); using "${loop.label}" instead.`,
  };
}

/** Changes when anything a model reads from the loop changes, so plans written under old guidance go stale. */
export function loopFingerprint(loop: Loop): string {
  return createHash('sha256')
    .update(stable([loop.id, loop.builder, loop.host ?? '', loop.defaults, loop.firstMeeting]))
    .digest('hex')
    .slice(0, 16);
}

/** JSON with object keys sorted, so reordering a loop.json without changing it changes nothing. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
