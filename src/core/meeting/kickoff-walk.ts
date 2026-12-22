import type { CharterField } from '../project/charter.js';
import { ROLE_INFO, type Role } from '../project/role-info.js';
import type { MeetingScript, ScriptSegment } from './stage.js';

/**
 * The kickoff walks itself (ADR-102). In the owner's first "Learn something" meeting
 * (2026-11-08) the host saved his answer and asked the next thing in place, but never put the
 * next part of the agenda up: the stage sat on the role card while it asked about goals, and he
 * moved the meeting on with Next twice and once by asking "OK, what's next?".
 *
 * So the app moves on, not the prompt: when a tool records the answer to the part on stage (a
 * charter part saved, the role or step picked, the standard or the loop saved), the next part
 * nobody has seen yet goes up, and the tool's result tells the host to bridge to it in a few
 * words and ask it. The person can still go anywhere with Next, Back or the agenda.
 *
 * No Node imports: which part an answer completes, and which part comes next.
 */

/** Something a host tool recorded in the kickoff. */
export type KickoffAnswer =
  | { kind: 'charter'; parts: CharterField[] }
  | { kind: 'role'; step?: boolean }
  | { kind: 'step' }
  | { kind: 'standard' }
  | { kind: 'loop' }
  /** A pick on one of the loop's own question cards (ADR-103). */
  | { kind: 'card'; segment: string };

const DETAILS: CharterField[] = ['audience', 'constraints', 'dates', 'budget', 'assets'];

/**
 * Whether `answer` completes `seg`. `current`: the segment on stage when it was recorded. The
 * loop's own questions (stage kind text, saved "in the charter") are complete when anything is
 * saved to the charter while they're up.
 */
export function completes(seg: ScriptSegment, answer: KickoffAnswer, current?: string): boolean {
  const saved = (fields: CharterField[]) =>
    answer.kind === 'charter' && answer.parts.some((p) => fields.includes(p));
  const focus = seg.stage.kind === 'charter' ? seg.stage.focus : undefined;
  switch (seg.id) {
    case 'opening':
      // A loop from their folder opens on what they want next (ADR-146): correcting what it is
      // doesn't answer that.
      return saved([focus === 'goals' ? 'goals' : 'what']);
    case 'role':
      return answer.kind === 'role';
    case 'step':
      return answer.kind === 'step' || (answer.kind === 'role' && answer.step === true);
    case 'goals':
      return saved(focus === 'done' ? ['done'] : ['goals', 'done']);
    case 'look':
      return saved(['look']);
    case 'details':
      return saved(DETAILS);
    case 'standard':
      return answer.kind === 'standard';
    case 'how-we-work':
      return answer.kind === 'loop';
    case 'plan':
      return false;
    default:
      return (
        (answer.kind === 'charter' && seg.id === current) ||
        (answer.kind === 'card' && seg.id === answer.segment)
      );
  }
}

/**
 * The part to put up after `current`: the first one after it in the plan that is neither done
 * nor shown (a part the person skipped with Next stays skipped; the host can come back to it).
 */
export function nextPart(
  script: Pick<MeetingScript, 'segments'>,
  current: string,
  done: ReadonlySet<string>,
  shown: readonly string[],
): ScriptSegment | undefined {
  const at = script.segments.findIndex((s) => s.id === current);
  if (at < 0) return undefined;
  return script.segments.slice(at + 1).find((s) => !done.has(s.id) && !shown.includes(s.id));
}

/** What the host hears about the part the app put up, appended to its tool's result. */
export function walkNote(next: ScriptSegment, how: { asked: boolean; saying?: string }): string {
  if (how.asked)
    return ` The card moved on to "${next.title}", which your question already covers: say nothing more in this reply.`;
  // The app asked it for the host (ADR-105): the host's reply is over.
  if (how.saying && next.stage.kind !== 'decision')
    return ` The app moved the meeting on to "${next.title}" and is asking its question for you: "${how.saying}" It's their turn now: say nothing more in this reply (tools that record things are fine).`;
  if (next.stage.kind === 'decision')
    return how.saying
      ? ` The app moved the meeting on to "${next.title}" and is saying its words for you: "${how.saying}" Now call ask_decision with segment_id "${next.id}".`
      : ` The app moved the meeting on to "${next.title}", a decision: bridge in a few words, say its question, then call ask_decision with segment_id "${next.id}".`;
  const q = next.prompt ?? (next.stage.kind === 'text' ? next.stage.title : undefined);
  return ` The app moved the meeting on: "${next.title}" is on stage now. In this reply, bridge from their answer in a few words and ask it${q ? ` ("${q}")` : ''}, one question, then stop. Its plan: ${next.say}`;
}

/** The next part needs a question of its own, and the host already asked one in this reply. */
export const holdsForQuestion = (next: ScriptSegment): string =>
  ` Next on the agenda: "${next.title}". You've asked your question, so once they've answered, show it with show_segment("${next.id}").`;

/**
 * What the app says the moment a role is picked on the card, before the next question (ADR-105):
 * the pick, and what it means, in Claude's own voice. Fixed words, so the person hears that they
 * were understood without waiting on the host.
 */
export const ROLE_HEARD: Record<Role, string> = {
  ceo: 'I do everything and report back.',
  board: 'You do it and present, and I ask the hard questions.',
  manager: 'You do the work, and I coach you and keep you on track.',
  collaborator: 'We make it together, side by side.',
  employee: 'I do the work, and you make the big calls.',
  intern: 'I take small steps, and you OK each one.',
};

export const roleHeard = (role: Role): string =>
  `${ROLE_INFO[role].you.title}, then. ${ROLE_HEARD[role]}`;
