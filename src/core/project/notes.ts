import { commit } from './git.js';
import type { ProjectStore } from './store.js';

/**
 * A note between meetings ("Tell Claude", the phone's notes, a kept brain-dump note): one
 * feedback item and a task linked to it under "Notes between meetings", committed together, so
 * the builder does it and the next meeting shows it. If the commit fails, both are dropped again,
 * so sending the note twice doesn't leave a duplicate task behind.
 */
export async function noteBetweenMeetings(
  store: ProjectStore,
  input: { text: string; target?: string; page?: string; shot?: string },
): Promise<{ id: string; task: string }> {
  const fb = store.addFeedback({
    text: input.text,
    ...(input.target && { target: input.target }),
    ...(input.page !== undefined && { page: input.page }),
    ...(input.shot && { shot: input.shot }),
    meetingId: 'between-meetings',
  });
  const task = store.updatePlan(
    [{ op: 'add_task', phase: 'Notes between meetings', text: input.text, feedback_ids: [fb.id] }],
    `note ${fb.id}`,
  ).added[0]!;
  try {
    // Only the note's own files: a build may be mid-change in site/ (Codex review).
    await commit(
      store.dir,
      `Note between meetings: ${input.text.slice(0, 60)}`,
      { 'InLoop-Event': 'note', 'InLoop-Feedback': fb.id },
      ['feedback.md', 'plan.md', ...(input.shot ? [input.shot] : [])],
    );
  } catch (err) {
    store.setTaskStatus(task, 'dropped', 'note not saved');
    store.setFeedbackStatus(fb.id, 'dropped');
    throw err;
  }
  return { id: fb.id, task };
}
