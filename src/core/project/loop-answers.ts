import type { Loop, LoopQuestion, LoopQuestionOption } from './loops.js';
import type { ProjectStore } from './store.js';

/**
 * A loop's pick-one questions (ADR-103): in the kickoff each is a decision card, and the pick
 * is kept where the builder, the meeting planner and later meetings already look, as a note for
 * the project ("How you like to learn: Videos"). An option that names a frequency also sets how
 * often the loop meets, as the same learned preference the start sheet and `save_loop` write, so
 * the host proposes the next meeting at that cadence and a later `remember` still overrides it.
 */

/** The loop question with options behind a kickoff segment, if that's what it is. */
export function choiceQuestion(
  loop: Loop,
  segmentId: string | undefined,
): LoopQuestion | undefined {
  if (!segmentId) return undefined;
  const q = loop.firstMeeting.questions.find((x) => x.id === segmentId);
  return q?.options?.length ? q : undefined;
}

/** The note a pick leaves: the question's title and the answer, in the card's words. */
export const answerNote = (q: LoopQuestion, o: LoopQuestionOption): string =>
  `${q.title}: ${o.label}${o.detail ? ` (${o.detail})` : ''}`;

/**
 * Saves a pick on a loop question's card, and returns the line for the host: what was saved,
 * and, when it set the cadence, that "how often" is settled.
 */
export function saveLoopAnswer(
  store: ProjectStore,
  q: LoopQuestion,
  option: LoopQuestionOption,
  opts: { meetingId: string; quote?: string },
): string {
  store.addNote({
    text: answerNote(q, option),
    source: opts.quote ? `picked on the card: ${opts.quote}` : 'picked on the card',
    meetingId: opts.meetingId,
  });
  const frequency = option.frequency?.trim();
  if (frequency)
    store.addMemory({
      text: `Meet ${frequency}`,
      evidence: `picked “${option.label}” on the card`,
      key: 'meeting.frequency',
      value: frequency,
      meetingId: opts.meetingId,
    });
  return `Saved for the builder and later meetings: “${answerNote(q, option)}”.${
    frequency
      ? ` Meetings are now ${frequency}: don't ask how often again in How we'll work, pass frequency "${frequency}" to save_loop, and propose the next meeting time to match.`
      : ''
  } If they said more than the card holds (two styles, a reason), add it with save_note in their words.`;
}

/**
 * How often the person already chose to meet when they made the loop (the start sheet), from
 * this project's own learned preferences. A frequency card isn't asked again then.
 */
export function chosenFrequency(store: ProjectStore): string | undefined {
  const picked = store
    .memories()
    .filter((m) => m.attrs.key === 'meeting.frequency' && m.attrs.value?.trim());
  return picked.at(-1)?.attrs.value?.trim();
}
