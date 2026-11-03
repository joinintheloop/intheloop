import { z } from 'zod';

/**
 * What can be on the stage. The stage is data, not a slide deck: the CLI renders these as text
 * and opens the site in a browser, the Electron app (M3) renders them as UI with click-to-point,
 * and an async email check-in could render them as an email. Slides are one option, never forced.
 */

const DecisionOption = z.object({
  id: z.string().describe('Short label the person can say or click, e.g. "A"'),
  label: z.string(),
  detail: z.string().optional().describe('One-line tradeoff'),
  page: z.string().optional().describe('A site page that previews this option'),
  // Set by code for the kickoff's cards (ADR-055): the one this kind of loop suggests, and other
  // words that pick it when said ("collaborator" for the coworker).
  recommended: z.boolean().optional(),
  say: z.array(z.string()).max(8).optional(),
});

/** A screenshot's id: made by the phone, also its file name under `.inloop/screens/`. */
export const SCREEN_ID = /^[A-Za-z0-9_-]{8,40}$/;

export const StageItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('site'),
    page: z.string().optional().describe('Path under site/, default index.html'),
    selector: z.string().optional().describe('CSS selector to point at one element'),
    caption: z.string().optional(),
    change: z
      .string()
      .optional()
      .describe('The commit this page is shown for, when it presents a change live'),
  }),
  z.object({
    kind: z.literal('before_after'),
    page: z.string().optional(),
    before: z.string().describe('Commit sha (or sha^ for its parent), or "last-meeting"'),
    after: z.string().optional().describe('Commit sha; default: the site as it is now'),
    caption: z.string().optional(),
  }),
  z.object({
    kind: z.literal('changes'),
    items: z
      .array(z.object({ segment: z.string(), title: z.string(), sha: z.string() }))
      .min(1)
      .max(8),
    agenda: z.array(z.string()).max(7).optional(),
  }),
  z.object({ kind: z.literal('slide'), title: z.string(), bullets: z.array(z.string()).max(5) }),
  z.object({
    kind: z.literal('decision'),
    question: z.string(),
    // Six for the kickoff's role card (ADR-055, ADR-077); a planned decision still offers two to four.
    options: z.array(DecisionOption).min(2).max(6),
  }),
  z.object({ kind: z.literal('question'), question_id: z.string().optional(), text: z.string() }),
  z.object({ kind: z.literal('text'), title: z.string().optional(), body: z.string() }),
  z.object({ kind: z.literal('agenda'), items: z.array(z.string()).min(1).max(7) }),
  // The loop charter (ADR-055): the app draws it from the project, so it fills in as the host
  // saves parts. `focus` is the part being talked about now.
  z
    .object({
      kind: z.literal('charter'),
      focus: z
        .enum([
          'what',
          'role',
          'step',
          'goals',
          'done',
          'look',
          'audience',
          'constraints',
          'dates',
          'budget',
          'assets',
        ])
        .optional(),
    })
    .describe(
      'The loop charter: what this loop is, how Claude works with them, goals, look and details, filling in as you save parts with save_charter. For the first meeting.',
    ),
  // A screenshot the person sent from their phone, mid-meeting (ADR-081). Only on their trigger:
  // nothing captures the phone's screen otherwise.
  z
    .object({
      kind: z.literal('screen'),
      id: z.string().regex(SCREEN_ID).describe('The id of a screenshot they sent in this meeting'),
      box: z
        .object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          w: z.number().min(0).max(1),
          h: z.number().min(0).max(1),
        })
        .optional()
        .describe('Where to point, as fractions of the picture from its top left'),
      caption: z.string().optional(),
    })
    .describe(
      "A screenshot the person sent of their phone's screen. Only an id they sent; point at part of it with box.",
    ),
  // Built in (#35): the same slide every time, so it takes no fields.
  z
    .object({ kind: z.literal('explainer') })
    .describe(
      'How In the Loop works: the built-in loop slide (show, react, decide, build). For when the person asks how this works.',
    ),
]);
export type StageItem = z.infer<typeof StageItemSchema>;

/**
 * A part of the built work the orb presenter can point at (#38): `data-anchor="name"` on a page,
 * `{@name}` at the end of a line in a deck. Short, semantic and durable ("price", "hero").
 */
