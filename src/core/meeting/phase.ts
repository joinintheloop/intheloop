/**
 * The meeting state machine. Code owns the phases; the host can only *request* a transition
 * (`advance_phase`), and this pure reducer decides. A rejected request comes back with exactly
 * what's missing, which the host sees as the tool result.
 *
 *   opening → review ⇄ feedback → close ⇄ (back to feedback) → schedule → ended
 *
 * Nothing ends on a timer. The app can force `close` (e.g. the cost meter ran out), but even
 * then the meeting only ends after next steps are confirmed and the next meeting is scheduled or
 * explicitly declined.
 */

export const PHASES = ['opening', 'review', 'feedback', 'close', 'schedule', 'ended'] as const;
export type Phase = (typeof PHASES)[number];

const NEXT: Record<Phase, Phase[]> = {
  opening: ['review', 'feedback'],
  review: ['feedback', 'close'],
  feedback: ['review', 'close'],
  close: ['feedback', 'schedule'],
  schedule: ['close', 'ended'],
  ended: [],
};

/** Facts the app tracks from tool calls and user input. The model can't set these directly. */
export interface MeetingFacts {
  agendaShown: boolean;
  planUpdated: boolean;
  pendingEdits: number;
  /** A confirmation captured by the app from a real user turn, tied to a plan revision. */
  confirmation?: { confirmed: boolean; planRevision: string };
  currentPlanRevision: string;
  scheduled: boolean;
  scheduleDeclined: boolean;
}

export const initialFacts = (planRevision: string): MeetingFacts => ({
  agendaShown: false,
  planUpdated: false,
  pendingEdits: 0,
  currentPlanRevision: planRevision,
  scheduled: false,
  scheduleDeclined: false,
});

export type TransitionResult = { ok: true } | { ok: false; missing: string[] };

/** What has to be true to *enter* each phase. */
function requirements(to: Phase, f: MeetingFacts): string[] {
  const missing: string[] = [];
  switch (to) {
    case 'review':
    case 'feedback':
      if (!f.agendaShown) missing.push('show the agenda or opening on stage first (show_on_stage)');
      break;
    case 'close':
      if (f.pendingEdits > 0) missing.push(`wait for ${f.pendingEdits} live edit(s) to finish`);
      if (!f.planUpdated) missing.push('update the plan with what was agreed (update_plan)');
      break;
    case 'schedule':
      if (!f.confirmation?.confirmed) {
        missing.push('read the next steps back and get the person’s OK (request_confirmation)');
      } else if (f.confirmation.planRevision !== f.currentPlanRevision) {
        missing.push(
          'the plan changed after the person confirmed it; confirm again (request_confirmation)',
        );
      }
      break;
    case 'ended':
      // Re-check: the plan may have changed (or an edit started) after entering schedule.
      missing.push(...requirements('schedule', f));
      if (f.pendingEdits > 0) missing.push(`wait for ${f.pendingEdits} live edit(s) to finish`);
      if (!f.scheduled && !f.scheduleDeclined) {
        missing.push(
          'schedule the next meeting, or record that the person declined (schedule_meeting)',
        );
      }
      break;
    case 'opening':
      missing.push('a meeting cannot go back to opening');
      break;
  }
  return missing;
}

export function canTransition(from: Phase, to: Phase, facts: MeetingFacts): TransitionResult {
  if (from === to) return { ok: false, missing: [`already in ${to}`] };
  if (!NEXT[from].includes(to)) {
    return {
      ok: false,
      missing: [
        `can't go from ${from} to ${to}; next can be: ${NEXT[from].join(', ') || 'nothing'}`,
      ],
    };
  }
  const missing = requirements(to, facts);
  return missing.length ? { ok: false, missing } : { ok: true };
}

/**
 * Why the host can't ask for the close's confirmation yet, if it can't. Only in `close`, where the
 * plan already holds what was agreed: a yes asked for earlier is spent by the plan update that has
 * to follow it, and asking a person for the same yes twice costs them a turn (board and coaching
 * evals ran out of a real person's patience this way).
 */
export function confirmationBlocker(phase: Phase): string | undefined {
  if (phase === 'close') return undefined;
  return `Not asked: read the next steps back in close. First update the plan with what was agreed (update_plan), then advance_phase to close${phase === 'opening' ? ' (from the opening, through review or feedback)' : ''}, then request_confirmation.`;
}

/** Unmet conditions for each phase reachable from here, shown to the host every turn. */
export function blockers(from: Phase, facts: MeetingFacts): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const to of NEXT[from]) {
    const missing = requirements(to, facts);
    if (missing.length) out[to] = missing;
  }
  return out;
}
