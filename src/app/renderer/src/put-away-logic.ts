/** The words around putting a loop away (ADR-145), without React, so they're tested on their own. */
import type { DeleteFacts } from '../../shared/ipc.js';
import { formatWhen } from '../../shared/when.js';

export const itsMeeting = (when: string) => `meeting ${formatWhen(when, { midSentence: true })}`;

const list = (names: string[]) =>
  names.length < 2
    ? names.map((n) => `“${n}”`).join('')
    : `${names
        .slice(0, -1)
        .map((n) => `“${n}”`)
        .join(', ')} and “${names.at(-1)}”`;

/** What the question says will happen, one plain line each. */
export function deleteLines(f: DeleteFacts): string[] {
  return [
    'Its plan, meetings, notes and everything Claude made in it go to the Trash. You can put it back from there until the Trash is emptied.',
    ...(f.building ? ['Claude is working on it now. That stops.'] : []),
    ...(f.booking && !f.archived ? [`Its ${itsMeeting(f.booking.when)} is cancelled.`] : []),
    ...(f.inside.length
      ? [
          `${list(f.inside)} ${f.inside.length === 1 ? 'is' : 'are'} part of it and ${f.inside.length === 1 ? 'stays, as its own loop' : 'stay, as their own loops'}.`,
        ]
      : []),
    ...(f.shared
      ? [
          'Only this Mac’s copy goes. The people you share it with keep theirs, and GitHub does too.',
        ]
      : []),
    'Your own folders that you let Claude read aren’t touched.',
  ];
}
