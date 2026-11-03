import type { MeetingScript, ScriptSegment } from '../meeting/stage.js';
import { kindOf } from '../work/render.js';
import { commitsSince } from './elsewhere.js';
import { CATCH_UP_MINUTES, type ElsewhereCard } from './shared.js';
import { readLocal } from './sync.js';

/**
 * The catch-up meeting (ADR-091): a few minutes where Claude walks this person through what was
 * built and decided on another Mac, then takes their feedback. The same meeting machinery as any
 * meeting, with a script built in code from the pulled commits, the other meeting's decisions and
 * its plan: the overview, each change (a before/after or the piece itself), the decisions, then
 * "what do you think?". Feedback from it goes in the shared feedback, tagged with who said it.
 */

export function catchUpAgenda(card: ElsewhereCard): string[] {
  const n = card.built.length;
  return [
    `What ${card.person.name}’s Mac built${n ? ` (${n} change${n === 1 ? '' : 's'})` : ''}`,
    ...(card.decisions.length ? [`What ${card.person.name} decided`] : []),
    'What you think',
  ];
}

export async function catchUpScript(
  dir: string,
  meetingId: string,
  card: ElsewhereCard,
): Promise<MeetingScript> {
  const who = card.person.name;
  const seen = readLocal(dir).seenHead;
  const builds = (await commitsSince(dir, seen))
    .filter((c) => c.by === card.person.id && c.run && !c.meeting)
    .slice(0, 6)
    .reverse();
  const agenda = catchUpAgenda(card);
  const changes = builds.map((c) => {
    const page = c.files.find((f) => f.startsWith('site/'))?.slice('site/'.length);
    return { ...c, page, id: `change-${c.sha.slice(0, 7)}` };
  });
  const segments: ScriptSegment[] = [
    {
      id: 'opening',
      title: 'Catch-up',
      say: `This is a short catch-up, about ${CATCH_UP_MINUTES} minutes, not a regular meeting. ${who} met ${card.meetingAt ? `on ${new Date(card.meetingAt).toLocaleDateString('en-US', { weekday: 'long' })}` : 'recently'} and ${who}’s Mac did the work after it${card.finished ? '' : ' (it’s still going)'}: ${card.summary}. Say that in one breath, then walk them through it briefly. Their feedback counts as much as ${who}’s. Don’t book a next meeting unless they ask; wrap up when they’ve seen it.`,
      stage: changes.length
        ? {
            kind: 'changes',
            items: changes
              .slice(0, 8)
              .map((c) => ({ segment: c.id, title: c.subject, sha: c.sha })),
            agenda,
          }
        : { kind: 'agenda', items: agenda },
      prompt: 'Want to see it?',
    },
  ];
  for (const c of changes) {
    const live = ['slides', 'doc', 'sheet'].includes(kindOf(c.page ?? '') ?? '');
    segments.push({
      id: c.id,
      title: c.subject,
      ...(live
        ? {
            say: `Open it and walk through it briefly: ${c.subject}. Built on ${who}’s Mac.`,
            stage: { kind: 'site' as const, page: c.page!, caption: c.subject },
          }
        : {
            say: `Show the before and after, and say what changed in one sentence: ${c.subject}. Built on ${who}’s Mac.`,
            stage: {
              kind: 'before_after' as const,
              ...(c.page && { page: c.page }),
              before: `${c.sha}^`,
              after: c.sha,
              caption: c.subject,
            },
          }),
      prompt: 'What do you think?',
      built: c.subject,
    });
  }
  if (card.decisions.length)
    segments.push({
      id: 'their-decisions',
      title: `What ${who} decided`,
      say: `Say what ${who} decided in their meeting, briefly. If they see it differently, take it as feedback; don't undo ${who}'s decision.`,
      stage: { kind: 'slide', title: `What ${who} decided`, bullets: card.decisions.slice(0, 5) },
    });
  segments.push({
    id: 'next',
    title: 'What you think',
    say: 'Ask what they think overall and if there’s anything to change. Take it down as feedback. Then thank them and wrap up.',
    stage: {
      kind: 'slide',
      title: 'Your turn',
      bullets: ['Anything to change?', `${who} sees your feedback too`],
    },
    prompt: 'Anything to change?',
  });
  return {
    meetingId,
    kind: 'catch-up',
    prepStatus: changes.length ? 'ready' : 'nothing_new',
    segments,
    author: 'code',
    story: `A ${CATCH_UP_MINUTES}-minute catch-up on ${who}’s work.`,
  };
}
