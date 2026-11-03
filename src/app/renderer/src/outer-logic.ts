/**
 * The Outer Loop's logic, without React (ADR-069): grouping a dump's proposals by where they
 * go, the Move menu's choices, and what Claude suggests next across loops, read from what Home
 * already knows (no new recommender).
 */
import {
  DEST_LABEL,
  OUTER_DESTS,
  type OuterDest,
  type OuterDumpView,
  type OuterMoveTo,
  type OuterProposal,
  type OuterView,
} from '../../../core/outer/shared.js';
import type { ProjectSummary } from '../../shared/ipc.js';

export const ACCOUNT_BOARD = 'Everything you like';

/** A dump's proposals in the review's order: About you, remember, moodboards, loops, new loops. */
export function groupItems(
  items: readonly OuterProposal[],
): { dest: OuterDest; label: string; items: OuterProposal[] }[] {
  return OUTER_DESTS.map((dest) => ({
    dest,
    label: DEST_LABEL[dest],
    items: items.filter((i) => i.dest === dest),
  })).filter((g) => g.items.length > 0);
}

/** The Move menu's value for where a proposal goes now. */
export function whereKey(p: OuterProposal): string {
  switch (p.dest) {
    case 'memory':
      return `memory:${p.memoryKind === 'dont' ? 'dont' : 'do'}`;
    case 'pin':
      return `pin:${p.board ?? ''}`;
    case 'note':
      return `note:${p.loop ?? ''}`;
    default:
      return p.dest;
  }
}

/** Where Move can send a proposal, grouped as the menu shows them. */
export function moveOptions(
  view: Pick<OuterView, 'loops' | 'boards'>,
): { value: string; label: string; group: string }[] {
  return [
    { value: 'about', label: 'About me', group: 'About you' },
    { value: 'memory:do', label: 'How you like to work', group: 'For Claude to remember' },
    { value: 'memory:dont', label: 'Don’t do this', group: 'For Claude to remember' },
    ...view.boards.map((b) => ({
      value: `pin:${b.key ?? ''}`,
      label: b.key === null ? ACCOUNT_BOARD : b.title,
      group: 'Pin on a moodboard',
    })),
    ...view.loops.map((l) => ({
      value: `note:${l.name}`,
      label: l.title,
      group: 'Tell Claude in a loop',
    })),
    { value: 'loop', label: 'Start it as a new loop', group: 'New loop' },
  ];
}

/** A Move menu value back into where to send it. */
export function moveTo(value: string): OuterMoveTo | undefined {
  if (value === 'about' || value === 'loop') return { dest: value };
  if (value === 'memory:do' || value === 'memory:dont')
    return { dest: 'memory', memoryKind: value === 'memory:dont' ? 'dont' : 'do' };
  if (value.startsWith('pin:')) return { dest: 'pin', board: value.slice(4) || null };
  if (value.startsWith('note:') && value.length > 5) return { dest: 'note', loop: value.slice(5) };
  return undefined;
}

/** Proposals waiting for Keep or Skip, across every dump. */
export const pendingTotal = (view: OuterView | null | undefined): number =>
  view?.dumps.reduce((n, d) => n + d.pending, 0) ?? 0;

/** Dumps that still want something from the person: sorting, failed, or with items to review. */
export const toReview = (view: OuterView): OuterDumpView[] =>
  view.dumps.filter((d) => d.status !== 'sorted' || d.pending > 0);

/** One line about a dump that's been gone through: "4 kept, 2 skipped". */
export function dumpTally(d: OuterDumpView): string {
  const kept = d.items.filter((i) => i.state === 'kept').length;
  const skipped = d.items.filter((i) => i.state === 'skipped').length;
  if (!d.items.length) return 'Nothing to keep in it';
  return [kept && `${kept} kept`, skipped && `${skipped} skipped`].filter(Boolean).join(', ');
}

/** "Brain dump" or "Set-up interview", for a review's heading. */
export const dumpName = (d: Pick<OuterDumpView, 'kind' | 'from'>): string =>
  `${d.kind === 'interview' ? 'Your set-up interview' : 'Your brain dump'}${d.from === 'phone' ? ' from your iPhone' : ''}`;

export interface NextStep {
  project: string;
  title: string;
  text: string;
  tone: 'ready' | 'quiet';
}

/**
 * What Claude suggests next across loops, from what each loop's summary already says: work ready
 * to show, questions waiting, a stopped build, a first meeting not held, no meeting booked. At
 * most four, readiest first; loops Claude is busy on aren't nagged about.
 */
export function nextSteps(projects: readonly ProjectSummary[]): NextStep[] {
  const out: (NextStep & { rank: number })[] = [];
  for (const p of projects) {
    const base = { project: p.name, title: p.title };
    if (p.status === 'ready')
      out.push({ ...base, rank: 0, tone: 'ready', text: 'Claude has new work to show you.' });
    else if (p.openQuestions > 0 && p.status !== 'in-meeting')
      out.push({
        ...base,
        rank: 1,
        tone: 'ready',
        text: `${p.openQuestions === 1 ? 'A question is' : `${p.openQuestions} questions are`} waiting for your answer.`,
      });
    else if (p.lastBuild?.status === 'failed' && (p.status === 'idle' || p.status === 'waiting'))
      out.push({
        ...base,
        rank: 2,
        tone: 'quiet',
        text: 'Claude’s work stopped. Open it to try again.',
      });
    else if (p.status === 'new')
      out.push({
        ...base,
        rank: 3,
        tone: 'quiet',
        text: 'Its first meeting is where you and Claude agree what it’s for.',
      });
    else if (p.status === 'idle' && !p.nextMeeting)
      out.push({
        ...base,
        rank: 4,
        tone: 'quiet',
        text: 'No meeting booked. Meet when you’re ready.',
      });
  }
  return out
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 4)
    .map(({ rank: _rank, ...s }) => s);
}
