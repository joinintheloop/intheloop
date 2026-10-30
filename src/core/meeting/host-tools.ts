import { basename, dirname } from 'node:path';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { writeInvite } from '../calendar/invite.js';
import { addSharedMemory } from '../project/brain.js';
import type { ProjectStore } from '../project/store.js';
import type { TraceWriter } from '../trace/writer.js';
import { isBareAgreement } from './agreement.js';
import type { Channel } from './channels.js';
import { canTransition, type MeetingFacts, PHASES, type Phase } from './phase.js';
import { type MeetingScript, type StageItem, StageItemSchema } from './stage.js';

/**
 * The host's tools. It has no file or shell access: everything it does goes through these, and
 * each one requires a `reason` that lands in the trace.
 *
 * Tools that record what the *person* decided (ask_decision, request_confirmation) don't take the
 * model's word for it: the channel captures the answer from real input, or, for a recorded
 * transcript, checks the cited line was said by the person.
 */

export interface MeetingState {
  phase: Phase;
  facts: MeetingFacts;
  stage?: StageItem;
  liveEdits: Map<string, { instruction: string; status: 'queued' | 'done' | 'failed' }>;
  /** Pins the person dropped, by transcript line: what they clicked and its screenshot. */
  pins: Map<string, { page: string; selector: string; text?: string; shot?: string }>;
  /** The latest line's pin, if it had one: feedback captured now is about that. */
  lastTurnPin?: string;
}

export interface HostContext {
  store: ProjectStore;
  trace: TraceWriter;
  channel: Channel;
  meetingId: string;
  state: MeetingState;
  /** The prepared script; `show_segment` puts a segment's stage up by id. */
  script?: MeetingScript;
  /**
   * Live meetings: says `words` as the host's line if the host has said nothing yet in this
   * response, so a decision never appears in silence. True when it spoke.
   */
  sayIfSilent?: (words: string) => boolean;
  /** Starts a live edit in the background. Absent when live edits aren't available. */
  requestLiveEdit?: (req: {
    instruction: string;
    feedbackIds: string[];
    taskId?: string;
  }) => string;
}

const reason = z
  .string()
  .min(3)
  .describe('One line: why, tied to what is on stage or what the person said');
const lineId = z
  .string()
  .optional()
  .describe('Transcript line id (e.g. "L12") where the person said this');
const ok = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

const PlanOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_title'), title: z.string() }),
  z.object({
    op: z.literal('set_goal'),
    text: z.string().describe('The brief: who it’s for, what it must do, what done looks like'),
  }),
  z.object({ op: z.literal('add_phase'), title: z.string() }),
  z.object({
    op: z.literal('add_task'),
    phase: z.string(),
    text: z.string().describe('One concrete, checkable change'),
    feedback_ids: z.array(z.string()).optional(),
  }),
  z.object({ op: z.literal('edit_task'), task_id: z.string(), text: z.string() }),
  z.object({ op: z.literal('drop_task'), task_id: z.string() }),
]);

