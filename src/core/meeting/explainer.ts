/**
 * How In the Loop works, as the host explains it (#35): one built-in stage item (`explainer`) and
 * the words that go with it. Built in rather than generated each time, so it is always on brand
 * and costs nothing. The graphic itself is `src/app/shared/loop-graphic.ts`.
 */

export const EXPLAINER_HEADLINE = 'Work with AI the way you work with people.';
export const EXPLAINER_DECK =
  'Short meetings to see the work and decide. The real work happens in between.';

/** One round, clockwise from the top. The first three are the meeting; Build is between. */
export const LOOP_STEPS = [
  { id: 'show', title: 'Show', detail: 'Claude shows what changed', when: 'meeting' },
  { id: 'react', title: 'React', detail: 'You talk and point', when: 'meeting' },
  { id: 'decide', title: 'Decide', detail: 'Agree what’s next', when: 'meeting' },
  { id: 'build', title: 'Build', detail: 'Claude does the work', when: 'between' },
] as const;

/**
 * What the host says with it: the owner's line (issue #35), with a little more about the time in
 * between, for about twenty seconds spoken. Plain words, nothing technical.
 */
export const EXPLAINER_SCRIPT =
  'It works in rounds. We meet, like now: I show you what changed, you react, and we agree what’s next. Then I build it while you get on with your day, and we meet again to look at it. You don’t have to check on me in between; the next meeting starts with what’s new.';

/** The explainer as plain text, for channels without a stage (the terminal, a transcript). */
export function explainerText(): string {
  return [
    EXPLAINER_HEADLINE,
    ...LOOP_STEPS.map((s, i) => `${i + 1}. ${s.title}: ${s.detail}`),
    'Steps 1 to 3 are the meeting (you and Claude, about 20 minutes); step 4 is between meetings (Claude, hours or days).',
  ].join('\n');
}
