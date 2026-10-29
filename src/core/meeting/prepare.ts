import { allTasks, findTask } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';
import { changesSince } from './changes.js';
import type { MeetingScript, ScriptSegment } from './stage.js';

/**
 * Builds the presenter script before the host goes live. It's deterministic code, not a model
 * call: it costs nothing, it's instant, and "why did the meeting open with X?" always has a
 * plain answer. The host turns each `say` hint into its own short words, and the person picks
 * where to dive in.
 *
 * It also decides `prepStatus`: if nothing was built since the last meeting (the Mac was off,
 * or the budget ran out), the host offers to reschedule instead of presenting nothing.
 */
export async function prepareMeeting(
  store: ProjectStore,
  meetingId: string,
): Promise<MeetingScript> {
  const last = store.lastHeldMeeting();
  if (!last) return onboardingScript(meetingId);

  const plan = store.readPlan();
  const built = await changesSince(store.dir, last);
  const open = allTasks(plan).filter((t) => t.status === 'todo' || t.status === 'doing');
  const blocked = allTasks(plan).filter((t) => t.status === 'blocked');
  const questions = store.questions().filter((q) => q.status === 'todo');
  const prepStatus = built.length === 0 ? 'nothing_new' : open.length ? 'partial' : 'ready';

  const changeSegments = built.map((b) => ({
    ...b,
    id: `change-${b.sha.slice(0, 7)}`,
    title: (b.taskId && findTask(plan, b.taskId)?.text) || b.subject,
  }));
  const segments: ScriptSegment[] = [];
  const agenda = [
    built.length
      ? `What changed (${built.length} update${built.length > 1 ? 's' : ''})`
      : 'Status: nothing new was built',
    ...(questions.length
      ? [`${questions.length} question${questions.length > 1 ? 's' : ''} for you`]
      : []),
    'Your feedback',
    'Next steps and the next meeting',
  ];
  segments.push({
    id: 'opening',
    title: 'Opening',
    say:
      prepStatus === 'nothing_new'
        ? 'Nothing new was built since last time, probably because the app wasn’t running. Offer to reschedule, or switch to a quick check-in.'
        : `Since last time: ${built.length} change${built.length > 1 ? 's' : ''}. List them in one breath and ask where they want to start.`,
    stage: built.length
      ? {
          kind: 'changes',
          items: changeSegments.slice(0, 8).map((c) => ({
            segment: c.id,
            title: c.title,
            sha: c.sha,
          })),
          agenda,
        }
      : { kind: 'agenda', items: agenda },
    prompt: 'Where do you want to start?',
  });
  for (const c of changeSegments) {
    segments.push({
      id: c.id,
      title: c.title,
      say: `Show the before and after, and say what changed in one sentence: ${c.subject}`,
      stage: {
        kind: 'before_after',
        page: c.page,
        before: `${c.sha}^`,
        after: c.sha,
        caption: c.title,
      },
      prompt: 'Does this work for you?',
    });
  }
  for (const q of questions) {
    segments.push({
      id: q.id,
      title: 'Question',
      say: `Ask: ${q.text}`,
      stage: { kind: 'question', question_id: q.id, text: q.text },
    });
  }
  if (blocked.length) {
    segments.push({
      id: 'blocked',
      title: 'Blocked',
      say: `${blocked.length} task(s) are blocked on your answers.`,
      stage: {
        kind: 'text',
        title: 'Blocked tasks',
        body: blocked.map((t) => `${t.id}: ${t.text}`).join('\n'),
      },
    });
  }
  segments.push({
    id: 'next',
    title: 'Next steps',
    say: `Next up: ${
      open
        .slice(0, 3)
        .map((t) => t.text)
        .join('; ') || 'nothing planned; ask what’s next'
    }.`,
    stage: { kind: 'slide', title: 'Next up', bullets: open.slice(0, 3).map((t) => t.text) },
  });
  return { meetingId, kind: 'regular', prepStatus, segments };
}

function onboardingScript(meetingId: string): MeetingScript {
  return {
    meetingId,
    kind: 'onboarding',
    prepStatus: 'ready',
    segments: [
      {
        id: 'opening',
        title: 'Welcome',
        say: 'Say in one sentence how this works: we meet, I build in between, and next time I show you what changed. Then ask what we’re building.',
        stage: {
          kind: 'agenda',
          items: [
            'What are we building?',
            'Who is it for?',
            'What does done look like?',
            'First plan',
            'Next meeting',
          ],
        },
        prompt: 'What are we building?',
      },
      {
        id: 'audience',
        title: 'Who it’s for',
        say: 'Ask who it’s for and what they need from it.',
        stage: { kind: 'text', title: 'Who is it for?', body: '' },
      },
      {
        id: 'done',
        title: 'What done looks like',
        say: 'Ask what would make this a success, and what must be on it.',
        stage: { kind: 'text', title: 'What does done look like?', body: '' },
      },
      {
        id: 'plan',
        title: 'First plan',
        say: 'Propose a short first phase (3–5 tasks) and write it with update_plan.',
        stage: { kind: 'text', title: 'First plan', body: '' },
      },
    ],
  };
}