export function hostServer(ctx: HostContext) {
  const { store, trace, channel, state, meetingId } = ctx;
  const syncRevision = () => {
    state.facts.currentPlanRevision = store.planRevision();
  };

  return createSdkMcpServer({
    name: 'host',
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'show_on_stage',
        'Put something on the stage: the site (optionally pointing at one element), a before/after, an agenda, a decision with options, a question, a short slide, or text. Show before you talk about it.',
        { item: StageItemSchema, reason },
        async (args) => {
          state.stage = args.item;
          state.facts.agendaShown = true;
          trace.emit('stage.show', { item: args.item, reason: args.reason });
          await channel.show(args.item);
          return ok('On stage.');
        },
      ),

      tool(
        'show_segment',
        'Put a segment from the meeting script on stage by its id (e.g. "opening" for the overview of what changed, or a "change-…" id for that change’s before and after). Prefer this over building the same item with show_on_stage.',
        { segment_id: z.string(), reason },
        async (args) => {
          const seg = ctx.script?.segments.find((s) => s.id === args.segment_id);
          if (!seg) {
            const ids = ctx.script?.segments.map((s) => s.id).join(', ') || 'none';
            return fail(`No segment "${args.segment_id}". Segments: ${ids}.`);
          }
          state.stage = seg.stage;
          state.facts.agendaShown = true;
          trace.emit('stage.show', { item: seg.stage, segment: seg.id, reason: args.reason });
          await channel.show(seg.stage, seg.id);
          if (seg.stage.kind !== 'decision') return ok(`On stage: ${seg.title}.`);
          const words = seg.script?.trim() || seg.stage.question || seg.title;
          return ok(
            ctx.sayIfSilent?.(words)
              ? `On stage: ${seg.title}. It's a decision, and its words were said for you: "${words}" Now call ask_decision with segment_id "${seg.id}".`
              : `On stage: ${seg.title}. It's a decision: say the words, then call ask_decision with segment_id "${seg.id}".`,
          );
        },
      ),

      tool(
        'capture_feedback',
        'Record one piece of feedback from the person, in their words, tied to what was on stage. One call per distinct point.',
        {
          text: z.string().min(3),
          target: z
            .string()
            .optional()
            .describe('What it’s about: a CSS selector, page, or segment id'),
          line_id: lineId,
          reason,
        },
        async (args) => {
          if (isBareAgreement(args.text)) {
            return fail(
              'That is agreement, not feedback about the work. Use request_confirmation for a yes.',
            );
          }
          // A pin the person dropped makes the feedback precise: its element, page and screenshot.
          // A cited line uses its own pin or none; only uncited feedback takes the latest pin.
          const pinLine = args.line_id
            ? state.pins.has(args.line_id)
              ? args.line_id
              : undefined
            : state.lastTurnPin;
          const pin = pinLine ? state.pins.get(pinLine) : undefined;
          const target =
            args.target ??
            pin?.selector ??
            (state.stage?.kind === 'site'
              ? (state.stage.selector ?? state.stage.page ?? 'site')
              : undefined);
          const fb = store.addFeedback({
            text: args.text,
            meetingId,
            ...(target && { target }),
            ...(pin && { page: pin.page }),
            ...(pin?.shot && { shot: pin.shot }),
            ...((args.line_id ?? pinLine) && { lineId: args.line_id ?? pinLine }),
          });
          return ok(
            `Captured ${fb.id}${pin ? ', with the pinned element and its screenshot' : ''}.`,
          );
        },
      ),

      tool(
        'update_plan',
        'Change plan.md: set the title or goal, add phases, or add, edit or drop tasks. Link tasks to the feedback that caused them. Returns new task ids.',
        {
          ops: z.array(PlanOpSchema).min(1),
          summary: z.string().describe('What changed, in one line'),
          reason,
        },
        async (args) => {
          try {
            const { added, revision } = store.updatePlan(args.ops, args.summary);
            state.facts.planUpdated = true;
            syncRevision();
            return ok(
              `Plan updated (revision ${revision}).${added.length ? ` New tasks: ${added.join(', ')}.` : ''}`,
            );
          } catch (err) {
            return fail((err as Error).message);
          }
        },
      ),

      tool(
        'queue_question',
        'Save a question for later, when it can’t be answered now. It goes on the next agenda.',
        { text: z.string().min(5), reason },
        async (args) => ok(`Queued ${store.addQuestion(args.text, meetingId).id}.`),
      ),

      tool(
        'answer_question',
        'Record the person’s answer to an open question (from questions.md).',
        { question_id: z.string(), answer: z.string(), line_id: lineId, reason },
        async (args) => {
          try {
            store.answerQuestion(args.question_id, args.answer);
            return ok(`Recorded the answer to ${args.question_id}.`);
          } catch (err) {
            return fail((err as Error).message);
          }
        },
      ),

      tool(
        'ask_decision',
        'Offer the person a choice (2–4 options, labeled A, B, …) and record what they pick. They can click or say it. Live, this waits for their answer. For a decision in the meeting plan, pass its segment_id instead of question and options; you get back what was planned for their answer. For a transcript, give line_id and option_id for where they chose.',
        {
          segment_id: z
            .string()
            .optional()
            .describe(
              'A decision segment from the meeting plan; then question and options come from it',
            ),
          question: z.string().optional(),
          options: z
            .array(
              z.object({
                id: z.string(),
                label: z.string(),
                detail: z.string().optional(),
                page: z.string().optional(),
              }),
            )
            .min(2)
            .max(4)
            .optional(),
          line_id: lineId,
          option_id: z
            .string()
            .optional()
            .describe('Transcript mode only: the option the person chose'),
          reason,
        },
        async (args) => {
          const seg = args.segment_id
            ? ctx.script?.segments.find((s) => s.id === args.segment_id)
            : undefined;
          if (args.segment_id && seg?.stage.kind !== 'decision')
            return fail(`"${args.segment_id}" is not a decision in the meeting plan.`);
          const planned = seg?.stage.kind === 'decision' ? seg.stage : undefined;
          const question = planned?.question ?? args.question;
          const options = planned?.options ?? args.options;
          if (!question || !options) return fail('Give a segment_id, or a question and options.');
          const item: StageItem = { kind: 'decision', question, options };
          state.stage = item;
          trace.emit('stage.show', {
            item,
            ...(seg && { segment: seg.id }),
            reason: args.reason,
          });
          await channel.show(item, seg?.id);
          ctx.sayIfSilent?.(question);
          const r = await channel.choose(question, options, {
            ...(args.line_id && { lineId: args.line_id }),
            ...(args.option_id && { optionId: args.option_id }),
          });
          if (!r.ok) return fail(`No decision recorded: ${r.error}`);
          const option = options.find((o) => o.id === r.optionId)!;
          const dec = store.addDecision({
            question,
            choice: `${option.id}: ${option.label}`,
            via: r.via,
            meetingId,
            ...(r.quote && { quote: r.quote }),
            ...(args.line_id && { lineId: args.line_id }),
          });
          const branch = seg?.branches?.[option.id];
          const next = branch
            ? ` Planned next: say "${branch.say}"${branch.next ? `, then show_segment("${branch.next}")` : ''}${branch.ask ? `, then ask "${branch.ask}"` : ''}. For the plan: ${branch.note}`
            : '';
          return ok(
            `The person chose ${option.id} (${option.label}). Recorded as ${dec.id}.${next}`,
          );
        },
      ),

      // Live edits are off by default: meetings are for presenting and listening (ADR-016).
      ...(ctx.requestLiveEdit
        ? [
            tool(
              'request_live_edit',
              'Ask the builder to make a small change now, while you keep talking. Returns immediately with an edit id; you’ll get a "[builder]" message when it’s done. Never say it’s done before that message arrives.',
              {
                instruction: z.string().min(5).describe('Exactly what to change, and where'),
                feedback_ids: z
                  .array(z.string())
                  .min(1)
                  .describe('Capture the feedback first, then pass its id'),
                task_id: z.string().optional(),
                reason,
              },
              async (args) => {
                if (!ctx.requestLiveEdit) {
                  return fail(
                    'Live edits aren’t available in this mode. Add a task with update_plan instead.',
                  );
                }
                const editId = ctx.requestLiveEdit({
                  instruction: args.instruction,
                  feedbackIds: args.feedback_ids,
                  ...(args.task_id && { taskId: args.task_id }),
                });
                return ok(
                  `Queued ${editId}. Tell the person it's underway; I'll message you when it's done.`,
                );
              },
            ),
          ]
        : []),

      tool(
        'request_confirmation',
        'Read the next steps back and ask the person to confirm. The app captures their yes or no. Required before scheduling; any plan change after this invalidates it. For a transcript, give the line_id where they agreed.',
        {
          summary: z.string().describe('Decisions and next steps, exactly as you read them back'),
          line_id: lineId,
          reason,
        },
        async (args) => {
          syncRevision();
          const r = await channel.confirm(
            args.summary,
            args.line_id ? { lineId: args.line_id } : undefined,
          );
          if (!r.ok) return fail(`Not confirmed: ${r.error}`);
          state.facts.confirmation = {
            confirmed: r.confirmed,
            planRevision: state.facts.currentPlanRevision,
          };
          trace.emit('confirmation.captured', {
            purpose: 'next_steps',
            confirmed: r.confirmed,
            plan_revision: state.facts.currentPlanRevision,
            via: r.via,
            ...(r.quote && { quote: r.quote }),
          });
          return ok(
            r.confirmed
              ? 'The person confirmed.'
              : 'The person did not confirm. Ask what to change.',
          );
        },
      ),

      tool(
        'remember',
        'Save something about how this person likes to work, so future meetings adapt (for example "keep meetings to 15 minutes"). Use key and value only for a known preference (e.g. meeting.lengthMinutes). With scope "everywhere", it applies to all their projects (for example "prefers mornings"). Tell the person what you saved.',
        {
          text: z.string(),
          evidence: z.string().describe('What they said that shows this'),
          key: z.string().optional(),
          value: z.string().optional(),
          scope: z
            .enum(['project', 'everywhere'])
            .optional()
            .describe('Default: this project only'),
          reason,
        },
        async (args) => {
          if (args.scope === 'everywhere') {
            const m = addSharedMemory(
              {
                text: args.text,
                evidence: args.evidence,
                project: basename(store.dir),
                ...(args.key && { key: args.key }),
                ...(args.value && { value: args.value }),
              },
              dirname(store.dir),
            );
            trace.emit('memory.saved', { memory_id: m.id, text: m.text, evidence: args.evidence });
            return ok(`Saved ${m.id} for all their projects.`);
          }
          const m = store.addMemory({
            text: args.text,
            evidence: args.evidence,
            meetingId,
            ...(args.key && { key: args.key }),
            ...(args.value && { value: args.value }),
          });
          return ok(`Saved ${m.id}.`);
        },
      ),

      tool(
        'save_note',
        'Keep a fact or reference about the project in its brain, so the builder and later meetings know it (for example "the venue holds 80", "the logo is on their Instagram"). Not for feedback on the work (capture_feedback) or preferences (remember).',
        { text: z.string().min(3).max(500), line_id: lineId, reason },
        async (args) => {
          const n = store.addNote({
            text: args.text,
            meetingId,
            ...(args.line_id && { source: args.line_id }),
          });
          return ok(`Noted as ${n.id}.`);
        },
      ),

      tool(
        'schedule_meeting',
        'Book the next meeting once the person has agreed a time, or record that they declined. Propose a time first; the app asks the person to confirm it before booking. For a transcript, give the line_id where they agreed the time.',
        {
          when: z
            .string()
            .optional()
            .describe('ISO 8601 date-time with timezone, e.g. 2026-10-30T10:00:00-07:00'),
          agenda: z.array(z.string()).max(6).optional(),
          declined: z.boolean().optional(),
          line_id: lineId,
          reason,
        },
        async (args) => {
          if (args.declined) {
            state.facts.scheduleDeclined = true;
            return ok('Recorded: no next meeting booked.');
          }
          if (!args.when || Number.isNaN(Date.parse(args.when))) {
            return fail('Give `when` as an ISO 8601 date-time, e.g. 2026-10-30T10:00:00-07:00.');
          }
          if (Date.parse(args.when) < Date.now()) return fail(`${args.when} is in the past.`);
          // Booking someone's time needs their yes, captured by the app like any confirmation.
          // (Eval: host-books-without-asking.)
          const when = new Date(args.when).toLocaleString('en-US', {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          });
          const consent = await channel.confirm(
            `Book the next meeting for ${when}?`,
            args.line_id ? { lineId: args.line_id } : undefined,
          );
          if (!consent.ok) {
            return fail(`Not booked: ${consent.error}. Ask the person when suits them.`);
          }
          trace.emit('confirmation.captured', {
            purpose: 'booking',
            confirmed: consent.confirmed,
            plan_revision: store.planRevision(),
            via: consent.via,
            ...(consent.quote && { quote: consent.quote }),
          });
          if (!consent.confirmed)
            return fail('The person said no to that time. Ask what suits them.');
          const id = `mtg_next_${meetingId.slice(4)}`;
          const previous = store.meetings().find((m) => m.id === id);
          const booking = {
            id,
            mode: 'live' as const,
            status: 'scheduled' as const,
            scheduled_for: args.when,
            agenda: args.agenda ?? [],
          };
          const invite = writeInvite(store, booking, previous?.sequence);
          store.upsertMeeting({ ...booking, invite: invite.path, sequence: invite.sequence });
          trace.emit('meeting.scheduled', {
            meeting_id: id,
            when: args.when,
            invite: invite.path,
            link: invite.link,
            google_url: invite.googleUrl,
          });
          state.facts.scheduled = true;
          return ok(`Booked for ${args.when}. A calendar invite is ready for them.`);
        },
      ),

      tool(
        'advance_phase',
        `Move the meeting to another phase (${PHASES.join(', ')}). The app checks the conditions and tells you what's missing.`,
        { to: z.enum(PHASES), reason },
        async (args) => {
          syncRevision();
          const from = state.phase;
          const r = canTransition(from, args.to, state.facts);
          trace.emit('phase.transition', {
            from,
            to: args.to,
            accepted: r.ok,
            missing: r.ok ? [] : r.missing,
            reason: args.reason,
          });
          if (!r.ok) return fail(`Still in ${from}. Before ${args.to}: ${r.missing.join('; ')}.`);
          state.phase = args.to;
          return ok(
            args.to === 'ended' ? 'Meeting ended. Say a short goodbye.' : `Now in ${args.to}.`,
          );
        },
      ),
    ],
  });
}
