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
});

export const StageItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('site'),
    page: z.string().optional().describe('Path under site/, default index.html'),
    selector: z.string().optional().describe('CSS selector to point at one element'),
    caption: z.string().optional(),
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
    options: z.array(DecisionOption).min(2).max(4),
  }),
  z.object({ kind: z.literal('question'), question_id: z.string().optional(), text: z.string() }),
  z.object({ kind: z.literal('text'), title: z.string().optional(), body: z.string() }),
  z.object({ kind: z.literal('agenda'), items: z.array(z.string()).min(1).max(7) }),
]);
export type StageItem = z.infer<typeof StageItemSchema>;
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
  /** For a change: the task it completes, and the builder's commit message. */
  taskId?: string;
  built?: string;
  /** For a decision on stage: what comes next for each option id. */
  branches?: Record<string, Branch>;
}

export interface MeetingScript {
  meetingId: string;
  kind: 'onboarding' | 'regular';
  prepStatus: 'ready' | 'partial' | 'nothing_new';
  segments: ScriptSegment[];
  /** Who wrote it: fixed code from the git log and plan, or a model before the meeting. */
  author?: 'code' | 'model';
  /** One line on how the meeting should go (model-written plans). */
  story?: string;
}