export const ANCHOR_NAME = /^[a-z][a-z0-9-]{0,30}$/;

/**
 * What the orb does on a beat (#38, ADR-029): `blob` (the clay orb, no dot), `loop` (on the
 * anchor's border, with the dot), `line` (under a one-line anchor, the dot riding it) and `near`
 * (the blob parks beside the anchor). Without a move, an anchor gets a line when it's one line of
 * text, else a loop; without an anchor, the blob.
 */
export const BEAT_MOVES = ['blob', 'loop', 'line', 'near'] as const;
export type BeatMove = (typeof BEAT_MOVES)[number];

/** One idea of a segment: the words for it, and what the orb points at while they're said. */
export const BeatSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,30}$/),
  say: z
    .string()
    .min(2)
    .max(300)
    .describe('Whole sentences for the ear; the beat ends where a sentence ends'),
  at: z.string().regex(ANCHOR_NAME).optional().describe('An anchor on this segment’s page'),
  move: z.enum(BEAT_MOVES).optional(),
});
export type Beat = z.infer<typeof BeatSchema>;
export type DecisionOptionT = z.infer<typeof DecisionOption>;

/**
 * What happens after one answer to a planned decision: worked out before the meeting, so the
 * host (a fast model) follows a path a stronger model thought through instead of improvising.
 */
export interface Branch {
  /** The next thing to say, in the host's words. */
  say: string;
  /** A segment to show next, by id. */
  next?: string;
  /** A follow-up question this answer raises. */
  ask?: string;
  /** What this answer means for the work after the meeting, for the plan. */
  note: string;
}

/** A presenter script: short segments the host narrates from, in any order the person chooses. */
export interface ScriptSegment {
  id: string;
  title: string;
  /** A hint for the host: at most two sentences, said in its own words. */
  say: string;
  stage: StageItem;
  /** An optional question to hand back to the person. */
  prompt?: string;
  /** Which part of the meeting this belongs to, e.g. "What changed" (model-written plans). */
  section?: string;
  /** The words for the person, read or spoken: a few short sentences (model-written plans). */
  script?: string;
  /** For a change: the commit it shows, whether or not an opening overview lists it. */
  sha?: string;
  /** For a change: the task it completes, and the builder's commit message. */
  taskId?: string;
  built?: string;
  /** For a change: the proof the builder gave when it marked the task done (ADR-042). */
  receipt?: string;
  /** For a decision on stage: what comes next for each option id. */
  branches?: Record<string, Branch>;
  /**
   * The words split into ideas, each with what the orb points at (#38). `script` is then their
   * words joined. Said by the app, word for word, when the orb presents.
   */
  beats?: Beat[];
}

export interface MeetingScript {
  meetingId: string;
  /** `catch-up`: a few minutes on work done on another Mac, in a shared loop (ADR-091). */
  kind: 'onboarding' | 'regular' | 'catch-up';
  prepStatus: 'ready' | 'partial' | 'nothing_new';
  segments: ScriptSegment[];
  /** Who wrote it: fixed code from the git log and plan, or a model before the meeting. */
  author?: 'code' | 'model';
  /** One line on how the meeting should go (model-written plans). */
  story?: string;
}

/**
 * A saved meeting script, checked when it's read back (`loadPrepared`) instead of trusted: a
 * plan written by an older version, or edited by hand, is dropped rather than half-used (#38).
 */
export const ScriptSegmentSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  say: z.string(),
  stage: StageItemSchema,
  prompt: z.string().optional(),
  section: z.string().optional(),
  script: z.string().optional(),
  taskId: z.string().optional(),
  built: z.string().optional(),
  branches: z
    .record(
      z.string(),
      z.object({
        say: z.string(),
        next: z.string().optional(),
        ask: z.string().optional(),
        note: z.string(),
      }),
    )
    .optional(),
  beats: z.array(BeatSchema).max(12).optional(),
});

export const MeetingScriptSchema = z.object({
  meetingId: z.string(),
  kind: z.enum(['onboarding', 'regular', 'catch-up']),
  prepStatus: z.enum(['ready', 'partial', 'nothing_new']),
  segments: z.array(ScriptSegmentSchema).min(1),
  author: z.enum(['code', 'model']).optional(),
  story: z.string().optional(),
});
