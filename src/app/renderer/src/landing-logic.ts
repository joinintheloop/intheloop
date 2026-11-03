/**
 * A loop's page (ADR-087), without React, so it's tested on its own: what the plan says at a
 * glance, which meetings are coming, and the one line under each past meeting.
 */
import type { CalendarEvent, LoopDetail } from '../../shared/ipc.js';

type Task = LoopDetail['plan']['phases'][number]['tasks'][number];

export interface PlanGlance {
  done: number;
  /** Tasks that count: dropped ones don't. */
  total: number;
  /** What Claude is on now, if a task is marked doing. */
  doing?: Task;
  /** The phase the next open task is in. */
  phase?: string;
  /** The next open tasks, in the order Claude works them (doing and blocked ones included). */
  next: Task[];
  /** The last few finished, newest (lowest in the plan) first. */
  recent: Task[];
}

/** The plan at a glance: progress, the task in hand, what's next and what was just done. */
export function planGlance(plan: LoopDetail['plan'], show = 4): PlanGlance {
  const tasks = plan.phases.flatMap((p) => p.tasks.map((t) => ({ t, phase: p.title })));
  const counted = tasks.filter(({ t }) => t.status !== 'dropped');
  const open = counted.filter(({ t }) => t.status !== 'done');
  const doing = open.find(({ t }) => t.status === 'doing');
  const first = doing ?? open[0];
  return {
    done: counted.length - open.length,
    total: counted.length,
    ...(doing && { doing: doing.t }),
    ...(first?.phase && { phase: first.phase }),
    next: open
      .filter((x) => x !== doing)
      .slice(0, show)
      .map(({ t }) => t),
    recent: counted
      .filter(({ t }) => t.status === 'done')
      .slice(-show)
      .reverse()
      .map(({ t }) => t),
  };
}

/** This loop's booked meetings from now on (one that started in the last half hour still counts). */
export function upcoming(
  events: readonly CalendarEvent[],
  project: string,
  now = Date.now(),
  max = 3,
): CalendarEvent[] {
  return events
    .filter(
      (e) => e.project === project && e.kind === 'meeting' && Date.parse(e.end) > now - 30 * 60_000,
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, max);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Under a past meeting: "25 minutes · 2 decisions · 3 changes after". */
export function minutesLine(m: LoopDetail['meetings'][number]): string {
  return [
    m.minutes !== undefined && m.minutes > 0 && plural(m.minutes, 'minute'),
    m.decisions.length > 0 && plural(m.decisions.length, 'decision'),
    m.built.length > 0 && `${plural(m.built.length, 'change')} after`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * What to pin first on a loop's empty moodboard: three ideas from its loop type, else what its
 * title and goal sound like, else the general three. The iPhone's loop page says the same
 * (`MoodIdeas` in InLoopKit); keep the two lists together.
 */
export function moodIdeas(type: string | undefined, goal: string, title = ''): string[] {
  const kind = (type && type !== 'open' ? type : undefined) ?? guessLoop(`${title} ${goal}`);
  return MOOD_IDEAS[kind ?? ''] ?? MOOD_IDEAS_GENERAL;
}

/** The loop type the words sound like, by whole words ("brandy" isn't a brand). */
export function guessLoop(words: string): string | undefined {
  const w = new Set(
    words
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
  const has = (list: string[]) => list.some((x) => w.has(x));
  if (has(['logo', 'brand', 'branding', 'identity', 'packaging'])) return 'brand';
  if (has(['site', 'website', 'page', 'landing', 'shop', 'store', 'app'])) return 'website';
  if (has(['wedding', 'party', 'birthday', 'event', 'trip', 'launch', 'dinner', 'celebration']))
    return 'event';
  if (has(['investor', 'investors', 'board', 'update', 'deck', 'pitch'])) return 'board';
  if (has(['model', 'budget', 'forecast', 'pricing', 'numbers'])) return 'financial-model';
  if (has(['run', 'running', '10k', 'marathon', 'fitness', 'habit', 'career', 'coach', 'coaching']))
    return 'coaching';
  if (has(['learn', 'learning', 'language', 'guitar', 'piano', 'painting', 'garden', 'hobby']))
    return 'hobby';
  if (has(['business', 'bakery', 'cafe', 'café', 'studio', 'customers', 'startup']))
    return 'business';
  return undefined;
}

const MOOD_IDEAS_GENERAL = [
  'A photo of something with the feel you want',
  'A site you like the look of',
  'A colour, or a word on the mood',
];

const MOOD_IDEAS: Record<string, string[]> = {
  website: [
    'Sites you like the look of',
    'Photos of your place or your work',
    'Your logo or colours, if you have them',
  ],
  brand: [
    'Logos and signs you admire',
    'Colours that feel like you',
    'Brands with the feel you want',
  ],
  event: ['Venues, tables or flowers you love', 'Invitations you like', 'Colours for the day'],
  business: [
    'Shops or brands you admire',
    'Photos of what you make or sell',
    'Your logo or colours',
  ],
  coaching: [
    'A picture of where you want to get to',
    'A quote that keeps you going',
    'Plans or apps you like the look of',
  ],
  hobby: [
    'Work by people you’d love to learn from',
    'Videos or guides that clicked',
    'What you want to make first',
  ],
  board: [
    'Updates or decks you like reading',
    'Your brand colours',
    'What your investors care about most',
  ],
  'financial-model': [
    'Sheets or reports you find easy to read',
    'Your brand colours',
    'The numbers you watch most',
  ],
};
